package server

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ductai202/tollgate-ai/gateway/internal/admission"
)

const anthropicFailure = `{"type":"error","error":{"type":"api_error","message":"` + secretText + `"},"request_id":"req_other"}`

// Covers INV-08: only an error that the provider itself calls free costs nothing,
// and only such an error is repeated without a word from the alias.
func TestServerErrorsFollowTheProvider(t *testing.T) {
	for name, test := range map[string]struct {
		speaks, body string
		status       int
		stalls       bool
		free         bool
	}{
		"Anthropic's own":              {"anthropic", anthropicFailure, 500, false, true},
		"Anthropic's own timeout":      {"anthropic", `{"type":"error","error":{"type":"timeout_error"}}`, 504, false, true},
		"a proxy before Anthropic":     {"anthropic", "<html>502</html>", 502, false, false},
		"other JSON before Anthropic":  {"anthropic", `{"message":"no healthy upstream"}`, 502, false, false},
		"a body that never ends":       {"anthropic", anthropicFailure, 500, true, false},
		"OpenAI":                       {"openai", `{"error":{"type":"server_error"}}`, 500, false, false},
		"OpenAI in Anthropic's format": {"openai", anthropicFailure, 500, false, false},
	} {
		for _, stream := range []bool{false, true} {
			for _, uncertain := range []bool{false, true} {
				t.Run(fmt.Sprintf("%s, stream %v, uncertain %v", name, stream, uncertain), func(t *testing.T) {
					t.Parallel()
					var calls atomic.Int32
					replies := dialects(t)[test.speaks].replies
					gate := &scriptedGate{}
					h := start(t, options{
						gate: gate, speaks: test.speaks,
						snapshot: func(s string) string {
							s = models("priority", object{"id": "d_a", "price": price(1_000_000)}, object{"id": "d_b", "price": price(1_000_000)})(s)
							return strings.Replace(s, `"retry_uncertain":false`, fmt.Sprintf(`"retry_uncertain":%v`, uncertain), 1)
						},
						provider: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
							_, _ = io.Copy(io.Discard, r.Body)
							if calls.Add(1) > 1 {
								kind, reply := "application/json", replies["text.json"]
								if stream {
									kind, reply = "text/event-stream", replies["text.sse"]
								}
								w.Header().Set("Content-Type", kind)
								_, _ = io.WriteString(w, reply)
								return
							}
							w.WriteHeader(test.status)
							_, _ = io.WriteString(w, test.body)
							if test.stalls {
								_ = http.NewResponseController(w).Flush()
								<-r.Context().Done()
							}
						}),
					})
					resp := h.post(chatBody(stream, "hi", ""))
					wantCalls := 1
					if test.free || uncertain {
						wantCalls = 2
						if got := answer(t, resp, stream); got != answerText {
							t.Errorf("answer = %q", got)
						}
					} else if e := readError(t, resp.Body); e.Code != "provider_error" || resp.Header.Get("X-Should-Retry") != "false" {
						t.Errorf("status %d, X-Should-Retry %q, %+v", resp.StatusCode, resp.Header.Get("X-Should-Retry"), e)
					}
					if got := int(calls.Load()); got != wantCalls {
						t.Errorf("%d calls, want %d", got, wantCalls)
					}
					eventually(t, "settlements", func() bool { return len(gate.settled()) == wantCalls })
					first := gate.settled()[0].result
					if (first == nil) != test.free {
						t.Fatalf("charged %+v", first)
					}
					if first != nil && (first.Kind != admission.UncertainHold || first.Cost != gate.admitted[0].Cost) {
						t.Errorf("charged %+v of %d", first, gate.admitted[0].Cost)
					}
				})
			}
		}
	}
}

// What an operator can see about each attempt: the error, its ID at the provider,
// and what was charged and why. Covers INV-10: nothing of the message.
func TestEveryErrorCanBeTraced(t *testing.T) {
	for name, test := range map[string]struct {
		speaks string
		header http.Header
		status int
		body   string
		want   string // in the list of attempts
	}{
		"free": {"anthropic", http.Header{"Request-Id": {"req_abc"}}, 500, anthropicFailure,
			`"provider_status":500,"provider_error":"api_error","provider_request_id":"req_abc","charged":"nothing","reason":"free_error"`},
		"refused": {"openai", http.Header{"X-Request-Id": {"0a-1b"}}, 400, `{"error":{"type":"invalid_request_error","code":"context_length_exceeded","message":"` + secretText + `"}}`,
			`"provider_status":400,"provider_error":"invalid_request_error/context_length_exceeded","provider_request_id":"0a-1b","charged":"nothing","reason":"refused"`},
		"uncertain": {"openai", nil, 502, "<html>" + secretText + "</html>",
			`"provider_status":502,"charged":"estimated","reason":"outcome_unknown"`},
		"not a name": {"anthropic", http.Header{"Request-Id": {secretText + " with spaces"}}, 529, `{"type":"error","error":{"type":"` + secretText + ` you said"}}`,
			`"provider_status":529,"provider_error":"unreadable","charged":"nothing","reason":"refused"`},
		"in the stream": {"anthropic", http.Header{"Request-Id": {"req_s"}, "Content-Type": {"text/event-stream"}}, 200, dialects(t)["anthropic"].midStream,
			`"provider_status":200,"provider_error":"overloaded_error","provider_request_id":"req_s","charged":"estimated","reason":"outcome_unknown"`},
	} {
		t.Run(name, func(t *testing.T) {
			h := start(t, options{gate: &scriptedGate{}, speaks: test.speaks, config: oneAttempt, provider: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				for key, values := range test.header {
					w.Header()[key] = values
				}
				w.WriteHeader(test.status)
				_, _ = io.WriteString(w, test.body)
			})})
			_, _ = io.ReadAll(h.post(chatBody(true, "hi", "")).Body)
			eventually(t, "the log line", func() bool { return strings.Contains(h.logs.String(), `"msg":"request"`) })
			logs := h.logs.String()
			if !strings.Contains(logs, test.want) {
				t.Errorf("log: %s\nwant %s", logs, test.want)
			}
			var attributes string
			for _, span := range h.spans.GetSpans() {
				if span.Name == "provider.call" {
					for _, a := range span.Attributes {
						attributes += fmt.Sprintf("%q:%q,", strings.TrimPrefix(string(a.Key), "tollgate."), a.Value.String())
					}
				}
			}
			for part := range strings.SplitSeq(test.want, ",") {
				if key, value, _ := strings.Cut(part, ":"); !strings.Contains(attributes, key+`:"`+strings.Trim(value, `"`)+`"`) {
					t.Errorf("the span has no %s: %s", part, attributes)
				}
			}
			if strings.Contains(logs+attributes, secretText) {
				t.Error("text of the provider got out")
			}
		})
	}
}

func TestTheReasonOfEveryCharge(t *testing.T) {
	gate := &scriptedGate{}
	h, _ := perform(t, stage{gate: gate, uncertain: true, scripts: map[string][]string{"a": {`{"text":"ok","omit_usage":true}`, good}}})
	answer(t, h.post(chatBody(false, "hi", "")), false)
	answer(t, h.post(chatBody(true, "hi", "")), true)
	h.policies.Current().Deployments[0].BaseURL = "http://127.0.0.1:1"
	answer(t, h.post(chatBody(false, "hi", "")), false)
	for _, want := range []string{`"charged":"estimated","reason":"no_counts"`, `"charged":"provider_reported","reason":"counts"`, `"charged":"nothing","reason":"not_sent"`} {
		eventually(t, want, func() bool { return strings.Contains(h.logs.String(), want) })
	}
}

func cachePrices(s string) string {
	return strings.Replace(s, `"price": { "version": 1, "input_micro_usd_per_mtok": 0, "output_micro_usd_per_mtok": 0 }`,
		`"price": { "version": 4, "input_micro_usd_per_mtok": 4000000, "output_micro_usd_per_mtok": 16000000, "cached_input_micro_usd_per_mtok": 400000, "cache_write_micro_usd_per_mtok": 5000000 }`, 1)
}

// Covers INV-08 and INV-12 for input that the provider keeps in its cache.
func TestCachedInputIsChargedAtItsOwnPrice(t *testing.T) {
	const openAIAnswer = `{"id":"x","object":"chat.completion","created":1,"model":"m","choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":10,"total_tokens":110,"prompt_tokens_details":%s}}`
	const anthropicAnswer = `{"content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":{"input_tokens":30,"cache_read_input_tokens":50,"cache_creation_input_tokens":20,"output_tokens":10}}`
	const split = 4*30 + 20 + 100 + 160 // new, cached, written, output
	for name, test := range map[string]struct {
		speaks, body    string
		prices          func(string) string
		cost            int64
		cached, written int64
	}{
		"OpenAI":                     {"openai", fmt.Sprintf(openAIAnswer, `{"cached_tokens":50,"cache_write_tokens":20}`), cachePrices, split, 50, 20},
		"Anthropic":                  {"anthropic", anthropicAnswer, cachePrices, split, 50, 20},
		"no details":                 {"openai", fmt.Sprintf(openAIAnswer, `null`), cachePrices, 400 + 160, 0, 0},
		"more cached than sent":      {"openai", fmt.Sprintf(openAIAnswer, `{"cached_tokens":101}`), cachePrices, 500 + 160, 0, 0},
		"negative":                   {"openai", fmt.Sprintf(openAIAnswer, `{"cached_tokens":-1}`), cachePrices, 500 + 160, 0, 0},
		"text instead of numbers":    {"openai", fmt.Sprintf(openAIAnswer, `{"cached_tokens":"many"}`), cachePrices, 500 + 160, 0, 0},
		"a price from before 10a":    {"openai", fmt.Sprintf(openAIAnswer, `{"cached_tokens":50,"cache_write_tokens":20}`), priced, 300 + 150, 0, 0},
		"nonsense, and an old price": {"openai", fmt.Sprintf(openAIAnswer, `{"cached_tokens":-1}`), priced, 300 + 150, 0, 0},
	} {
		t.Run(name, func(t *testing.T) {
			gate := &scriptedGate{}
			h := start(t, options{gate: gate, speaks: test.speaks, snapshot: test.prices, provider: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, test.body)
			})})
			readCompletion(t, h.post(chatBody(false, "hi", "")))
			eventually(t, "settlement", func() bool { return len(gate.settled()) == 1 })
			got, reserved := gate.settled()[0].result, gate.admitted[0]
			if got.Cost != test.cost || got.InputTokens != 100 || got.CachedInputTokens != test.cached || got.CacheWriteTokens != test.written {
				t.Errorf("result = %+v, want cost %d", got, test.cost)
			}
			dearest := int64(5)
			if output := int64(16); strings.Contains(name, "price") {
				dearest = 3
				if reserved.Cost != 3*reserved.Attempt.InputTokens+15*reserved.Attempt.OutputTokens {
					t.Errorf("reserved %+v", reserved)
				}
			} else if reserved.Cost != dearest*reserved.Attempt.InputTokens+output*reserved.Attempt.OutputTokens {
				t.Errorf("reserved %+v", reserved)
			}
		})
	}
}

func answerTimeout(seconds int) func(string) string {
	return func(s string) string {
		return strings.Replace(s, `"context_tokens":`, fmt.Sprintf(`"answer_timeout_seconds":%d,"context_tokens":`, seconds), 1)
	}
}

// Covers INV-07 and INV-08: after the limit nobody knows what the provider did.
func TestASilentAnswerEndsAtItsLimit(t *testing.T) {
	for _, slow := range []string{`{"first_delay_ms":8000}`, "half"} {
		for _, uncertain := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s, uncertain %v", slow, uncertain), func(t *testing.T) {
				t.Parallel()
				gate := &scriptedGate{}
				h, p := perform(t, stage{gate: gate, uncertain: uncertain, scripts: map[string][]string{"a": {slow}}, snapshot: answerTimeout(1)})
				if slow == "half" { // the answer begins, but does not end
					p.scripts["d_a"], p.real = []string{good}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						if len(p.gaps) > 0 {
							h.provider.ServeHTTP(w, r)
							return
						}
						_, _ = io.WriteString(w, `{"id":"x",`)
						_ = http.NewResponseController(w).Flush()
						<-r.Context().Done()
					})
				}
				started := time.Now()
				resp := h.post(chatBody(false, "hi", ""))
				want := "a"
				if uncertain {
					want = "a b"
					if got := answer(t, resp, false); got != "from d_b" {
						t.Errorf("answer = %q", got)
					}
				} else if e := readError(t, resp.Body); e.Code != "provider_outcome_unknown" || resp.Header.Get("X-Should-Retry") != "false" {
					t.Errorf("%+v, X-Should-Retry %q", e, resp.Header.Get("X-Should-Retry"))
				}
				if took := time.Since(started); took < time.Second || took > 4*time.Second || p.calls() != want {
					t.Errorf("calls %s after %v", p.calls(), took)
				}
				eventually(t, "settlements", func() bool { return len(gate.settled()) == len(strings.Fields(want)) })
				if first := gate.settled()[0].result; first == nil || first.Kind != admission.UncertainHold || first.Cost != gate.admitted[0].Cost {
					t.Errorf("charged %+v", first)
				}
				eventually(t, "the reason", func() bool { return strings.Contains(h.logs.String(), "no complete answer in time") })
			})
		}
	}
}

func TestTheLimitIsOnlyForAnswersInOnePiece(t *testing.T) {
	h, _ := perform(t, stage{deployments: []string{"a"}, snapshot: answerTimeout(1), config: func(c *Config) { c.ProviderIdleTimeout = 5 * time.Second },
		scripts: map[string][]string{"a": {`{"first_delay_ms":1500,"text":"slow"}`}}})
	if got := answer(t, h.post(chatBody(true, "hi", "")), true); got != "slow" {
		t.Errorf("answer = %q", got)
	}
}

func TestSilentAnswersOpenTheCircuit(t *testing.T) {
	h, p := perform(t, stage{deployments: []string{"a"}, scripts: map[string][]string{"a": slices.Repeat([]string{`{"first_delay_ms":8000}`}, 20)}, config: oneAttempt, snapshot: answerTimeout(1)})
	done := make(chan struct{})
	for range 10 {
		go func() {
			defer func() { done <- struct{}{} }()
			if resp, err := h.client.Do(h.request(context.Background(), chatBody(false, "hi", ""))); err == nil {
				_ = resp.Body.Close()
			}
		}()
	}
	for range 10 {
		<-done
	}
	if e := readError(t, h.post(chatBody(false, "hi", "")).Body); e.Code != "no_healthy_deployment" || len(strings.Fields(p.calls())) != 10 {
		t.Errorf("%+v after %s", e, p.calls())
	}
}
