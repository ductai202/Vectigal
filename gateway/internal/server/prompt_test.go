package server

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/santhosh-tekuri/jsonschema/v6"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"

	"github.com/ductai202/tollgate-ai/gateway/internal/admission"
	"github.com/ductai202/tollgate-ai/gateway/internal/policy"
)

func withPrompts(promptsJSON string) func(string) string {
	return func(document string) string {
		idx := strings.LastIndex(document, "}")
		return document[:idx] + `,"prompts":[` + promptsJSON + `]}`
	}
}

const supportPromptJSON = `{
	"id": "prm_support",
	"tenant_id": "t_dev",
	"project_id": "p_dev",
	"name": "support-reply",
	"environments": [
		{"name": "production", "stable_version": 1}
	],
	"versions": [
		{"version": 1, "messages": [{"role": "system", "content": "You help {{customer}}."}]}
	]
}`

func TestPromptPrependsMessagesAndSetsVersionHeader(t *testing.T) {
	for _, stream := range []bool{false, true} {
		t.Run(fmt.Sprintf("stream=%v", stream), func(t *testing.T) {
			gate := &scriptedGate{}
			h := start(t, options{gate: gate, snapshot: withPrompts(supportPromptJSON)})

			body := fmt.Sprintf(`{"model":"chat-default","stream":%v,"prompt":{"id":"support-reply","variables":{"customer":"Kim"}},"messages":[{"role":"user","content":"Hello"}]}`, stream)
			resp := h.post(body)
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("status = %d: %+v", resp.StatusCode, readError(t, resp.Body))
			}
			if got := resp.Header.Get("X-Tollgate-Prompt-Version"); got != "1" {
				t.Errorf("X-Tollgate-Prompt-Version = %q, want 1", got)
			}
			answer(t, resp, stream)

			// Upstream provider receives rendered prompt first, client message second, and NO prompt field.
			lastRaw := h.provider.LastRequest()
			if strings.Contains(string(lastRaw), `"prompt"`) {
				t.Errorf("provider received prompt field: %s", lastRaw)
			}
			var sent struct {
				Messages []struct {
					Role    string `json:"role"`
					Content string `json:"content"`
				} `json:"messages"`
			}
			if err := json.Unmarshal(lastRaw, &sent); err != nil {
				t.Fatal(err)
			}
			if len(sent.Messages) != 2 ||
				sent.Messages[0].Role != "system" || sent.Messages[0].Content != "You help Kim." ||
				sent.Messages[1].Role != "user" || sent.Messages[1].Content != "Hello" {
				t.Errorf("upstream messages = %+v", sent.Messages)
			}

			// Attempt includes prompt_id and prompt_version and follows usage-event.schema.json.
			if len(gate.admitted) != 1 {
				t.Fatalf("admitted = %d, want 1", len(gate.admitted))
			}
			att := gate.admitted[0].Attempt
			if att.PromptID != "prm_support" || att.PromptVersion != 1 {
				t.Errorf("attempt prompt = (%q, %d), want (prm_support, 1)", att.PromptID, att.PromptVersion)
			}
			validateAttemptContract(t, att, true)
		})
	}

	// Empty client messages array works with a prompt.
	t.Run("empty client messages", func(t *testing.T) {
		h := start(t, options{snapshot: withPrompts(supportPromptJSON)})
		resp := h.post(`{"model":"chat-default","prompt":{"id":"support-reply","variables":{"customer":"Kim"}},"messages":[]}`)
		if resp.StatusCode != http.StatusOK || resp.Header.Get("X-Tollgate-Prompt-Version") != "1" {
			t.Fatalf("status = %d, header = %q", resp.StatusCode, resp.Header.Get("X-Tollgate-Prompt-Version"))
		}
		answer(t, resp, false)
	})

	// Request without prompt omits header and Attempt prompt fields.
	t.Run("without prompt", func(t *testing.T) {
		gate := &scriptedGate{}
		h := start(t, options{gate: gate, snapshot: withPrompts(supportPromptJSON)})
		resp := h.post(chatBody(false, "hi", ""))
		if resp.Header.Get("X-Tollgate-Prompt-Version") != "" {
			t.Errorf("unexpected header %q", resp.Header.Get("X-Tollgate-Prompt-Version"))
		}
		answer(t, resp, false)
		validateAttemptContract(t, gate.admitted[0].Attempt, false)
	})
}

func validateAttemptContract(t *testing.T, att admission.Attempt, wantPrompt bool) {
	t.Helper()
	raw, err := json.Marshal(att)
	if err != nil {
		t.Fatal(err)
	}
	hasPromptID := strings.Contains(string(raw), `"prompt_id"`)
	hasPromptVersion := strings.Contains(string(raw), `"prompt_version"`)
	if hasPromptID != wantPrompt || hasPromptVersion != wantPrompt {
		t.Errorf("attempt JSON = %s, wantPrompt=%v", raw, wantPrompt)
	}
	compiler := jsonschema.NewCompiler()
	schema, err := compiler.Compile("../../../contracts/usage/usage-event.schema.json#/$defs/attempt")
	if err != nil {
		t.Fatal(err)
	}
	doc, err := jsonschema.UnmarshalJSON(strings.NewReader(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.Validate(doc); err != nil {
		t.Errorf("attempt failed usage-event schema: %v (raw: %s)", err, raw)
	}
}

// Covers INV-15: retry and fallback at 50% rollout (without rollout_key) keep
// the exact same prompt version and rendered messages on every attempt.
func TestRetryAndFallbackKeepPromptVersionAndMessages(t *testing.T) {
	const rolloutPrompt = `{
		"id": "prm_rollout",
		"tenant_id": "t_dev",
		"project_id": "p_dev",
		"name": "rollout-prompt",
		"environments": [
			{"name": "production", "stable_version": 1, "new_version": 2, "percent": 50}
		],
		"versions": [
			{"version": 1, "messages": [{"role": "system", "content": "VERSION_ONE"}]},
			{"version": 2, "messages": [{"role": "system", "content": "VERSION_TWO"}]}
		]
	}`

	var (
		mu       sync.Mutex
		attempts []string
		modelsIn []string
		h        *harness
	)
	gate := &scriptedGate{}
	h = start(t, options{
		gate: gate,
		snapshot: func(doc string) string {
			doc = models("priority", object{"id": "d_a", "price": price(1_000_000)}, object{"id": "d_b", "price": price(1_000_000)})(doc)
			return withPrompts(rolloutPrompt)(doc)
		},
		provider: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			raw, _ := io.ReadAll(r.Body)
			var req struct {
				Model    string         `json:"model"`
				Messages jsontext.Value `json:"messages"`
			}
			_ = json.Unmarshal(raw, &req)
			mu.Lock()
			attempts = append(attempts, string(req.Messages))
			modelsIn = append(modelsIn, strings.TrimPrefix(req.Model, "model of "))
			n := len(attempts)
			mu.Unlock()
			// Attempt 1 (d_a) -> 503 fallback to d_b; Attempt 2 (d_b) -> 503 retry d_b; Attempt 3 (d_b) -> 200.
			if n < 3 {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			r.Body = io.NopCloser(bytes.NewReader(raw))
			h.provider.ServeHTTP(w, r)
		}),
	})
	h.forgiving = true

	seenVersions := map[string]bool{}
	for range 20 {
		mu.Lock()
		attempts = nil
		modelsIn = nil
		mu.Unlock()
		gate.mu.Lock()
		gate.admitted = nil
		gate.mu.Unlock()

		resp := h.post(`{"model":"chat-default","prompt":{"id":"rollout-prompt"},"messages":[{"role":"user","content":"hi"}]}`)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status = %d: %+v", resp.StatusCode, readError(t, resp.Body))
		}
		hdrVer := resp.Header.Get("X-Tollgate-Prompt-Version")
		answer(t, resp, false)
		seenVersions[hdrVer] = true

		mu.Lock()
		gotAttempts := append([]string(nil), attempts...)
		gotModels := append([]string(nil), modelsIn...)
		mu.Unlock()

		if got := strings.Join(gotModels, " "); got != "d_a d_b d_b" {
			t.Fatalf("models = %q, want d_a d_b d_b", got)
		}
		if len(gotAttempts) != 3 || gotAttempts[0] != gotAttempts[1] || gotAttempts[1] != gotAttempts[2] {
			t.Fatalf("messages differed across retry/fallback: %v", gotAttempts)
		}
		wantText := "VERSION_ONE"
		if hdrVer == "2" {
			wantText = "VERSION_TWO"
		}
		if !strings.Contains(gotAttempts[0], wantText) {
			t.Fatalf("header version %s does not match sent messages %s", hdrVer, gotAttempts[0])
		}

		gate.mu.Lock()
		admitted := append([]admission.Request(nil), gate.admitted...)
		gate.mu.Unlock()
		if len(admitted) != 3 {
			t.Fatalf("admitted = %d, want 3", len(admitted))
		}
		wantVer, _ := strconv.ParseInt(hdrVer, 10, 64)
		for i, adm := range admitted {
			if adm.Attempt.PromptID != "prm_rollout" || adm.Attempt.PromptVersion != wantVer {
				t.Errorf("attempt %d: prompt = (%q, %d), want (prm_rollout, %d)", i+1, adm.Attempt.PromptID, adm.Attempt.PromptVersion, wantVer)
			}
		}
	}
	if !seenVersions["1"] || !seenVersions["2"] {
		t.Errorf("expected both v1 and v2 in 20 draws at 50%%, saw %v", seenVersions)
	}
}

// Covers INV-15: swapping the snapshot mid-request keeps the starting version and messages.
func TestSnapshotSwapMidRequestKeepsStartingPromptVersion(t *testing.T) {
	makePrompt := func(stable int) string {
		return fmt.Sprintf(`{
			"id": "prm_swap",
			"tenant_id": "t_dev",
			"project_id": "p_dev",
			"name": "swap-prompt",
			"environments": [{"name": "production", "stable_version": %d}],
			"versions": [{"version": %d, "messages": [{"role": "system", "content": "SNAP_V%d"}]}]
		}`, stable, stable, stable)
	}

	var (
		mu       sync.Mutex
		calls    int
		messages []string
		baseDoc  string
		h        *harness
	)
	gate := &scriptedGate{}
	h = start(t, options{
		gate: gate,
		snapshot: func(doc string) string {
			doc = models("priority", object{"id": "d_a", "price": price(1_000_000)}, object{"id": "d_b", "price": price(1_000_000)})(doc)
			baseDoc = doc
			return withPrompts(makePrompt(1))(doc)
		},
		provider: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			raw, _ := io.ReadAll(r.Body)
			var req struct {
				Messages jsontext.Value `json:"messages"`
			}
			_ = json.Unmarshal(raw, &req)
			mu.Lock()
			calls++
			c := calls
			messages = append(messages, string(req.Messages))
			mu.Unlock()
			if c == 1 {
				// Swap snapshot to v2 before attempt 2 runs!
				nextDoc := strings.Replace(withPrompts(makePrompt(2))(baseDoc), `"version":1`, `"version":2`, 1)
				nextSnap, err := policy.Parse([]byte(nextDoc), policy.Options{
					AllowedHosts:      []string{strings.TrimPrefix(h.policies.Current().Deployments[0].BaseURL, "http://")},
					AllowInsecureFake: true,
					EnforceLimits:     true,
				})
				if err != nil {
					t.Errorf("parse swapped snapshot: %v", err)
				} else {
					h.policies.Confirm(nextSnap, time.Now())
				}
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			r.Body = io.NopCloser(bytes.NewReader(raw))
			h.provider.ServeHTTP(w, r)
		}),
	})

	resp := h.post(`{"model":"chat-default","prompt":{"id":"swap-prompt"},"messages":[{"role":"user","content":"hi"}]}`)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d: %+v", resp.StatusCode, readError(t, resp.Body))
	}
	if got := resp.Header.Get("X-Tollgate-Prompt-Version"); got != "1" {
		t.Errorf("X-Tollgate-Prompt-Version = %q, want 1", got)
	}
	answer(t, resp, false)

	mu.Lock()
	gotMessages := append([]string(nil), messages...)
	mu.Unlock()
	if len(gotMessages) != 2 || gotMessages[0] != gotMessages[1] || !strings.Contains(gotMessages[0], "SNAP_V1") {
		t.Errorf("messages across swap = %v, want two identical SNAP_V1", gotMessages)
	}
	for i, adm := range gate.admitted {
		if adm.Attempt.PromptVersion != 1 {
			t.Errorf("attempt %d: PromptVersion = %d, want 1", i+1, adm.Attempt.PromptVersion)
		}
	}

	// Subsequent request sees the swapped snapshot v2.
	resp2 := h.post(`{"model":"chat-default","prompt":{"id":"swap-prompt"},"messages":[{"role":"user","content":"hi"}]}`)
	if resp2.StatusCode != http.StatusOK || resp2.Header.Get("X-Tollgate-Prompt-Version") != "2" {
		t.Errorf("next request status=%d version=%q, want 200 / 2", resp2.StatusCode, resp2.Header.Get("X-Tollgate-Prompt-Version"))
	}
	answer(t, resp2, false)
}

// Covers INV-01: identical 404 (prompt_not_found) for foreign tenant, foreign
// project, unknown prompt, and environment not in use.
func TestPromptNotFoundIdenticalAcrossIsolationCases(t *testing.T) {
	const (
		otherProjToken   = "tgw_k_proj2_dededededededededededededededededededededededededededededededede"
		otherTenantToken = "tgw_k_other_dededededededededededededededededededededededededededededededede"
	)
	h := start(t, options{snapshot: func(doc string) string {
		// Add a second tenant and keys for second project + second tenant.
		var snap map[string]any
		if err := json.Unmarshal([]byte(doc), &snap); err != nil {
			t.Fatal(err)
		}
		tenants := snap["tenants"].([]any)
		tOther := map[string]any{"id": "t_other", "allowed_regions": []string{"local"}, "allowed_retention": []string{"zero"}}
		snap["tenants"] = append(tenants, tOther)

		keys := snap["keys"].([]any)
		baseKey := keys[0].(map[string]any)
		cloneKey := func(id, tenant, project string) map[string]any {
			k := map[string]any{}
			for kk, vv := range baseKey {
				k[kk] = vv
			}
			k["id"], k["tenant_id"], k["project_id"] = id, tenant, project
			return k
		}
		snap["keys"] = append(keys,
			cloneKey("k_proj2", "t_dev", "p_other"),
			cloneKey("k_other", "t_other", "p_other"),
		)
		raw, _ := json.Marshal(snap)
		return withPrompts(supportPromptJSON)(string(raw))
	}})

	cases := map[string]struct{ token, body string }{
		"unknown prompt": {devToken, `{"model":"chat-default","prompt":{"id":"no-such-prompt"},"messages":[]}`},
		"env not in use": {devToken, `{"model":"chat-default","prompt":{"id":"support-reply","environment":"staging"},"messages":[]}`},
		"other project":  {otherProjToken, `{"model":"chat-default","prompt":{"id":"support-reply"},"messages":[]}`},
		"other tenant":   {otherTenantToken, `{"model":"chat-default","prompt":{"id":"support-reply"},"messages":[]}`},
	}

	var baseline wireError
	first := true
	for name, tc := range cases {
		req := h.request(t.Context(), tc.body)
		req.Header.Set("Authorization", "Bearer "+tc.token)
		resp := h.do(req)
		if resp.StatusCode != http.StatusNotFound {
			t.Errorf("%s: status = %d, want 404", name, resp.StatusCode)
		}
		if got := resp.Header.Get("X-Tollgate-Prompt-Version"); got != "" {
			t.Errorf("%s: unexpected prompt version header %q", name, got)
		}
		e := readError(t, resp.Body)
		if e.Code != "prompt_not_found" {
			t.Errorf("%s: code = %q, want prompt_not_found", name, e.Code)
		}
		e.RequestID = ""
		if first {
			baseline, first = e, false
		} else if !reflect.DeepEqual(e, baseline) {
			t.Errorf("%s: error %+v differs from baseline %+v", name, e, baseline)
		}
	}
	if h.provider.Stats().Started != 0 {
		t.Errorf("provider called %d times", h.provider.Stats().Started)
	}
}

func TestBrokenPromptReturns503WhileValidPromptSucceeds(t *testing.T) {
	const brokenPrompt = `{
		"id": "prm_broken",
		"tenant_id": "t_dev",
		"project_id": "p_dev",
		"name": "broken-prompt",
		"environments": [{"name": "production", "stable_version": 1}],
		"versions": [{"version": 1, "messages": [{"role": "system", "content": "CANARY_BROKEN_TMPL {{bad-var}}"}]}]
	}`
	h := start(t, options{snapshot: withPrompts(supportPromptJSON + "," + brokenPrompt)})

	// Broken prompt returns 503 prompt_unavailable.
	resp := h.post(`{"model":"chat-default","prompt":{"id":"broken-prompt"},"messages":[]}`)
	e := readError(t, resp.Body)
	if resp.StatusCode != http.StatusServiceUnavailable || e.Code != "prompt_unavailable" || resp.Header.Get("X-Should-Retry") != "false" {
		t.Errorf("broken prompt: status=%d X-Should-Retry=%q err=%+v", resp.StatusCode, resp.Header.Get("X-Should-Retry"), e)
	}
	if resp.Header.Get("X-Tollgate-Prompt-Version") != "" {
		t.Errorf("unexpected version header on 503")
	}

	// Valid prompt still works.
	okResp := h.post(`{"model":"chat-default","prompt":{"id":"support-reply","variables":{"customer":"Kim"}},"messages":[]}`)
	if okResp.StatusCode != http.StatusOK || okResp.Header.Get("X-Tollgate-Prompt-Version") != "1" {
		t.Errorf("valid prompt: status=%d version=%q", okResp.StatusCode, okResp.Header.Get("X-Tollgate-Prompt-Version"))
	}
	answer(t, okResp, false)

	// /readyz stays 200 and /policy reports the broken prompt without leaking template text.
	if code := h.ops("/readyz").Code; code != http.StatusOK {
		t.Errorf("/readyz = %d, want 200", code)
	}
	policyBody := h.ops("/policy").Body.String()
	if strings.Contains(policyBody, "CANARY_BROKEN_TMPL") {
		t.Errorf("/policy leaked template text: %s", policyBody)
	}
	var status policyStatus
	if err := json.Unmarshal([]byte(policyBody), &status); err != nil {
		t.Fatal(err)
	}
	if len(status.Unusable) != 1 || status.Unusable[0].Prompt != "prm_broken" {
		t.Errorf("/policy unusable = %+v, want prm_broken", status.Unusable)
	}
}

func TestPromptVariableErrorsAndBuiltSizeLimit(t *testing.T) {
	const multiVarPrompt = `{
		"id": "prm_vars",
		"tenant_id": "t_dev",
		"project_id": "p_dev",
		"name": "vars-prompt",
		"environments": [{"name": "production", "stable_version": 1}],
		"versions": [{"version": 1, "messages": [{"role": "system", "content": "Hello {{first}} {{second}}"}]}]
	}`
	const expandPrompt = `{
		"id": "prm_expand",
		"tenant_id": "t_dev",
		"project_id": "p_dev",
		"name": "expand-prompt",
		"environments": [{"name": "production", "stable_version": 1}],
		"versions": [{"version": 1, "messages": [{"role": "system", "content": "` + "{{x}}{{x}}{{x}}{{x}}{{x}}{{x}}{{x}}{{x}}{{x}}{{x}}" + `"}]}]
	}`
	h := start(t, options{
		config:   func(c *Config) { c.MaxRequestBytes = 1024 },
		snapshot: withPrompts(multiVarPrompt + "," + expandPrompt),
	})

	// Missing variable: 400 naming variable, never value.
	const secretVal = "CANARY_VALUE_SECRET"
	resp := h.post(`{"model":"chat-default","prompt":{"id":"vars-prompt","variables":{"first":"` + secretVal + `"}},"messages":[]}`)
	e := readError(t, resp.Body)
	if resp.StatusCode != http.StatusBadRequest || e.Code != "invalid_request" || !strings.Contains(e.Message, "second") || strings.Contains(e.Message, secretVal) {
		t.Errorf("missing var: status=%d err=%+v", resp.StatusCode, e)
	}

	// Unknown variable: 400 naming variable, never value.
	resp = h.post(`{"model":"chat-default","prompt":{"id":"vars-prompt","variables":{"first":"a","second":"b","mystery":"` + secretVal + `"}},"messages":[]}`)
	e = readError(t, resp.Body)
	if resp.StatusCode != http.StatusBadRequest || e.Code != "invalid_request" || !strings.Contains(e.Message, "mystery") || strings.Contains(e.Message, secretVal) {
		t.Errorf("unknown var: status=%d err=%+v", resp.StatusCode, e)
	}

	// Oversized multi-byte unknown variable name is truncated to valid UTF-8 in both Param and Message.
	longVar := "a" + strings.Repeat("ế", 80) // 241 bytes; byte 128 splits a 3-byte rune
	resp = h.post(`{"model":"chat-default","prompt":{"id":"vars-prompt","variables":{"first":"a","second":"b","` + longVar + `":"` + secretVal + `"}},"messages":[]}`)
	e = readError(t, resp.Body)
	if resp.StatusCode != http.StatusBadRequest || e.Code != "invalid_request" {
		t.Errorf("long unknown var: status=%d err=%+v", resp.StatusCode, e)
	}
	if e.Param == nil {
		t.Fatalf("long unknown var: expected non-nil param, err=%+v", e)
	}
	if !utf8.ValidString(*e.Param) || !utf8.ValidString(e.Message) {
		t.Errorf("invalid UTF-8 in error: param=%q msg=%q", *e.Param, e.Message)
	}
	if len(*e.Param) > 131 || !strings.HasSuffix(*e.Param, "...") {
		t.Errorf("param not bounded: len=%d param=%q", len(*e.Param), *e.Param)
	}
	if len(e.Message) > 200 || !strings.Contains(e.Message, "...") || strings.Contains(e.Message, secretVal) {
		t.Errorf("message not bounded or leaked secret: len=%d msg=%q", len(e.Message), e.Message)
	}

	// Built messages > MaxRequestBytes (1024): raw body ~260 bytes, expanded x*10 > 1200 bytes -> 413.
	bigX := strings.Repeat("A", 120)
	resp = h.post(`{"model":"chat-default","prompt":{"id":"expand-prompt","variables":{"x":"` + bigX + `"}},"messages":[]}`)
	e = readError(t, resp.Body)
	if resp.StatusCode != http.StatusRequestEntityTooLarge || e.Code != "request_too_large" {
		t.Errorf("oversized built request: status=%d err=%+v", resp.StatusCode, e)
	}
	if h.provider.Stats().Started != 0 {
		t.Errorf("provider called %d times on rejected requests", h.provider.Stats().Started)
	}
}

// Covers INV-12: reservation and cost routing cover the built prompt text.
func TestPromptReservationCoversBuiltMessages(t *testing.T) {
	largeText := strings.Repeat("prompt instructions ", 400) // 8000 bytes
	largePrompt := fmt.Sprintf(`{
		"id": "prm_large",
		"tenant_id": "t_dev",
		"project_id": "p_dev",
		"name": "large-prompt",
		"environments": [{"name": "production", "stable_version": 1}],
		"versions": [{"version": 1, "messages": [{"role": "system", "content": %q}]}]
	}`, largeText)

	gate := &scriptedGate{}
	h := start(t, options{gate: gate, snapshot: withPrompts(largePrompt)})

	rawBody := `{"model":"chat-default","prompt":{"id":"large-prompt"},"messages":[]}`
	resp := h.post(rawBody)
	answer(t, resp, false)

	if len(gate.admitted) != 1 {
		t.Fatalf("admitted = %d, want 1", len(gate.admitted))
	}
	rawEstimate := admission.EstimateInput([]byte(rawBody))
	promptEstimate := admission.EstimateInput([]byte(largeText))
	gotEstimate := gate.admitted[0].Attempt.InputTokens
	if gotEstimate < promptEstimate || gotEstimate <= rawEstimate*10 {
		t.Errorf("reserved InputTokens = %d, rawEstimate = %d, promptEstimate = %d", gotEstimate, rawEstimate, promptEstimate)
	}

	// Cost routing also sees the built prompt's input size.
	t.Run("cost routing", func(t *testing.T) {
		veryLarge := fmt.Sprintf(`{
			"id": "prm_huge",
			"tenant_id": "t_dev",
			"project_id": "p_dev",
			"name": "huge-prompt",
			"environments": [{"name": "production", "stable_version": 1}],
			"versions": [{"version": 1, "messages": [{"role": "system", "content": %q}]}]
		}`, strings.Repeat("a long text ", 2000))
		cheapInput := object{"id": "d_in", "price": object{"version": 1, "input_micro_usd_per_mtok": 1_000_000, "output_micro_usd_per_mtok": 9_000_000}}
		cheapOutput := object{"id": "d_out", "price": object{"version": 1, "input_micro_usd_per_mtok": 5_000_000, "output_micro_usd_per_mtok": 1_000_000}}
		hc := start(t, options{snapshot: func(doc string) string {
			return withPrompts(veryLarge)(models("cost", cheapInput, cheapOutput)(doc))
		}})
		readCompletion(t, hc.post(`{"model":"chat-default","max_completion_tokens":1000,"prompt":{"id":"huge-prompt"},"messages":[]}`))
		if got := hc.calledModel(); got != "d_in" {
			t.Errorf("cost routing picked %q, want d_in", got)
		}
	})

	// Built messages pass capability checks (user prompt message + client system message needs mid_conversation_system).
	t.Run("capability check on built messages", func(t *testing.T) {
		userPrompt := `{
			"id": "prm_user",
			"tenant_id": "t_dev",
			"project_id": "p_dev",
			"name": "user-prompt",
			"environments": [{"name": "production", "stable_version": 1}],
			"versions": [{"version": 1, "messages": [{"role": "user", "content": "first"}]}]
		}`
		hc := start(t, options{snapshot: func(doc string) string {
			return withPrompts(userPrompt)(models("priority", object{"id": "d_no_mid", "capabilities": []string{}})(doc))
		}})
		resp := hc.post(`{"model":"chat-default","prompt":{"id":"user-prompt"},"messages":[{"role":"system","content":"late system"}]}`)
		e := readError(t, resp.Body)
		if resp.StatusCode != http.StatusBadRequest || e.Code != "no_capable_deployment" {
			t.Errorf("got %d %+v, want 400 no_capable_deployment", resp.StatusCode, e)
		}
	})
}

// Covers INV-10: template text, variable values, and rollout_key never appear in
// logs, OTel spans, Prometheus metrics, or error bodies; prompt_id and
// prompt_version are in logs & spans, and NEVER metric labels.
func TestPromptINV10CanaryAndTelemetry(t *testing.T) {
	const (
		canaryTemplate = "CANARY_TMPL_7a91"
		canaryBroken   = "CANARY_BROKEN_8b22"
		canaryVarVal   = "CANARY_VARVAL_9c33"
		canaryRollout  = "CANARY_ROLLOUT_0d44"
	)
	prompts := fmt.Sprintf(`{
		"id": "prm_canary",
		"tenant_id": "t_dev",
		"project_id": "p_dev",
		"name": "canary-prompt",
		"environments": [{"name": "production", "stable_version": 1, "new_version": 2, "percent": 50}],
		"versions": [
			{"version": 1, "messages": [{"role": "system", "content": "%s {{secret}}"}]},
			{"version": 2, "messages": [{"role": "system", "content": "%s v2 {{secret}}"}]}
		]
	},{
		"id": "prm_broken_c",
		"tenant_id": "t_dev",
		"project_id": "p_dev",
		"name": "broken-canary",
		"environments": [{"name": "production", "stable_version": 1}],
		"versions": [{"version": 1, "messages": [{"role": "system", "content": "%s {{bad-var}}"}]}]
	}`, canaryTemplate, canaryTemplate, canaryBroken)

	h := start(t, options{
		config:   func(c *Config) { c.MaxRequestBytes = 4096 },
		snapshot: withPrompts(prompts),
	})

	var errorBodies strings.Builder
	postAndCapture := func(body string, expectOK bool, stream bool) {
		resp := h.post(body)
		if expectOK {
			answer(t, resp, stream)
			return
		}
		raw, _ := io.ReadAll(resp.Body)
		errorBodies.Write(raw)
	}

	// Non-streaming & streaming success.
	postAndCapture(`{"model":"chat-default","prompt":{"id":"canary-prompt","rollout_key":"`+canaryRollout+`","variables":{"secret":"`+canaryVarVal+`"}},"messages":[{"role":"user","content":"hi"}]}`, true, false)
	postAndCapture(`{"model":"chat-default","stream":true,"prompt":{"id":"canary-prompt","rollout_key":"`+canaryRollout+`","variables":{"secret":"`+canaryVarVal+`"}},"messages":[{"role":"user","content":"hi"}]}`, true, true)
	// Missing variable 400.
	postAndCapture(`{"model":"chat-default","prompt":{"id":"canary-prompt","rollout_key":"`+canaryRollout+`","variables":{}},"messages":[]}`, false, false)
	// Unknown variable 400 (value is canary!).
	postAndCapture(`{"model":"chat-default","prompt":{"id":"canary-prompt","rollout_key":"`+canaryRollout+`","variables":{"secret":"`+canaryVarVal+`","extra":"`+canaryVarVal+`"}},"messages":[]}`, false, false)
	// Invalid rollout_key (>256 chars containing canary).
	longKey := canaryRollout + strings.Repeat("x", 260)
	postAndCapture(`{"model":"chat-default","prompt":{"id":"canary-prompt","rollout_key":"`+longKey+`","variables":{"secret":"`+canaryVarVal+`"}},"messages":[]}`, false, false)
	// Broken prompt 503.
	postAndCapture(`{"model":"chat-default","prompt":{"id":"broken-canary","rollout_key":"`+canaryRollout+`"},"messages":[]}`, false, false)
	// Non-prompt request.
	postAndCapture(chatBody(false, "plain", ""), true, false)

	eventually(t, "all 7 request log lines", func() bool {
		return strings.Count(h.logs.String(), `"msg":"request"`) == 7
	})

	spans := h.spans.GetSpans()
	var metrics metricdata.ResourceMetrics
	if err := h.reader.Collect(t.Context(), &metrics); err != nil {
		t.Fatal(err)
	}
	policyBody := h.ops("/policy").Body.String()

	combined := h.logs.String() + "\n" + fmt.Sprintf("%+v\n%+v", spans, metrics) + "\n" + errorBodies.String() + "\n" + policyBody
	for name, forbidden := range map[string]string{
		"template text":        canaryTemplate,
		"broken template text": canaryBroken,
		"variable value":       canaryVarVal,
		"rollout_key":          canaryRollout,
	} {
		if strings.Contains(combined, forbidden) {
			t.Errorf("telemetry/errors leaked %s (%s)", name, forbidden)
		}
	}

	// Verify prompt_id and prompt_version appear in logs & spans for prompt requests.
	if !strings.Contains(h.logs.String(), `"prompt_id":"prm_canary"`) || !strings.Contains(h.logs.String(), `"prompt_version":`) {
		t.Errorf("logs missing prompt_id/prompt_version: %s", h.logs.String())
	}
	foundSpanPromptID, foundSpanPromptVer := false, false
	for _, sp := range spans {
		for _, a := range sp.Attributes {
			if a.Key == "tollgate.prompt_id" && a.Value.AsString() == "prm_canary" {
				foundSpanPromptID = true
			}
			if a.Key == "tollgate.prompt_version" && a.Value.AsInt64() >= 1 {
				foundSpanPromptVer = true
			}
		}
	}
	if !foundSpanPromptID || !foundSpanPromptVer {
		t.Errorf("spans missing prompt attributes: id=%v ver=%v", foundSpanPromptID, foundSpanPromptVer)
	}

	// Verify prompt_id and prompt_version are NEVER Prometheus/OTel metric labels.
	checkSet := func(metricName string, set attribute.Set) {
		for _, kv := range set.ToSlice() {
			if strings.Contains(string(kv.Key), "prompt") {
				t.Errorf("metric %s has forbidden prompt label %q", metricName, kv.Key)
			}
		}
	}
	for _, scope := range metrics.ScopeMetrics {
		for _, m := range scope.Metrics {
			switch data := m.Data.(type) {
			case metricdata.Sum[int64]:
				for _, p := range data.DataPoints {
					checkSet(m.Name, p.Attributes)
				}
			case metricdata.Histogram[float64]:
				for _, p := range data.DataPoints {
					checkSet(m.Name, p.Attributes)
				}
			case metricdata.Gauge[int64]:
				for _, p := range data.DataPoints {
					checkSet(m.Name, p.Attributes)
				}
			case metricdata.Gauge[float64]:
				for _, p := range data.DataPoints {
					checkSet(m.Name, p.Attributes)
				}
			}
		}
	}
}
