package server

import (
	"bufio"
	"bytes"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/ductai202/tollgate-ai/gateway/internal/admission"
)

// A recording is a real answer of a provider in the form of HTTP, without
// anything that belongs to an account. TestLive writes them.

// keptHeaders is all that a recording has of the headers.
var keptHeaders = []string{"Content-Type", "Retry-After", "X-Should-Retry", "Request-Id", "X-Request-Id"}

var private = []struct {
	pattern *regexp.Regexp
	instead string
}{
	{regexp.MustCompile(`\b(chatcmpl|msg|req|call|toolu|fp|org|proj|wrkspc|user|key|acct)([-_])[A-Za-z0-9][A-Za-z0-9_-]{5,}`), "${1}${2}1"},
	{regexp.MustCompile(`\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b`), "uuid"},
	{regexp.MustCompile(`"(signature|obfuscation|data)":\s*"[^"]*"`), `"${1}":"removed"`},
}

// suspicious finds what no recording may contain. It is stricter than needed: a
// recording that fails has to be looked at.
var suspicious = []*regexp.Regexp{
	regexp.MustCompile(`\bsk-[A-Za-z0-9]`),
	regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`),
	regexp.MustCompile(`[A-Za-z0-9+/=_-]{36,}`),
	regexp.MustCompile(`(?i)\b(org|proj|wrkspc|acct)[-_][A-Za-z0-9]{2,}`),
}

// publicPages are long words, but no secrets. A query could hold one, so it stays.
var publicPages = regexp.MustCompile(`https://(platform\.claude\.com|platform\.openai\.com|json-schema\.org)/[a-z0-9/-]*`)

// clean makes a recording. It fails if something private could be left.
func clean(status int, header http.Header, body []byte, key string) (string, error) {
	var out strings.Builder
	fmt.Fprintf(&out, "HTTP/1.1 %d %s\n", status, http.StatusText(status))
	for _, name := range keptHeaders {
		if value := header.Get(name); value != "" {
			fmt.Fprintf(&out, "%s: %s\n", name, value)
		}
	}
	out.WriteString("\n")
	out.Write(body)
	text := out.String()
	for _, p := range private {
		text = p.pattern.ReplaceAllString(text, p.instead)
	}
	return text, inspect(text, key)
}

func inspect(text, key string) error {
	if key != "" && strings.Contains(text, key) {
		return fmt.Errorf("it contains the key")
	}
	text = publicPages.ReplaceAllString(text, "")
	for _, pattern := range suspicious {
		if pattern.MatchString(text) {
			return fmt.Errorf("it contains something like %s, %d characters long", pattern, len(pattern.FindString(text))) // not the text itself, which could be a secret
		}
	}
	return nil
}

func TestARecordingHasNothingPrivate(t *testing.T) {
	header := http.Header{"X-Request-Id": {"req_0123456789abcdef"}, "Openai-Organization": {"someone"}, "Set-Cookie": {"a=b"}, "Content-Type": {"application/json"}}
	text, err := clean(429, header, []byte(`{"id":"chatcmpl-Abc123Def","system_fingerprint":"fp_0a1b2c3d4e","request_id":"req_011CabcDEF","error":"org-AbCdEf123 of project proj_AbCdEf123","signature":"EqQB/a+b=="}`), "")
	const want = "HTTP/1.1 429 Too Many Requests\nContent-Type: application/json\nX-Request-Id: req_1\n\n" +
		`{"id":"chatcmpl-1","system_fingerprint":"fp_1","request_id":"req_1","error":"org-1 of project proj_1","signature":"removed"}`
	if err != nil || text != want {
		t.Errorf("%v\n%s", err, text)
	}
	for name, planted := range map[string]string{
		"OpenAI key":    "Incorrect API key provided: sk-pro**abcd",
		"Anthropic key": "x-api-key sk-ant-api03-abc",
		"mail":          "Ask owner@example.com",
		"long token":    strings.Repeat("Ab1", 13),
		"organization":  "org_Ab",
		"the key":       "my-short-key",
	} {
		if _, err := clean(400, nil, []byte(`{"error":"`+planted+`"}`), "my-short-key"); err == nil {
			t.Errorf("%s was not found", name)
		}
	}
}

// recordings reads what is in testdata/recorded, by provider and case.
func recordings(t *testing.T) map[string]string {
	t.Helper()
	files, err := filepath.Glob("testdata/recorded/*/*.txt")
	if err != nil || len(files) == 0 {
		t.Fatalf("no recordings: %v", err)
	}
	found := map[string]string{}
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		name := strings.TrimSuffix(filepath.ToSlash(strings.TrimPrefix(filepath.ToSlash(file), "testdata/recorded/")), ".txt")
		found[name] = strings.ReplaceAll(string(raw), "\r\n", "\n")
	}
	return found
}

func TestNoRecordingHasASecret(t *testing.T) {
	for name, text := range recordings(t) {
		if err := inspect(text, ""); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// replay answers every request with one recording.
func replay(t *testing.T, recording string) http.Handler {
	t.Helper()
	resp, err := http.ReadResponse(bufio.NewReader(strings.NewReader(recording)), nil)
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		for name, values := range resp.Header {
			w.Header()[name] = slices.Clone(values)
		}
		w.WriteHeader(resp.StatusCode)
		_, _ = io.Copy(w, bytes.NewReader(body))
	})
}

// The gateway reads what the providers really sent on 2026-12-27.
func TestRecordedAnswers(t *testing.T) {
	const prices = `"input_micro_usd_per_mtok": 100000, "cached_input_micro_usd_per_mtok": 10000, "cache_write_micro_usd_per_mtok": 125000, "output_micro_usd_per_mtok": 500000`
	type want struct {
		content, tool, finish string // of an answer
		kind                  string // of an error, for OpenAI and for Anthropic
		cached, written       bool
	}
	cases := map[string]want{
		"text":        {content: "Hello!", finish: "stop"},
		"text-stream": {content: "4, 5", finish: "stop"},
		"tool":        {tool: "Hanoi", finish: "tool_calls"},
		"tool-stream": {tool: "Hanoi", finish: "tool_calls"},
		"tool-result": {content: "31", finish: "stop"},
		"cut":         {finish: "length"},
		"cache-write": {content: "77", finish: "stop", written: true},
		"cache-read":  {content: "77", finish: "stop", cached: true},
		"cancelled":   {},
		"bad-request": {kind: "invalid_request_error/invalid_function_parameters invalid_request_error"},
		"too-long":    {kind: "invalid_request_error/context_length_exceeded invalid_request_error"},
		"bad-key":     {kind: "invalid_request_error/invalid_api_key authentication_error"},
		"no-model":    {kind: "invalid_request_error/model_not_found not_found_error"},
	}
	all := recordings(t)
	for step := range cases {
		if all["openai/"+step] == "" || all["anthropic/"+step] == "" {
			t.Errorf("no recording of %s for each provider", step)
		}
	}
	if all["anthropic/spending-limit"] == "" {
		t.Error("no recording of a used-up limit")
	}
	for name, recording := range all {
		provider, step, _ := strings.Cut(name, "/")
		want, known := cases[step]
		if !known {
			continue
		}
		t.Run(name, func(t *testing.T) {
			gate := &scriptedGate{}
			h := start(t, options{gate: gate, provider: replay(t, recording), speaks: provider, config: oneAttempt, snapshot: func(s string) string {
				return strings.Replace(s, `"input_micro_usd_per_mtok": 0, "output_micro_usd_per_mtok": 0`, prices, 1)
			}})
			stream := strings.Contains(recording, "text/event-stream")
			resp := h.post(chatBody(stream, "hi", weatherTool))
			switch {
			case want.kind != "":
				if e := readError(t, resp.Body); resp.StatusCode != http.StatusBadGateway || e.Code != "provider_error" {
					t.Errorf("status %d, %+v", resp.StatusCode, e)
				}
				eventually(t, "the log", func() bool { return strings.Contains(h.logs.String(), `"provider_request_id":"req_1"`) })
				found := false
				for _, kind := range strings.Fields(want.kind) {
					found = found || strings.Contains(h.logs.String(), `"provider_error":"`+kind+`"`)
				}
				if !found || !strings.Contains(h.logs.String(), `"charged":"nothing"`) {
					t.Errorf("log = %s", h.logs)
				}
				return
			case want.finish == "":
				if got := readStream(t, resp); got.complete() || got.content == "" || got.err == nil {
					t.Errorf("a cut stream = %+v", got)
				}
				return
			case stream:
				got := readStream(t, resp)
				if !got.complete() || got.finish != want.finish || !strings.Contains(got.content, want.content) || !strings.Contains(got.toolArguments, want.tool) {
					t.Errorf("stream = %+v", got)
				}
			default:
				got := readCompletion(t, resp).Choices[0]
				if got.FinishReason != want.finish || want.content != "" && (got.Message.Content == nil || !strings.Contains(*got.Message.Content, want.content)) ||
					want.tool != "" && !strings.Contains(got.Message.ToolCalls[0].Function.Arguments, want.tool) {
					t.Errorf("answer = %+v", got)
				}
			}
			eventually(t, "settlement", func() bool { return len(gate.settled()) == 1 })
			result := gate.settled()[0].result
			if result == nil || result.Basis != admission.ProviderReported || result.Cost == 0 ||
				(result.CachedInputTokens > 0) != want.cached || (result.CacheWriteTokens > 0) != want.written {
				t.Errorf("charged %+v", result)
			}
		})
	}
}

// Covers INV-06 with real streams.
func TestARecordedStreamThatIsCutIsNeverComplete(t *testing.T) {
	for name, recording := range recordings(t) {
		provider, step, _ := strings.Cut(name, "/")
		if step != "text-stream" && step != "tool-stream" {
			continue
		}
		t.Run(name, func(t *testing.T) {
			parts := strings.SplitAfter(recording, "\n\n")
			var mu sync.Mutex
			var cut http.Handler
			h := start(t, options{speaks: provider, config: oneAttempt, provider: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				defer mu.Unlock()
				cut.ServeHTTP(w, r)
			})})
			h.forgiving = true
			for n := 1; n < len(parts)-1; n++ { // the first part is the header, and what follows the last is empty
				mu.Lock()
				cut = replay(t, strings.Join(parts[:n], ""))
				mu.Unlock()
				resp := h.post(chatBody(true, "hi", weatherTool))
				if resp.StatusCode != http.StatusOK {
					continue
				}
				if got := readStream(t, resp); got.done || got.err == nil {
					t.Errorf("cut after %d events: %+v", n-1, got)
				}
			}
		})
	}
}

// A used-up limit must not look like a mistake of the client: another deployment
// can work, and this one cannot until somebody acts.
func TestARecordedSpendingLimitLeadsToTheFallback(t *testing.T) {
	for name, recording := range recordings(t) {
		provider, step, _ := strings.Cut(name, "/")
		if step != "spending-limit" {
			continue
		}
		t.Run(name, func(t *testing.T) {
			h := start(t, options{provider: replay(t, recording), speaks: provider})
			resp := h.post(chatBody(false, "hi", ""))
			if e := readError(t, resp.Body); resp.StatusCode != http.StatusServiceUnavailable || e.Code != "no_healthy_deployment" || resp.Header.Get("X-Should-Retry") != "false" {
				t.Errorf("status %d, %+v", resp.StatusCode, e)
			}
			eventually(t, "the circuit to open", func() bool { return strings.Contains(h.logs.String(), `"account_refused":true`) })
		})
	}
}
