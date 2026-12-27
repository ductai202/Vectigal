package provider

import (
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/ductai202/tollgate-ai/gateway/internal/api"
	"github.com/ductai202/tollgate-ai/gateway/internal/sse"
)

// Covers INV-08: only an error in the format of a provider that does not charge for errors is free.
func TestWhichErrorsAreFree(t *testing.T) {
	const anthropicError = `{"type":"error","error":{"type":"api_error","message":"canary"},"request_id":"req_1"}`
	for name, test := range map[string]struct {
		adapter Adapter
		status  int
		body    string
		free    bool
		kind    string
	}{
		"Anthropic, internal":           {anthropic{}, 500, anthropicError, true, "api_error"},
		"Anthropic, timed out":          {anthropic{}, 504, `{"type":"error","error":{"type":"timeout_error"}}`, true, "timeout_error"},
		"a proxy before Anthropic":      {anthropic{}, 502, "<html>bad gateway</html>", false, ""},
		"other JSON before Anthropic":   {anthropic{}, 502, `{"error":{"type":"api_error"}}`, false, "api_error"},
		"no type inside":                {anthropic{}, 500, `{"type":"error","error":{}}`, false, ""},
		"cut in the middle":             {anthropic{}, 500, anthropicError[:40], false, ""},
		"nothing":                       {anthropic{}, 500, "", false, ""},
		"OpenAI says nothing about it":  {openAI{}, 500, `{"error":{"type":"server_error","code":null}}`, false, "server_error"},
		"OpenAI, in Anthropic's format": {openAI{}, 500, anthropicError, false, "api_error"},
		"OpenAI, with a code":           {openAI{}, 429, `{"error":{"type":"tokens","code":"rate_limit_exceeded"}}`, false, "tokens/rate_limit_exceeded"},
		"OpenAI, with a number":         {openAI{}, 400, `{"error":{"type":"invalid_request_error","code":400}}`, false, "invalid_request_error"},
		"Anthropic, with details":       {anthropic{}, 429, `{"type":"error","error":{"type":"rate_limit_error","details":{"error_code":"enforced_spend_limit_reached"}}}`, true, "rate_limit_error/enforced_spend_limit_reached"},
	} {
		got := test.adapter.Failure(test.status, []byte(test.body))
		if got.Free != test.free || got.Kind != test.kind {
			t.Errorf("%s: %+v", name, got)
		}
	}
}

// Covers INV-10: what the provider names is written to the log, so it cannot be any text.
func TestTheNameOfAnErrorIsOnlyAName(t *testing.T) {
	for _, bad := range []string{"my prompt was", "a\\nb", "naïve", strings.Repeat("x", 65), "sk-proj-abc", "a=b"} {
		body := `{"type":"error","error":{"type":"` + bad + `","code":"` + bad + `","details":{"error_code":"` + bad + `"}}}`
		for _, adapter := range []Adapter{openAI{}, anthropic{}} {
			got := adapter.Failure(500, []byte(body))
			if got.Kind != "unreadable" {
				t.Errorf("%q is logged as %q", bad, got.Kind)
			}
		}
	}
	for value, want := range map[string]string{"req_011CSHoEeqs5C35K2UUqR7Fy": "req_011CSHoEeqs5C35K2UUqR7Fy", "3f0e9c1a-4a5b": "3f0e9c1a-4a5b", "with space": "", "a\tb": "", strings.Repeat("a", 129): "", "": ""} {
		if got := (openAI{}).RequestID(http.Header{"X-Request-Id": {value}}); got != want {
			t.Errorf("OpenAI %q = %q", value, got)
		}
		if got := (anthropic{}).RequestID(http.Header{"Request-Id": {value}}); got != want {
			t.Errorf("Anthropic %q = %q", value, got)
		}
	}
}

func TestAnErrorInsideAStreamHasItsName(t *testing.T) {
	for data, adapter := range map[string]Adapter{
		`{"error":{"type":"server_error","code":"overloaded","message":"canary"}}`:          openAI{},
		`{"type":"error","error":{"type":"overloaded_error","message":"canary"}}`:           anthropic{},
		`{"type":"error","error":{"type":"canary with a prompt in it","message":"canary"}}`: anthropic{},
	} {
		_, _, err := adapter.NewStream().Translate(sse.Event{Data: []byte(data)})
		reported, ok := errors.AsType[*ReportedError](err)
		if !ok || strings.Contains(err.Error(), "canary") || reported.Kind == "" || strings.Contains(reported.Kind, "canary") {
			t.Errorf("%s: %v", data, err)
		}
	}
}

func TestAnthropicPassesTheCacheCountsOn(t *testing.T) {
	const usage = `"usage":{"input_tokens":10,"cache_read_input_tokens":70,"cache_creation_input_tokens":20,"output_tokens":5}`
	answer, err := anthropic{}.Decode([]byte(`{"content":[{"type":"text","text":"a"}],"stop_reason":"end_turn",` + usage + `}`))
	if err != nil {
		t.Fatal(err)
	}
	chunks, done, err := translate(`{"type":"message_start","message":{`+usage+`}}`, `{"type":"message_delta","delta":{"stop_reason":"end_turn"}}`, `{"type":"message_stop"}`)
	if err != nil || !done {
		t.Fatal(err)
	}
	for name, got := range map[string]*api.Usage{"answer": answer.Usage, "stream": chunks[len(chunks)-1].Usage} {
		if read, written, ok := got.Cache(); *got.PromptTokens != 100 || read != 70 || written != 20 || !ok {
			t.Errorf("%s: %d input, %d read, %d written, %v", name, *got.PromptTokens, read, written, ok)
		}
	}
	without, err := anthropic{}.Decode([]byte(`{"content":[],"stop_reason":"end_turn","usage":{"input_tokens":10,"output_tokens":5}}`))
	if err != nil || without.Usage.PromptTokensDetails != nil {
		t.Errorf("details without counts: %+v, %v", without, err)
	}
}

// Anthropic reports most used-up limits as a plain 400, so only the message tells
// them from a mistake of the client.
func TestAnthropicLimitsInABadRequest(t *testing.T) {
	for message, want := range map[string]bool{
		"You have reached your specified workspace API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.": true, // recorded
		"You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.":           true,
		"Your credit balance is too low to access the Anthropic API.":                                                    true,
		"prompt is too long: 260024 tokens > 200000 maximum":                                                             false,
		"tools.0.name: 'You have reached your specified API usage limits' is not valid":                                  false, // a client can write this
		"You have reached your specified number of tools.":                                                               false,
	} {
		body := `{"type":"error","error":{"type":"invalid_request_error","message":"` + message + `"}}`
		if got := (anthropic{}).Failure(400, []byte(body)); got.OutOfFunds != want {
			t.Errorf("%q: %+v", message, got)
		}
		if (anthropic{}).Failure(500, []byte(body)).OutOfFunds {
			t.Errorf("%q counts with status 500", message)
		}
	}
}
