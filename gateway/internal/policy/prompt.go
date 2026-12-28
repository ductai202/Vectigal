package policy

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"maps"
	"math"
	"math/rand/v2"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	maxPromptMessages   = 20
	maxPromptVariables  = 50
	maxPromptTextBytes  = 32 << 10 // 32 KiB
	rolloutBucketCount  = 10_000
	rolloutPercentScale = 100
)

var (
	idPattern         = regexp.MustCompile(`^[a-z0-9_]{1,64}$`)
	promptNamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
)

// Prompt resolution and rendering errors.
var (
	ErrPromptNotFound    = errors.New("policy: prompt not found")
	ErrPromptUnavailable = errors.New("policy: prompt unavailable")
	ErrPromptTooLarge    = errors.New("policy: rendered prompt exceeds size limit")
)

// VariableError reports a missing or unexpected prompt variable. It holds only
// the variable name, never any value (INV-10).
type VariableError struct {
	Name    string
	Missing bool
}

func (e *VariableError) Error() string {
	if e.Missing {
		return fmt.Sprintf("policy: missing prompt variable %q", e.Name)
	}
	return fmt.Sprintf("policy: unknown prompt variable %q", e.Name)
}

// Prompt is a validated prompt loaded from a policy snapshot.
type Prompt struct {
	ID        string
	TenantID  string
	ProjectID string
	Name      string

	envs     map[string]*PromptEnvironment
	versions map[int64]*PromptVersion
}

// PromptEnvironment describes the active version(s) for one environment.
type PromptEnvironment struct {
	Name          string
	StableVersion int64
	NewVersion    *int64
	Percent       int64
}

// PromptVersion is one immutable version of a prompt, with templates parsed once at load.
type PromptVersion struct {
	Version   int64
	Messages  []PromptMessage
	Variables []string

	varSet map[string]struct{}
}

// PromptMessage is one parsed template message in a prompt version.
type PromptMessage struct {
	Role     string
	template Template
}

// RenderedMessage is one message produced by substituting variables into a PromptVersion.
type RenderedMessage struct {
	Role    string
	Content string
}

// Template is a pre-parsed message template.
type Template struct {
	parts            []templatePart
	variables        []string
	varCounts        map[string]int64
	literalUTF8Bytes int64
	literalJSONBytes int64
}

type templatePart struct {
	isVar bool
	text  string
}

// Variables returns the unique variable names in order of first use.
func (t Template) Variables() []string {
	return slices.Clone(t.variables)
}

// ParseTemplate parses a prompt message template according to contracts/prompts/templates.json.
// Errors never include the template text (INV-10).
func ParseTemplate(src string) (Template, error) {
	if src == "" {
		return Template{}, errors.New("template content must not be empty")
	}
	var tmpl Template
	tmpl.varCounts = map[string]int64{}
	for i := 0; i < len(src); {
		idx := strings.Index(src[i:], "{{")
		if idx < 0 {
			lit := src[i:]
			tmpl.parts = append(tmpl.parts, templatePart{text: lit})
			tmpl.literalUTF8Bytes += int64(len(lit))
			tmpl.literalJSONBytes += jsonStringContentBytes(lit)
			break
		}
		if idx > 0 {
			lit := src[i : i+idx]
			tmpl.parts = append(tmpl.parts, templatePart{text: lit})
			tmpl.literalUTF8Bytes += int64(len(lit))
			tmpl.literalJSONBytes += jsonStringContentBytes(lit)
		}
		start := i + idx + 2
		end := strings.Index(src[start:], "}}")
		if end < 0 {
			return Template{}, errors.New("unclosed template variable")
		}
		name := src[start : start+end]
		if !validVariableName(name) {
			return Template{}, errors.New("invalid template variable name")
		}
		tmpl.parts = append(tmpl.parts, templatePart{isVar: true, text: name})
		if tmpl.varCounts[name] == 0 {
			tmpl.variables = append(tmpl.variables, name)
		}
		tmpl.varCounts[name]++
		i = start + end + 2
	}
	return tmpl, nil
}

func validVariableName(name string) bool {
	if len(name) == 0 || len(name) > 64 {
		return false
	}
	for i := 0; i < len(name); i++ {
		c := name[i]
		letter := (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '_'
		digit := c >= '0' && c <= '9'
		if i == 0 && !letter {
			return false
		}
		if !letter && !digit {
			return false
		}
	}
	return true
}

func makeVarSet(vars []string) map[string]struct{} {
	set := make(map[string]struct{}, len(vars))
	for _, name := range vars {
		set[name] = struct{}{}
	}
	return set
}

// jsonStringContentBytes returns the exact byte length of s when encoded as a
// JSON string by encoding/json/v2, excluding the surrounding quotes.
func jsonStringContentBytes(s string) int64 {
	var n int64
	for i := 0; i < len(s); {
		b := s[i]
		if b < 0x80 {
			switch b {
			case '"', '\\', '\b', '\f', '\n', '\r', '\t':
				n += 2
			default:
				if b < 0x20 {
					n += 6
				} else {
					n++
				}
			}
			i++
			continue
		}
		r, size := utf8.DecodeRuneInString(s[i:])
		if r == utf8.RuneError && size == 1 {
			n += 3 // encoding/json/v2 replaces invalid UTF-8 bytes with U+FFFD
			i++
			continue
		}
		n += int64(size)
		i += size
	}
	return n
}

func addChecked(total, delta, limit int64) (int64, bool) {
	if delta < 0 || total > limit || delta > limit-total {
		return 0, false
	}
	return total + delta, true
}

func mulChecked(count, unit, limit int64) (int64, bool) {
	if count == 0 || unit == 0 {
		return 0, true
	}
	if count < 0 || unit < 0 || limit < 0 || unit > limit/count {
		return 0, false
	}
	return count * unit, true
}

// Render validates vars, checks the exact JSON-encoded message size against maxBytes
// before allocating any rendered string, and performs single-pass substitution.
func (v *PromptVersion) Render(vars map[string]string, maxBytes int64) ([]RenderedMessage, error) {
	for _, name := range v.Variables {
		if _, ok := vars[name]; !ok {
			return nil, &VariableError{Name: name, Missing: true}
		}
	}
	if len(vars) > len(v.varSet) {
		for _, name := range slices.Sorted(maps.Keys(vars)) {
			if _, ok := v.varSet[name]; !ok {
				return nil, &VariableError{Name: name, Missing: false}
			}
		}
	}
	if maxBytes < 0 {
		return nil, ErrPromptTooLarge
	}

	varJSONLen := make(map[string]int64, len(v.Variables))
	for _, name := range v.Variables {
		varJSONLen[name] = jsonStringContentBytes(vars[name])
	}

	var encodedTotal int64
	utf8Lens := make([]int, len(v.Messages))
	maxUTF8 := min(maxBytes, int64(math.MaxInt))
	for i := range v.Messages {
		m := &v.Messages[i]
		// {"role":"<role>","content":"<content>"} plus comma separator after the first message.
		overhead := int64(len(`{"role":"","content":""}`) + len(m.Role))
		if i > 0 {
			overhead++
		}
		var ok bool
		if encodedTotal, ok = addChecked(encodedTotal, overhead, maxBytes); !ok {
			return nil, ErrPromptTooLarge
		}
		if encodedTotal, ok = addChecked(encodedTotal, m.template.literalJSONBytes, maxBytes); !ok {
			return nil, ErrPromptTooLarge
		}
		msgUTF8 := m.template.literalUTF8Bytes
		if msgUTF8 > maxUTF8 {
			return nil, ErrPromptTooLarge
		}
		for name, count := range m.template.varCounts {
			addedJSON, ok := mulChecked(count, varJSONLen[name], maxBytes-encodedTotal)
			if !ok {
				return nil, ErrPromptTooLarge
			}
			encodedTotal += addedJSON

			addedUTF8, ok := mulChecked(count, int64(len(vars[name])), maxUTF8-msgUTF8)
			if !ok {
				return nil, ErrPromptTooLarge
			}
			msgUTF8 += addedUTF8
		}
		utf8Lens[i] = int(msgUTF8)
	}

	out := make([]RenderedMessage, len(v.Messages))
	for i := range v.Messages {
		m := &v.Messages[i]
		var b strings.Builder
		b.Grow(utf8Lens[i])
		for _, part := range m.template.parts {
			if part.isVar {
				b.WriteString(vars[part.text])
			} else {
				b.WriteString(part.text)
			}
		}
		out[i] = RenderedMessage{Role: m.Role, Content: b.String()}
	}
	return out, nil
}

// PickVersion selects the version to use for one request. Raising percent never
// moves a rolloutKey from NewVersion back to StableVersion.
func (p *Prompt) PickVersion(env *PromptEnvironment, rolloutKey string) *PromptVersion {
	if env.NewVersion == nil || env.Percent <= 0 {
		return p.versions[env.StableVersion]
	}
	var bucket uint64
	if rolloutKey != "" {
		h := sha256.New()
		_, _ = h.Write([]byte(p.ID))
		_, _ = h.Write([]byte{0})
		_, _ = h.Write([]byte(env.Name))
		_, _ = h.Write([]byte{0})
		_, _ = h.Write([]byte(strconv.FormatInt(*env.NewVersion, 10)))
		_, _ = h.Write([]byte{0})
		_, _ = h.Write([]byte(rolloutKey))
		var sum [sha256.Size]byte
		h.Sum(sum[:0])
		bucket = binary.BigEndian.Uint64(sum[:8]) % rolloutBucketCount
	} else {
		bucket = rand.Uint64N(rolloutBucketCount) //nolint:gosec // rollout draw needs no secret randomness
	}
	if bucket < uint64(env.Percent)*rolloutPercentScale {
		return p.versions[*env.NewVersion]
	}
	return p.versions[env.StableVersion]
}

// ResolvePrompt looks up an active prompt and environment for one tenant and project.
// Unknown prompts, foreign tenants/projects, and unused environments all return
// ErrPromptNotFound (INV-01). A prompt that failed validation returns ErrPromptUnavailable.
func (s *Snapshot) ResolvePrompt(tenantID, projectID, name, env string) (*Prompt, *PromptEnvironment, error) {
	key := promptKey{tenantID: tenantID, projectID: projectID, name: name}
	if reason, blocked := s.blockedPrompts[key]; blocked {
		return nil, nil, fmt.Errorf("%w: %s", ErrPromptUnavailable, reason)
	}
	p := s.promptsByKey[key]
	if p == nil {
		return nil, nil, ErrPromptNotFound
	}
	e := p.envs[env]
	if e == nil {
		return nil, nil, ErrPromptNotFound
	}
	return p, e, nil
}

type promptKey struct {
	tenantID  string
	projectID string
	name      string
}

type projectPromptKey struct {
	projectID string
	name      string
}

type rawPrompt struct {
	ID           string         `json:"id"`
	TenantID     string         `json:"tenant_id"`
	ProjectID    string         `json:"project_id"`
	Name         string         `json:"name"`
	Environments []rawPromptEnv `json:"environments"`
	Versions     []rawVersion   `json:"versions"`
}

type rawPromptEnv struct {
	Name          string         `json:"name"`
	StableVersion int64          `json:"stable_version"`
	NewVersion    jsontext.Value `json:"new_version"`
	Percent       jsontext.Value `json:"percent"`
}

type rawVersion struct {
	Version  int64        `json:"version"`
	Messages []rawMessage `json:"messages"`
}

type rawMessage struct {
	Role    string         `json:"role"`
	Content jsontext.Value `json:"content"`
}

type promptHint struct {
	id, tenantID, projectID, name string
}

func extractPromptHint(raw jsontext.Value) promptHint {
	var fields map[string]jsontext.Value
	if err := json.Unmarshal(raw, &fields); err != nil {
		return promptHint{}
	}
	readStr := func(name string) string {
		v, ok := fields[name]
		if !ok || v.Kind() != '"' {
			return ""
		}
		var s string
		if json.Unmarshal(v, &s) != nil {
			return ""
		}
		return s
	}
	return promptHint{
		id:        readStr("id"),
		tenantID:  readStr("tenant_id"),
		projectID: readStr("project_id"),
		name:      readStr("name"),
	}
}

func (h promptHint) label(index int) string {
	if idPattern.MatchString(h.id) {
		return h.id
	}
	if promptNamePattern.MatchString(h.name) {
		return h.name
	}
	return fmt.Sprintf("prompts[%d]", index)
}

func (s *Snapshot) loadPrompts() {
	s.promptsByKey = make(map[promptKey]*Prompt, len(s.Prompts))
	s.blockedPrompts = map[promptKey]string{}
	seenIDs := make(map[string]bool, len(s.Prompts))
	seenProjectName := make(map[projectPromptKey]promptKey, len(s.Prompts))

	recordBroken := func(index int, hint promptHint, reason string) {
		s.unusablePrompts = append(s.unusablePrompts, Unusable{Prompt: hint.label(index), Reason: reason})
		if hint.tenantID != "" && hint.projectID != "" && hint.name != "" {
			key := promptKey{tenantID: hint.tenantID, projectID: hint.projectID, name: hint.name}
			delete(s.promptsByKey, key)
			s.blockedPrompts[key] = reason
		}
	}

	for i, raw := range s.Prompts {
		hint := extractPromptHint(raw)
		p, err := decodePrompt(raw)
		if err != nil {
			recordBroken(i, hint, err.Error())
			continue
		}
		if seenIDs[p.ID] {
			recordBroken(i, hint, "duplicate prompt id")
			continue
		}
		pn := projectPromptKey{projectID: p.ProjectID, name: p.Name}
		if prev, dup := seenProjectName[pn]; dup {
			delete(s.promptsByKey, prev)
			s.blockedPrompts[prev] = "duplicate prompt name in project"
			recordBroken(i, hint, "duplicate prompt name in project")
			continue
		}
		key := promptKey{tenantID: p.TenantID, projectID: p.ProjectID, name: p.Name}
		seenIDs[p.ID] = true
		seenProjectName[pn] = key
		s.promptsByKey[key] = p
	}
}

func decodePrompt(raw jsontext.Value) (*Prompt, error) {
	if raw.Kind() != '{' {
		return nil, errors.New("prompt must be a JSON object")
	}
	var rp rawPrompt
	if err := json.Unmarshal(raw, &rp, json.RejectUnknownMembers(true)); err != nil {
		return nil, errors.New(safeDecodeReason(err))
	}
	if !idPattern.MatchString(rp.ID) {
		return nil, errors.New("invalid prompt id")
	}
	if !idPattern.MatchString(rp.TenantID) {
		return nil, errors.New("invalid tenant_id")
	}
	if !idPattern.MatchString(rp.ProjectID) {
		return nil, errors.New("invalid project_id")
	}
	if !promptNamePattern.MatchString(rp.Name) {
		return nil, errors.New("invalid prompt name")
	}
	if len(rp.Environments) < 1 || len(rp.Environments) > 3 {
		return nil, errors.New("environments must have 1 to 3 entries")
	}

	envs := make(map[string]*PromptEnvironment, len(rp.Environments))
	referenced := map[int64]bool{}
	for _, re := range rp.Environments {
		switch re.Name {
		case "development", "staging", "production":
		default:
			return nil, errors.New("invalid environment name")
		}
		if envs[re.Name] != nil {
			return nil, errors.New("duplicate environment name")
		}
		if re.StableVersion < 1 {
			return nil, errors.New("stable_version must be positive")
		}
		hasNew, hasPct := len(re.NewVersion) > 0, len(re.Percent) > 0
		if hasNew != hasPct {
			return nil, errors.New("new_version and percent must be present together")
		}
		env := &PromptEnvironment{Name: re.Name, StableVersion: re.StableVersion}
		referenced[re.StableVersion] = true
		if hasNew {
			if re.NewVersion.Kind() != '0' || re.Percent.Kind() != '0' {
				return nil, errors.New("new_version and percent must be integers")
			}
			var nv, pct int64
			if err := json.Unmarshal(re.NewVersion, &nv); err != nil || nv < 1 || nv == re.StableVersion {
				return nil, errors.New("new_version must be positive and different from stable_version")
			}
			if err := json.Unmarshal(re.Percent, &pct); err != nil || pct < 0 || pct > 99 {
				return nil, errors.New("percent must be between 0 and 99")
			}
			env.NewVersion, env.Percent = &nv, pct
			referenced[nv] = true
		}
		envs[re.Name] = env
	}

	if len(rp.Versions) < 1 {
		return nil, errors.New("versions must not be empty")
	}
	versions := make(map[int64]*PromptVersion, len(rp.Versions))
	for _, rv := range rp.Versions {
		if rv.Version < 1 {
			return nil, errors.New("version must be positive")
		}
		if versions[rv.Version] != nil {
			return nil, errors.New("duplicate version number")
		}
		pv, err := parsePromptVersion(rv)
		if err != nil {
			return nil, fmt.Errorf("version %d: %w", rv.Version, err)
		}
		versions[rv.Version] = pv
	}
	if len(versions) != len(referenced) {
		return nil, errors.New("versions must exactly match environments")
	}
	for v := range referenced {
		if versions[v] == nil {
			return nil, errors.New("environment references unknown version")
		}
	}

	return &Prompt{
		ID:        rp.ID,
		TenantID:  rp.TenantID,
		ProjectID: rp.ProjectID,
		Name:      rp.Name,
		envs:      envs,
		versions:  versions,
	}, nil
}

func parsePromptVersion(rv rawVersion) (*PromptVersion, error) {
	if len(rv.Messages) < 1 || len(rv.Messages) > maxPromptMessages {
		return nil, fmt.Errorf("messages must have 1 to %d entries", maxPromptMessages)
	}
	var (
		totalBytes int
		vars       []string
		varSet     = map[string]struct{}{}
		messages   = make([]PromptMessage, len(rv.Messages))
	)
	for i, rm := range rv.Messages {
		switch rm.Role {
		case "system", "developer", "user", "assistant":
		default:
			return nil, fmt.Errorf("message %d: invalid role", i)
		}
		if len(rm.Content) == 0 || rm.Content.Kind() != '"' {
			return nil, fmt.Errorf("message %d: content must be a non-empty string", i)
		}
		var content string
		if err := json.Unmarshal(rm.Content, &content); err != nil {
			return nil, fmt.Errorf("message %d: invalid content string", i)
		}
		if content == "" {
			return nil, fmt.Errorf("message %d: content must not be empty", i)
		}
		totalBytes += len(content)
		if totalBytes > maxPromptTextBytes {
			return nil, fmt.Errorf("total message text exceeds %d bytes", maxPromptTextBytes)
		}
		tmpl, err := ParseTemplate(content)
		if err != nil {
			return nil, fmt.Errorf("message %d: %w", i, err)
		}
		for _, name := range tmpl.variables {
			if _, ok := varSet[name]; !ok {
				varSet[name] = struct{}{}
				vars = append(vars, name)
				if len(vars) > maxPromptVariables {
					return nil, fmt.Errorf("too many unique variables (max %d)", maxPromptVariables)
				}
			}
		}
		messages[i] = PromptMessage{Role: rm.Role, template: tmpl}
	}
	return &PromptVersion{
		Version:   rv.Version,
		Messages:  messages,
		Variables: vars,
		varSet:    varSet,
	}, nil
}

// safeDecodeReason turns a JSON decoding error into a short diagnostic without
// echoing template content or arbitrary field values (INV-10).
func safeDecodeReason(err error) string {
	if semantic, ok := errors.AsType[*json.SemanticError](err); ok {
		ptr := string(semantic.JSONPointer)
		if len(ptr) > 64 {
			ptr = strings.ToValidUTF8(ptr[:64], "")
		}
		if errors.Is(err, json.ErrUnknownName) {
			return "unknown field at " + ptr
		}
		if ptr != "" {
			return "invalid JSON value at " + ptr
		}
	}
	return "invalid prompt JSON"
}
