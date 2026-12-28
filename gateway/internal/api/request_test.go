package api

import (
	"encoding/json/v2"
	"os"
	"strings"
	"testing"
)

const minimal = `"model":"chat-default","messages":[{"role":"user","content":"hi"}]`

// valid holds a well-formed value for every field the gateway honors.
var valid = map[string]string{
	"model":                 `"chat-default"`,
	"messages":              `[{"role":"user","content":"hi"}]`,
	"stream":                `true`,
	"stream_options":        `{"include_usage":true}`,
	"max_completion_tokens": `10`,
	"max_tokens":            `10`,
	"stop":                  `["END"]`,
	"temperature":           `0.5`,
	"top_p":                 `0.5`,
	"seed":                  `7`,
	"frequency_penalty":     `0.5`,
	"presence_penalty":      `0.5`,
	"tools":                 `[{"type":"function","function":{"name":"f","parameters":{"type":"object"}}}]`,
	"tool_choice":           `"auto"`,
	"parallel_tool_calls":   `false`,
	"response_format":       `{"type":"json_object"}`,
	"reasoning_effort":      `"low"`,
}

// neutral fields are accepted only with a value that changes nothing.
var neutral = map[string]string{"n": `1`, "store": `false`}

func bodyWith(field, value string) string {
	switch field {
	case "model":
		return `{"model":` + value + `,"messages":[{"role":"user","content":"hi"}]}`
	case "messages":
		return `{"model":"chat-default","messages":` + value + `}`
	case "tool_choice", "parallel_tool_calls":
		return `{` + minimal + `,"tools":` + valid["tools"] + `,"` + field + `":` + value + `}`
	case "stream_options":
		return `{` + minimal + `,"stream":true,"stream_options":` + value + `}`
	}
	return `{` + minimal + `,"` + field + `":` + value + `}`
}

// Covers INV-11: every field OpenAI documents is either sent upstream or rejected by name.
func TestEveryOpenAIFieldIsHonoredOrRejected(t *testing.T) {
	raw, err := os.ReadFile("testdata/openai_chat_fields.txt")
	if err != nil {
		t.Fatal(err)
	}
	seen := 0
	for field := range strings.Lines(string(raw)) {
		field = strings.TrimSpace(field)
		if field == "" || field[0] == '#' {
			continue
		}
		seen++
		t.Run(field, func(t *testing.T) {
			if value, ok := valid[field]; ok {
				assertSentUpstream(t, field, value)
				return
			}
			if value, ok := neutral[field]; ok {
				if _, apiErr := ParseRequest([]byte(bodyWith(field, value))); apiErr != nil {
					t.Errorf("neutral value rejected: %+v", apiErr)
				}
			}
			for _, value := range []string{`2`, `true`, `"x"`, `{}`, `[]`} {
				_, apiErr := ParseRequest([]byte(bodyWith(field, value)))
				if apiErr == nil {
					t.Fatalf("value %s was silently accepted", value)
				}
				if apiErr.Param != field {
					t.Errorf("value %s: error names %q, want %q", value, apiErr.Param, field)
				}
			}
		})
	}
	if seen < 30 {
		t.Fatalf("fixture has only %d fields", seen)
	}
}

func assertSentUpstream(t *testing.T, field, value string) {
	t.Helper()
	request, apiErr := ParseRequest([]byte(bodyWith(field, value)))
	if apiErr != nil {
		t.Fatalf("rejected: %+v", apiErr)
	}
	raw, err := json.Marshal(request.Upstream("chat-default", 1024))
	if err != nil {
		t.Fatal(err)
	}
	var sent, want map[string]any
	if err := json.Unmarshal(raw, &sent); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(bodyWith(field, value)), &want); err != nil {
		t.Fatal(err)
	}
	name := field
	if name == "max_tokens" {
		name = "max_completion_tokens"
	}
	got, _ := json.Marshal(sent[name], json.Deterministic(true))
	expected, _ := json.Marshal(want[field], json.Deterministic(true))
	if string(got) != string(expected) {
		t.Errorf("upstream %s = %s, want %s", name, got, expected)
	}
}

func TestInvalidRequestsAreRejectedByName(t *testing.T) {
	tests := map[string]struct{ body, code, param string }{
		"unknown field":            {`{` + minimal + `,"surprise":1}`, "unknown_parameter", "surprise"},
		"wrong case":               {`{` + minimal + `,"Temperature":1}`, "unknown_parameter", "Temperature"},
		"unknown nested field":     {`{"model":"m","messages":[{"role":"user","content":"hi","mood":"sad"}]}`, "unknown_parameter", "messages.0.mood"},
		"duplicate field":          {`{` + minimal + `,"stream":true,"stream":false}`, "invalid_request", "stream"},
		"wrong type":               {`{` + minimal + `,"temperature":"hot"}`, "invalid_request", "temperature"},
		"not JSON":                 {`{"model":`, "invalid_request", ""},
		"trailing data":            {`{` + minimal + `} {}`, "invalid_request", ""},
		"not an object":            {`[]`, "invalid_request", ""},
		"null":                     {`null`, "invalid_request", "model"},
		"missing model":            {`{"messages":[{"role":"user","content":"hi"}]}`, "invalid_request", "model"},
		"missing messages":         {`{"model":"m"}`, "invalid_request", "messages"},
		"empty messages":           {`{"model":"m","messages":[]}`, "invalid_request", "messages"},
		"unknown role":             {`{"model":"m","messages":[{"role":"wizard","content":"hi"}]}`, "invalid_request", "messages.0.role"},
		"missing content":          {`{"model":"m","messages":[{"role":"user"}]}`, "invalid_request", "messages.0.content"},
		"image part":               {`{"model":"m","messages":[{"role":"user","content":[{"type":"image_url","image_url":{"url":"http://x"}}]}]}`, "unsupported_parameter", "messages.0.content.0.type"},
		"tool result without ID":   {`{"model":"m","messages":[{"role":"tool","content":"1"}]}`, "invalid_request", "messages.0.tool_call_id"},
		"tool calls on user":       {`{"model":"m","messages":[{"role":"user","content":"x","tool_calls":[]}]}`, "invalid_request", "messages.0.tool_calls"},
		"both token limits":        {`{` + minimal + `,"max_tokens":1,"max_completion_tokens":1}`, "invalid_request", "max_tokens"},
		"zero token limit":         {`{` + minimal + `,"max_completion_tokens":0}`, "invalid_request", "max_completion_tokens"},
		"two choices":              {`{` + minimal + `,"n":2}`, "unsupported_parameter", "n"},
		"stored":                   {`{` + minimal + `,"store":true}`, "unsupported_parameter", "store"},
		"known but unsupported":    {`{` + minimal + `,"logit_bias":{}}`, "unsupported_parameter", "logit_bias"},
		"stream options no stream": {`{` + minimal + `,"stream_options":{"include_usage":true}}`, "invalid_request", "stream_options"},
		"tool choice no tools":     {`{` + minimal + `,"tool_choice":"auto"}`, "invalid_request", "tool_choice"},
		"bad tool choice":          {`{` + minimal + `,"tools":` + valid["tools"] + `,"tool_choice":"maybe"}`, "invalid_request", "tool_choice"},
		"tool choice extra":        {`{` + minimal + `,"tools":` + valid["tools"] + `,"tool_choice":{"type":"function","function":{"name":"f"},"x":1}}`, "invalid_request", "tool_choice"},
		"custom tool":              {`{` + minimal + `,"tools":[{"type":"custom","custom":{}}]}`, "unknown_parameter", "tools.0.custom"},
		"nameless tool":            {`{` + minimal + `,"tools":[{"type":"function","function":{"name":""}}]}`, "invalid_request", "tools.0.function.name"},
		"bad stop":                 {`{` + minimal + `,"stop":5}`, "invalid_request", "stop"},
		"bad response format":      {`{` + minimal + `,"response_format":{"type":"yaml"}}`, "invalid_request", "response_format.type"},
		"schema missing":           {`{` + minimal + `,"response_format":{"type":"json_schema"}}`, "invalid_request", "response_format.json_schema"},
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			_, apiErr := ParseRequest([]byte(test.body))
			if apiErr == nil {
				t.Fatal("request was accepted")
			}
			if apiErr.Status != 400 || apiErr.Code != test.code || apiErr.Param != test.param {
				t.Errorf("got %d %s %q, want 400 %s %q (%s)", apiErr.Status, apiErr.Code, apiErr.Param, test.code, test.param, apiErr.Message)
			}
		})
	}
}

func TestRequiredCapabilities(t *testing.T) {
	tools := `,"tools":` + valid["tools"]
	tests := map[string]struct{ extra, want string }{
		"plain":           {``, ""},
		"temperature":     {`,"temperature":0`, "temperature"},
		"tools":           {tools, "tools"},
		"auto choice":     {tools + `,"tool_choice":"auto"`, "tools"},
		"required choice": {tools + `,"tool_choice":"required"`, "tool_choice_forced,tools"},
		"named choice":    {tools + `,"tool_choice":{"type":"function","function":{"name":"f"}}`, "tool_choice_forced,tools"},
		"strict tool":     {`,"tools":[{"type":"function","function":{"name":"f","strict":true}}]`, "strict_tools,tools"},
		"JSON object":     {`,"response_format":{"type":"json_object"}`, "json_object"},
		"JSON schema":     {`,"response_format":{"type":"json_schema","json_schema":{"name":"x","schema":{}}}`, "json_schema"},
		"text format":     {`,"response_format":{"type":"text"}`, ""},
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			request, apiErr := ParseRequest([]byte(`{` + minimal + test.extra + `}`))
			if apiErr != nil {
				t.Fatal(apiErr)
			}
			var names []string
			for _, need := range request.Requirements() {
				names = append(names, need.Capability)
			}
			if got := strings.Join(names, ","); got != test.want {
				t.Errorf("capabilities = %q, want %q", got, test.want)
			}
		})
	}
	late := `{"model":"m","messages":[{"role":"user","content":"a"},{"role":"system","content":"b"}]}`
	request, apiErr := ParseRequest([]byte(late))
	if apiErr != nil {
		t.Fatal(apiErr)
	}
	if needs := request.Requirements(); len(needs) != 1 || needs[0].Capability != "mid_conversation_system" {
		t.Errorf("late system message needs %v", needs)
	}
}

func TestUpstreamRequestAlwaysAsksForUsageAndSetsLimit(t *testing.T) {
	request, apiErr := ParseRequest([]byte(`{` + minimal + `,"stream":true}`))
	if apiErr != nil {
		t.Fatal(apiErr)
	}
	raw, err := json.Marshal(request.Upstream("fake-1", 1024))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"model":"fake-1"`, `"include_usage":true`, `"max_completion_tokens":1024`} {
		if !strings.Contains(string(raw), want) {
			t.Errorf("upstream body %s lacks %s", raw, want)
		}
	}
	if request.IncludeUsage() {
		t.Error("client did not ask for usage")
	}
}

func TestPromptParsingValidationAndUpstreamStrip(t *testing.T) {
	// Valid minimal prompt with empty messages defaults environment to production.
	req, apiErr := ParseRequest([]byte(`{"model":"chat-default","prompt":{"id":"support-reply"},"messages":[]}`))
	if apiErr != nil {
		t.Fatalf("minimal prompt rejected: %+v", apiErr)
	}
	if req.Prompt == nil || req.Prompt.ID != "support-reply" || req.Prompt.Environment != "production" || req.Prompt.RolloutKey != "" || len(req.Messages) != 0 {
		t.Errorf("parsed = %+v, prompt = %+v", req, req.Prompt)
	}

	// Upstream MUST strip prompt.
	raw, err := json.Marshal(req.Upstream("fake-1", 512))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), `"prompt"`) {
		t.Errorf("upstream leaked prompt field: %s", raw)
	}

	// Full valid prompt with 256-char rollout_key and empty string variable value.
	key256 := strings.Repeat("a", 256)
	fullBody := `{"model":"chat-default","prompt":{"id":"support-reply","environment":"staging","rollout_key":"` + key256 + `","variables":{"name":"Kim","empty":""}},"messages":[{"role":"user","content":"hi"}]}`
	req, apiErr = ParseRequest([]byte(fullBody))
	if apiErr != nil {
		t.Fatalf("full prompt rejected: %+v", apiErr)
	}
	if req.Prompt.Environment != "staging" || req.Prompt.RolloutKey != key256 || req.Prompt.Variables["name"] != "Kim" || req.Prompt.Variables["empty"] != "" {
		t.Errorf("full prompt = %+v", req.Prompt)
	}

	// All invalid prompt cases including explicit JSON null on every field.
	key257 := strings.Repeat("a", 257)
	invalid := map[string]struct{ body, code, param string }{
		"prompt null":              {`{` + minimal + `,"prompt":null}`, "invalid_request", "prompt"},
		"prompt wrong type":        {`{` + minimal + `,"prompt":"p"}`, "invalid_request", "prompt"},
		"prompt unknown field":     {`{` + minimal + `,"prompt":{"id":"p","extra":1}}`, "unknown_parameter", "prompt.extra"},
		"prompt id missing":        {`{` + minimal + `,"prompt":{}}`, "invalid_request", "prompt.id"},
		"prompt id empty":          {`{` + minimal + `,"prompt":{"id":""}}`, "invalid_request", "prompt.id"},
		"prompt id null":           {`{` + minimal + `,"prompt":{"id":null}}`, "invalid_request", "prompt.id"},
		"prompt id wrong type":     {`{` + minimal + `,"prompt":{"id":123}}`, "invalid_request", "prompt.id"},
		"prompt env null":          {`{` + minimal + `,"prompt":{"id":"p","environment":null}}`, "invalid_request", "prompt.environment"},
		"prompt env empty":         {`{` + minimal + `,"prompt":{"id":"p","environment":""}}`, "invalid_request", "prompt.environment"},
		"prompt env invalid":       {`{` + minimal + `,"prompt":{"id":"p","environment":"qa"}}`, "invalid_request", "prompt.environment"},
		"prompt rollout_key null":  {`{` + minimal + `,"prompt":{"id":"p","rollout_key":null}}`, "invalid_request", "prompt.rollout_key"},
		"prompt rollout_key empty": {`{` + minimal + `,"prompt":{"id":"p","rollout_key":""}}`, "invalid_request", "prompt.rollout_key"},
		"prompt rollout_key >256":  {`{` + minimal + `,"prompt":{"id":"p","rollout_key":"` + key257 + `"}}`, "invalid_request", "prompt.rollout_key"},
		"prompt variables null":    {`{` + minimal + `,"prompt":{"id":"p","variables":null}}`, "invalid_request", "prompt.variables"},
		"prompt variables array":   {`{` + minimal + `,"prompt":{"id":"p","variables":[]}}`, "invalid_request", "prompt.variables"},
		"prompt var value null":    {`{` + minimal + `,"prompt":{"id":"p","variables":{"k":null}}}`, "invalid_request", "prompt.variables.k"},
		"prompt var value int":     {`{` + minimal + `,"prompt":{"id":"p","variables":{"k":42}}}`, "invalid_request", "prompt.variables.k"},
		"prompt var value bool":    {`{` + minimal + `,"prompt":{"id":"p","variables":{"k":true}}}`, "invalid_request", "prompt.variables.k"},
		"prompt missing messages":  {`{"model":"chat-default","prompt":{"id":"p"}}`, "invalid_request", "messages"},
		"prompt null messages":     {`{"model":"chat-default","prompt":{"id":"p"},"messages":null}`, "invalid_request", "messages"},
		"prompt bad client msg":    {`{"model":"chat-default","prompt":{"id":"p"},"messages":[{"role":"wizard","content":"hi"}]}`, "invalid_request", "messages.0.role"},
	}
	for name, tc := range invalid {
		t.Run(name, func(t *testing.T) {
			_, apiErr := ParseRequest([]byte(tc.body))
			if apiErr == nil {
				t.Fatalf("accepted invalid request: %s", tc.body)
			}
			if apiErr.Status != 400 || apiErr.Code != tc.code || apiErr.Param != tc.param {
				t.Errorf("got %d %s %q, want 400 %s %q (%s)", apiErr.Status, apiErr.Code, apiErr.Param, tc.code, tc.param, apiErr.Message)
			}
		})
	}
}
