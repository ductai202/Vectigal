package policy

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/json/v2"
	"errors"
	"fmt"
	"os"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

func TestTemplatesContract(t *testing.T) {
	raw, err := os.ReadFile("../../../contracts/prompts/templates.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases struct {
		Valid []struct {
			Template  string            `json:"template"`
			Variables []string          `json:"variables"`
			Values    map[string]string `json:"values"`
			Result    string            `json:"result"`
		} `json:"valid"`
		Invalid []string `json:"invalid"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases.Valid) == 0 || len(cases.Invalid) == 0 {
		t.Fatalf("expected non-empty contract cases, got %d valid / %d invalid", len(cases.Valid), len(cases.Invalid))
	}

	for i, tc := range cases.Valid {
		t.Run(fmt.Sprintf("valid/%d", i), func(t *testing.T) {
			tmpl, err := ParseTemplate(tc.Template)
			if err != nil {
				t.Fatalf("ParseTemplate(%q) failed: %v", tc.Template, err)
			}
			if !slices.Equal(tmpl.Variables(), tc.Variables) {
				t.Errorf("variables = %v, want %v", tmpl.Variables(), tc.Variables)
			}
			v := &PromptVersion{
				Version:   1,
				Messages:  []PromptMessage{{Role: "user", template: tmpl}},
				Variables: tmpl.Variables(),
				varSet:    makeVarSet(tmpl.Variables()),
			}
			rendered, err := v.Render(tc.Values, 1<<20)
			if err != nil {
				t.Fatalf("Render failed: %v", err)
			}
			if len(rendered) != 1 || rendered[0].Content != tc.Result {
				t.Errorf("rendered = %+v, want content %q", rendered, tc.Result)
			}
		})
	}

	for i, bad := range cases.Invalid {
		t.Run(fmt.Sprintf("invalid/%d", i), func(t *testing.T) {
			if _, err := ParseTemplate(bad); err == nil {
				t.Errorf("ParseTemplate(%q) accepted invalid template", bad)
			}
		})
	}
}

func TestParseTemplateDoesNotEchoContentInError(t *testing.T) {
	const canary = "CANARY_SECRET_TEMPLATE_TEXT"
	_, err := ParseTemplate(canary + " {{bad-name}}")
	if err == nil {
		t.Fatal("expected error")
	}
	if strings.Contains(err.Error(), canary) {
		t.Errorf("error leaked template text: %v", err)
	}
}

func TestJSONStringContentBytesMatchesMarshal(t *testing.T) {
	samples := []string{
		"",
		"hello world",
		`"quoted" and \backslash\`,
		"line1\nline2\r\t\b\f",
		"\x00\x01\x1f\x7f",
		"<script>&amp;</script>",
		"Xin chào thế giới 😀 \u2028 \u2029",
	}
	for _, s := range samples {
		marshaled, err := json.Marshal(s)
		if err != nil {
			t.Fatal(err)
		}
		want := int64(len(marshaled) - 2)
		if got := jsonStringContentBytes(s); got != want {
			t.Errorf("jsonStringContentBytes(%q) = %d, want %d (marshaled %s)", s, got, want, marshaled)
		}
	}
}

func TestRenderSizeOverflowRefusedBeforeAllocating(t *testing.T) {
	// 1 MiB variable referenced 1,000 times = 1 GiB if materialized.
	tmplText := strings.Repeat("{{big}}", 1000)
	tmpl, err := ParseTemplate(tmplText)
	if err != nil {
		t.Fatal(err)
	}
	v := &PromptVersion{
		Version:   1,
		Messages:  []PromptMessage{{Role: "user", template: tmpl}},
		Variables: tmpl.Variables(),
		varSet:    makeVarSet(tmpl.Variables()),
	}
	big := strings.Repeat("a", 1<<20)
	vars := map[string]string{"big": big}

	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)

	_, err = v.Render(vars, 2<<20)
	if !errors.Is(err, ErrPromptTooLarge) {
		t.Fatalf("err = %v, want ErrPromptTooLarge", err)
	}

	runtime.ReadMemStats(&after)
	allocated := after.TotalAlloc - before.TotalAlloc
	if allocated > 64<<10 {
		t.Errorf("allocated %d bytes before refusing oversized render", allocated)
	}
}

func TestRenderVariableSubstitutionAndErrors(t *testing.T) {
	tmpl, err := ParseTemplate("Hi {{name}}, note: {{note}}")
	if err != nil {
		t.Fatal(err)
	}
	v := &PromptVersion{
		Version:   1,
		Messages:  []PromptMessage{{Role: "system", template: tmpl}},
		Variables: tmpl.Variables(),
		varSet:    makeVarSet(tmpl.Variables()),
	}

	// Single-pass: {{other}} inside a variable value stays literal.
	rendered, err := v.Render(map[string]string{"name": "{{note}}", "note": "{{other}}"}, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := rendered[0].Content, "Hi {{note}}, note: {{other}}"; got != want {
		t.Errorf("got %q, want %q", got, want)
	}

	// Missing variable names the variable, never any provided value.
	const canaryVal = "CANARY_CUSTOMER_SECRET"
	_, err = v.Render(map[string]string{"name": canaryVal}, 1<<20)
	varErr, ok := errors.AsType[*VariableError](err)
	if !ok || !varErr.Missing || varErr.Name != "note" {
		t.Fatalf("missing var err = %v, want VariableError{Missing:true, Name:note}", err)
	}
	if strings.Contains(err.Error(), canaryVal) {
		t.Errorf("missing var error leaked value: %v", err)
	}

	// Unknown extra variable names only the unknown variable, never its value.
	_, err = v.Render(map[string]string{"name": "ok", "note": "ok", "extra_var": canaryVal}, 1<<20)
	varErr, ok = errors.AsType[*VariableError](err)
	if !ok || varErr.Missing || varErr.Name != "extra_var" {
		t.Fatalf("unknown var err = %v, want VariableError{Missing:false, Name:extra_var}", err)
	}
	if strings.Contains(err.Error(), canaryVal) {
		t.Errorf("unknown var error leaked value: %v", err)
	}
}

func TestPickVersionBucketingMonotonicityAndFormula(t *testing.T) {
	v1 := &PromptVersion{Version: 1}
	v2 := &PromptVersion{Version: 2}
	p := &Prompt{
		ID:       "prm_support",
		versions: map[int64]*PromptVersion{1: v1, 2: v2},
	}

	// Exact SHA-256 formula check.
	newVer := int64(2)
	key := "conversation-8841"
	sum := sha256.Sum256([]byte("prm_support\x00production\x002\x00" + key))
	bucket := binary.BigEndian.Uint64(sum[:8]) % 10000
	exactPct := int64(bucket/100) + 1 // smallest integer percent where bucket < pct*100

	if exactPct <= 99 {
		envBelow := &PromptEnvironment{Name: "production", StableVersion: 1, NewVersion: &newVer, Percent: exactPct - 1}
		if got := p.PickVersion(envBelow, key); got.Version != 1 {
			t.Errorf("at percent %d (bucket %d): got v%d, want v1", exactPct-1, bucket, got.Version)
		}
		envAt := &PromptEnvironment{Name: "production", StableVersion: 1, NewVersion: &newVer, Percent: exactPct}
		if got := p.PickVersion(envAt, key); got.Version != 2 {
			t.Errorf("at percent %d (bucket %d): got v%d, want v2", exactPct, bucket, got.Version)
		}
	}

	// Monotonicity: raising percent from 10 -> 50 -> 80 NEVER moves anyone back to v1.
	const keys = 2000
	inNew := make([]bool, keys)
	for _, pct := range []int64{10, 50, 80} {
		env := &PromptEnvironment{Name: "production", StableVersion: 1, NewVersion: &newVer, Percent: pct}
		countNew := 0
		for i := range keys {
			chosen := p.PickVersion(env, "conv-"+strconv.Itoa(i))
			if inNew[i] && chosen.Version != 2 {
				t.Fatalf("key %d moved back from v2 to v1 when percent rose to %d", i, pct)
			}
			if chosen.Version == 2 {
				inNew[i] = true
				countNew++
			}
		}
		want := float64(keys) * float64(pct) / 100.0
		if float64(countNew) < want*0.7 || float64(countNew) > want*1.3 {
			t.Errorf("at %d%% got %d/%d in new version", pct, countNew, keys)
		}
	}

	// Percent 0 and no new_version always pick stable.
	envZero := &PromptEnvironment{Name: "production", StableVersion: 1, NewVersion: &newVer, Percent: 0}
	envStableOnly := &PromptEnvironment{Name: "production", StableVersion: 1}
	for i := range 50 {
		k := "k-" + strconv.Itoa(i)
		if p.PickVersion(envZero, k).Version != 1 || p.PickVersion(envStableOnly, k).Version != 1 {
			t.Fatal("picked non-stable when percent is 0 or no new_version")
		}
	}

	// Empty rollout_key draws randomly and sees both versions at 50%.
	envHalf := &PromptEnvironment{Name: "production", StableVersion: 1, NewVersion: &newVer, Percent: 50}
	seenV1, seenV2 := false, false
	for range 200 {
		switch p.PickVersion(envHalf, "").Version {
		case 1:
			seenV1 = true
		case 2:
			seenV2 = true
		}
	}
	if !seenV1 || !seenV2 {
		t.Errorf("random draw at 50%% saw v1=%v v2=%v", seenV1, seenV2)
	}
}

func snapshotWithPrompts(t *testing.T, promptsJSON string) []byte {
	t.Helper()
	base := example(t)
	idx := strings.LastIndex(base, "}")
	if idx < 0 {
		t.Fatal("invalid example snapshot")
	}
	return []byte(base[:idx] + `,"prompts":[` + promptsJSON + `]}`)
}

const validPromptJSON = `{
	"id": "prm_support",
	"tenant_id": "t_dev",
	"project_id": "p_dev",
	"name": "support-reply",
	"environments": [
		{"name": "production", "stable_version": 1, "new_version": 2, "percent": 20},
		{"name": "staging", "stable_version": 2}
	],
	"versions": [
		{"version": 1, "messages": [{"role": "system", "content": "Help {{customer}}."}]},
		{"version": 2, "messages": [{"role": "system", "content": "Warmly help {{customer}} with {{product}}."}]}
	]
}`

func TestValidPromptSnapshotMatchesSchemaAndResolves(t *testing.T) {
	raw := snapshotWithPrompts(t, validPromptJSON)

	schema, err := jsonschema.NewCompiler().Compile(contractDir + "snapshot.schema.json")
	if err != nil {
		t.Fatal(err)
	}
	doc, err := jsonschema.UnmarshalJSON(strings.NewReader(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.Validate(doc); err != nil {
		t.Fatalf("schema validation failed: %v", err)
	}

	s, err := Parse(raw, devOptions)
	if err != nil {
		t.Fatal(err)
	}
	if off := s.Unusable(nil); len(off) != 0 {
		t.Errorf("Unusable = %+v, want empty", off)
	}

	p, env, err := s.ResolvePrompt("t_dev", "p_dev", "support-reply", "production")
	if err != nil {
		t.Fatalf("ResolvePrompt: %v", err)
	}
	if p.ID != "prm_support" || env.StableVersion != 1 || env.NewVersion == nil || *env.NewVersion != 2 || env.Percent != 20 {
		t.Errorf("got %+v / %+v", p, env)
	}

	// Isolation: wrong tenant, wrong project, unknown name, env not in use all return ErrPromptNotFound.
	for name, args := range map[string][4]string{
		"wrong tenant":   {"t_other", "p_dev", "support-reply", "production"},
		"wrong project":  {"t_dev", "p_other", "support-reply", "production"},
		"unknown prompt": {"t_dev", "p_dev", "other", "production"},
		"env not in use": {"t_dev", "p_dev", "support-reply", "development"},
	} {
		t.Run(name, func(t *testing.T) {
			_, _, err := s.ResolvePrompt(args[0], args[1], args[2], args[3])
			if !errors.Is(err, ErrPromptNotFound) {
				t.Errorf("err = %v, want ErrPromptNotFound", err)
			}
		})
	}
}

func TestBrokenPromptIsIsolatedFromRestOfSnapshot(t *testing.T) {
	tooManyMsgs := func() string {
		var parts []string
		for range 21 {
			parts = append(parts, `{"role":"user","content":"x"}`)
		}
		return strings.Join(parts, ",")
	}()
	tooManyVars := func() string {
		var b strings.Builder
		for i := range 51 {
			fmt.Fprintf(&b, "{{v%d}}", i)
		}
		return b.String()
	}()
	tooLongText := strings.Repeat("a", 32769)

	cases := map[string]string{
		"unknown field":           `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","extra":1,"environments":[{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]}]}`,
		"bad id":                  `{"id":"PRM-BAD","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]}]}`,
		"bad name":                `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"-bad","environments":[{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]}]}`,
		"no environments":         `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]}]}`,
		"duplicate env":           `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1},{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]}]}`,
		"bad env name":            `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"qa","stable_version":1}],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]}]}`,
		"new_version without pct": `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1,"new_version":2}],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]},{"version":2,"messages":[{"role":"user","content":"hi"}]}]}`,
		"pct without new_version": `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1,"percent":10}],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]}]}`,
		"new_version == stable":   `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1,"new_version":1,"percent":10}],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]}]}`,
		"percent out of range":    `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1,"new_version":2,"percent":100}],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]},{"version":2,"messages":[{"role":"user","content":"hi"}]}]}`,
		"null new_version":        `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1,"new_version":null,"percent":null}],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]}]}`,
		"unreferenced version":    `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]},{"version":2,"messages":[{"role":"user","content":"hi"}]}]}`,
		"missing version":         `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1,"new_version":2,"percent":10}],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]}]}`,
		"duplicate version":       `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[{"role":"user","content":"a"}]},{"version":1,"messages":[{"role":"user","content":"b"}]}]}`,
		"zero messages":           `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[]}]}`,
		"21 messages":             `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[` + tooManyMsgs + `]}]}`,
		"bad role":                `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[{"role":"tool","content":"hi"}]}]}`,
		"empty content":           `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[{"role":"user","content":""}]}]}`,
		"over 32 KiB text":        `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[{"role":"user","content":"` + tooLongText + `"}]}]}`,
		"51 variables":            `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[{"role":"user","content":"` + tooManyVars + `"}]}]}`,
		"invalid template canary": `{"id":"prm_bad","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[{"role":"user","content":"CANARY_BROKEN_TEMPLATE {{bad-var}}"}]}]}`,
		"duplicate id":            `{"id":"prm_support","tenant_id":"t_dev","project_id":"p_dev","name":"bad-prompt","environments":[{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]}]}`,
	}

	for name, badJSON := range cases {
		t.Run(name, func(t *testing.T) {
			raw := snapshotWithPrompts(t, validPromptJSON+","+badJSON)
			s, err := Parse(raw, devOptions)
			if err != nil {
				t.Fatalf("Parse failed whole snapshot for broken prompt %q: %v", name, err)
			}
			// Valid prompt still resolves.
			if _, _, err := s.ResolvePrompt("t_dev", "p_dev", "support-reply", "production"); err != nil {
				t.Errorf("valid prompt broke: %v", err)
			}
			// Broken prompt is reported in Unusable without leaking canary template text.
			off := s.Unusable(nil)
			if len(off) != 1 || off[0].Prompt == "" || off[0].Reason == "" {
				t.Fatalf("Unusable = %+v, want 1 prompt entry", off)
			}
			if strings.Contains(off[0].Reason, "CANARY_BROKEN_TEMPLATE") {
				t.Errorf("Unusable reason leaked template text: %q", off[0].Reason)
			}
			// Requesting broken prompt returns ErrPromptUnavailable for its tenant/project,
			// and ErrPromptNotFound for another tenant or project (INV-01).
			targetName := "bad-prompt"
			if name == "bad name" {
				targetName = "-bad"
			}
			if _, _, err := s.ResolvePrompt("t_dev", "p_dev", targetName, "production"); !errors.Is(err, ErrPromptUnavailable) {
				t.Errorf("broken prompt err = %v, want ErrPromptUnavailable", err)
			}
			if _, _, err := s.ResolvePrompt("t_other", "p_dev", targetName, "production"); !errors.Is(err, ErrPromptNotFound) {
				t.Errorf("foreign tenant err = %v, want ErrPromptNotFound", err)
			}
		})
	}
}

func TestDuplicateProjectAndNameBlocksAmbiguousPrompt(t *testing.T) {
	dup := strings.Replace(validPromptJSON, `"prm_support"`, `"prm_support_2"`, 1)
	raw := snapshotWithPrompts(t, validPromptJSON+","+dup)
	s, err := Parse(raw, devOptions)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	if _, _, err := s.ResolvePrompt("t_dev", "p_dev", "support-reply", "production"); !errors.Is(err, ErrPromptUnavailable) {
		t.Errorf("err = %v, want ErrPromptUnavailable", err)
	}
	if off := s.Unusable(nil); len(off) == 0 {
		t.Error("expected Unusable to report duplicate prompt")
	}
}

func TestSafeDecodeReasonPreservesValidUTF8OnLongPointer(t *testing.T) {
	// Pointer "/a" + 30*"ế" (92 bytes): byte 64 splits the 21st 3-byte 'ế' rune.
	longField := "a" + strings.Repeat("ế", 30)
	bad := fmt.Sprintf(`{"id":"prm_utf8","tenant_id":"t_dev","project_id":"p_dev","name":"utf8-prompt",%q:1,"environments":[{"name":"production","stable_version":1}],"versions":[{"version":1,"messages":[{"role":"user","content":"hi"}]}]}`, longField)
	s, err := Parse(snapshotWithPrompts(t, validPromptJSON+","+bad), devOptions)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	off := s.Unusable(nil)
	if len(off) != 1 {
		t.Fatalf("Unusable = %+v, want 1 entry", off)
	}
	if !utf8.ValidString(off[0].Reason) {
		t.Errorf("Unusable reason contains invalid UTF-8: %q", off[0].Reason)
	}
	if len(off[0].Reason) > len("unknown field at ")+64 {
		t.Errorf("Unusable reason too long (%d): %q", len(off[0].Reason), off[0].Reason)
	}
}
