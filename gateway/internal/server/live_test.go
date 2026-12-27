package server

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ductai202/tollgate-ai/gateway/internal/admission"
)

// These tests call a real provider. They cost money, or free quota, so they are
// skipped unless all of these are set. They never run in CI.
//
//	TOLLGATE_LIVE_PROVIDER  openai or anthropic, the API format to speak
//	TOLLGATE_LIVE_URL       for example https://api.openai.com
//	TOLLGATE_LIVE_MODEL     the provider's model ID
//	TOLLGATE_LIVE_KEY_FILE  a file that holds only the API key
//
// Optional:
//
//	TOLLGATE_LIVE_PRICE        input, cached, written, and output in micro-USD for a million tokens, for example 100000,10000,125000,500000
//	TOLLGATE_LIVE_EXTRA        fields for every request, for example "reasoning_effort":"none", with the comma
//	TOLLGATE_LIVE_SMALL_MODEL  a model with a small context window, for a request that is too long
//	TOLLGATE_LIVE_RECORD       a folder for the answers. Look at them before a commit
//	TOLLGATE_LIVE_SPEND        lets TestLiveUntilRefused go on until this many micro-USD
//
// Traffic passes through a local proxy, because base_url in a snapshot cannot
// have a path, and some compatible services need one.
type live struct {
	*harness
	gate  *scriptedGate
	key   string // of the provider
	proxy *liveProxy
}

type liveProxy struct {
	http.Handler
	t       *testing.T
	mu      sync.Mutex
	key     string
	name    string // of the recording that the next answer becomes
	rewrite func([]byte) []byte
}

func setting(name string) string { return os.Getenv("TOLLGATE_LIVE_" + name) }

func startLive(t *testing.T, model string) *live {
	t.Helper()
	provider, address, keyFile := setting("PROVIDER"), setting("URL"), setting("KEY_FILE")
	if provider == "" || address == "" || setting("MODEL") == "" || keyFile == "" {
		t.Skip("TOLLGATE_LIVE_* is not set")
	}
	target, err := url.Parse(address)
	if err != nil || target.Scheme != "https" {
		t.Fatal("TOLLGATE_LIVE_URL must be an https URL")
	}
	raw, err := os.ReadFile(keyFile)
	if err != nil {
		t.Fatal(err)
	}
	l := &live{gate: &scriptedGate{}, key: strings.TrimSpace(string(raw))}
	l.proxy = &liveProxy{t: t, key: l.key}
	forward := &httputil.ReverseProxy{FlushInterval: -1, ModifyResponse: l.proxy.keep, Rewrite: func(r *httputil.ProxyRequest) {
		r.SetURL(target)
		r.Out.Header.Del("Accept-Encoding") // so that an answer can be read as text
		if change := l.proxy.rewrite; change != nil {
			body, _ := io.ReadAll(r.Out.Body)
			body = change(body)
			r.Out.Body, r.Out.ContentLength = io.NopCloser(bytes.NewReader(body)), int64(len(body))
		}
	}}
	l.proxy.Handler = forward
	l.harness = start(t, options{
		gate: l.gate, provider: l.proxy, speaks: provider,
		config: func(c *Config) { c.MaxAttempts = 1 }, // each call costs money
		snapshot: func(s string) string {
			s = strings.Replace(s, `"fake-1"`, `"`+model+`"`, 1)
			if provider == "openai" {
				s = strings.Replace(s, `"capabilities": [`, `"capabilities": ["reasoning_effort", `, 1)
			}
			if p := strings.Split(setting("PRICE"), ","); len(p) == 4 {
				s = strings.Replace(s, `"input_micro_usd_per_mtok": 0, "output_micro_usd_per_mtok": 0`, fmt.Sprintf(
					`"input_micro_usd_per_mtok": %s, "cached_input_micro_usd_per_mtok": %s, "cache_write_micro_usd_per_mtok": %s, "output_micro_usd_per_mtok": %s`, p[0], p[1], p[2], p[3]), 1)
			}
			return s
		},
	})
	l.client.Timeout = 5 * time.Minute
	l.server.credentials = func(string) (string, error) { return l.key, nil }
	return l
}

// keep shows an answer to the tester and records it. The gateway withholds the
// text of an error, but the tester needs it.
func (p *liveProxy) keep(r *http.Response) error {
	p.mu.Lock()
	name := p.name
	p.mu.Unlock()
	p.t.Logf("%s: the provider answered %d", name, r.StatusCode)
	r.Body = &tee{ReadCloser: r.Body, done: func(body []byte) {
		text, err := clean(r.StatusCode, r.Header, body, p.key)
		if err != nil {
			p.t.Errorf("%s was not recorded: %v", name, err)
			return
		}
		if r.StatusCode != http.StatusOK {
			p.t.Logf("%s: %s", name, text)
		}
		if folder := setting("RECORD"); folder != "" && name != "" {
			if err := os.WriteFile(filepath.Join(folder, name+".txt"), []byte(text), 0o600); err != nil {
				p.t.Error(err)
			}
		}
	}}
	return nil
}

type tee struct {
	io.ReadCloser
	seen bytes.Buffer
	once sync.Once
	done func([]byte)
}

func (t *tee) Read(p []byte) (int, error) {
	n, err := t.ReadCloser.Read(p)
	t.seen.Write(p[:n])
	return n, err
}

func (t *tee) Close() error {
	t.once.Do(func() { t.done(t.seen.Bytes()) })
	return t.ReadCloser.Close()
}

// step runs one paid case, and returns what the ledger would get.
func (l *live) step(t *testing.T, name string, run func(t *testing.T)) *admission.Result {
	t.Helper()
	l.proxy.mu.Lock()
	l.proxy.name = name
	l.proxy.mu.Unlock()
	before := len(l.gate.settled())
	t.Run(name, run)
	eventually(t, "settlement of "+name, func() bool { return len(l.gate.settled()) > before })
	result := l.gate.settled()[before].result
	if result == nil {
		t.Logf("%s: costs nothing", name)
		return nil
	}
	t.Logf("%s: %s, input %d (cached %d, written %d), output %d, %d micro-USD of %d reserved", name, result.Basis,
		result.InputTokens, result.CachedInputTokens, result.CacheWriteTokens, result.OutputTokens, result.Cost, l.gate.admitted[before].Cost)
	return result
}

func (l *live) total() (sum int64) {
	for _, s := range l.gate.settled() {
		if s.result != nil {
			sum += s.result.Cost
		}
	}
	return sum
}

func liveLimit() string { return `"max_completion_tokens":2000,` + setting("EXTRA") }

func TestLive(t *testing.T) {
	l := startLive(t, setting("MODEL"))
	counted := func(name string, result *admission.Result) {
		if result == nil || result.Basis != admission.ProviderReported || result.InputTokens == 0 || result.OutputTokens == 0 {
			t.Errorf("%s: charged %+v", name, result)
		}
	}
	counted("text", l.step(t, "text", func(t *testing.T) {
		got := readCompletion(t, l.post(chatBody(false, "Reply with one short greeting.", liveLimit())))
		if content := got.Choices[0].Message.Content; content == nil || *content == "" || got.Usage == nil {
			t.Errorf("completion = %+v", got)
		}
	}))
	if t.Failed() {
		return // do not spend more
	}
	counted("text-stream", l.step(t, "text-stream", func(t *testing.T) {
		got := readStream(t, l.post(chatBody(true, "Count from 1 to 5.", liveLimit()+`"stream_options":{"include_usage":true},`)))
		if !got.complete() || got.content == "" || got.usageChunks != 1 {
			t.Errorf("stream = %+v, error = %+v", got, got.err)
		}
	}))
	const question = "What is the weather in Hanoi? Use the tool."
	arguments := "{}"
	counted("tool", l.step(t, "tool", func(t *testing.T) {
		got := readCompletion(t, l.post(chatBody(false, question, liveLimit()+weatherTool)))
		calls := got.Choices[0].Message.ToolCalls
		if got.Choices[0].FinishReason != "tool_calls" || len(calls) != 1 || calls[0].Function.Name != "get_weather" {
			t.Fatalf("completion = %+v", got)
		}
		arguments = calls[0].Function.Arguments
	}))
	counted("tool-stream", l.step(t, "tool-stream", func(t *testing.T) {
		got := readStream(t, l.post(chatBody(true, question, liveLimit()+weatherTool)))
		if !got.complete() || got.finish != "tool_calls" || got.toolName != "get_weather" {
			t.Fatalf("stream = %+v, error = %+v", got, got.err)
		}
	}))
	counted("tool-result", l.step(t, "tool-result", func(t *testing.T) {
		quoted, err := json.Marshal(arguments)
		if err != nil {
			t.Fatal(err)
		}
		answer := readCompletion(t, l.post(`{"model":"chat-default",`+liveLimit()+weatherTool+`"messages":[
			{"role":"user","content":"`+question+`"},
			{"role":"assistant","tool_calls":[{"id":"call_1","type":"function","function":{"name":"get_weather","arguments":`+string(quoted)+`}}]},
			{"role":"tool","tool_call_id":"call_1","content":"31 degrees, sunny"}]}`))
		if content := answer.Choices[0].Message.Content; content == nil || !strings.Contains(*content, "31") {
			t.Errorf("answer = %+v", answer)
		}
	}))
	counted("cut", l.step(t, "cut", func(t *testing.T) {
		got := readCompletion(t, l.post(chatBody(false, "Write 200 words about rice.", `"max_completion_tokens":20,`)))
		if got.Choices[0].FinishReason != "length" {
			t.Errorf("finish = %q", got.Choices[0].FinishReason)
		}
	}))
	if held := l.step(t, "cancelled", func(t *testing.T) {
		ctx, leave := context.WithCancel(t.Context())
		resp := l.do(l.request(ctx, chatBody(true, "Write 300 words about rice.", liveLimit())))
		_, _ = io.ReadFull(resp.Body, make([]byte, 1500))
		leave()
	}); held == nil || held.Kind != admission.UncertainHold {
		t.Errorf("a cancelled stream was charged %+v", held)
	}

	// The gateway never asks Anthropic to cache, so the proxy does it here, to see
	// real numbers. OpenAI caches by itself.
	if setting("PROVIDER") == "anthropic" {
		l.proxy.rewrite = func(body []byte) []byte {
			return append([]byte(`{"cache_control":{"type":"ephemeral"},`), bytes.TrimPrefix(body, []byte("{"))...)
		}
	}
	var facts strings.Builder
	fmt.Fprintf(&facts, "Notes of %s.\n", time.Now().Format(time.RFC3339Nano)) // so that no earlier run is in the cache
	for i := range 220 {
		fmt.Fprintf(&facts, "Box %d has %d bags of rice.\n", i, (i*37)%91)
	}
	ask := func(t *testing.T) {
		readCompletion(t, l.post(chatBody(false, facts.String()+"How many bags are in box 7? Answer with the number.", liveLimit())))
	}
	if first := l.step(t, "cache-write", ask); first == nil || first.CacheWriteTokens == 0 {
		t.Logf("NOTE: nothing was written to the cache")
	}
	time.Sleep(3 * time.Second)
	if second := l.step(t, "cache-read", ask); second == nil || second.CachedInputTokens == 0 {
		t.Logf("NOTE: nothing was read from the cache")
	}
	l.proxy.rewrite = nil
	t.Logf("together %d micro-USD by the gateway's count", l.total())
	l.silentAboutSecrets(t)
}

func (l *live) silentAboutSecrets(t *testing.T) {
	t.Helper()
	if strings.Contains(l.logs.String(), l.key) || strings.Contains(l.logs.String(), "rice") {
		t.Error("the provider key or a prompt is in the logs")
	}
	t.Logf("gateway log:\n%s", l.logs)
}

// TestLiveErrors provokes errors that cost nothing.
func TestLiveErrors(t *testing.T) {
	l := startLive(t, setting("MODEL"))
	refused := func(h *live, body string, status int, code string) func(t *testing.T) {
		return func(t *testing.T) {
			resp := h.post(body)
			if got := readError(t, resp.Body); resp.StatusCode != status || got.Code != code {
				t.Errorf("status %d, %+v", resp.StatusCode, got)
			}
		}
	}
	hello := chatBody(false, "Hi", liveLimit())
	free := func(name string, result *admission.Result) {
		if result != nil {
			t.Errorf("%s was charged: %+v", name, result)
		}
	}
	free("bad-request", l.step(t, "bad-request", refused(l, chatBody(false, "Hi", strings.Replace(weatherTool, `"string"`, `"no-such-type"`, 1)), 502, "provider_error")))
	l.forgiving = true
	original := l.server.credentials
	l.server.credentials = func(string) (string, error) { return "not-a-real-key", nil }
	free("bad-key", l.step(t, "bad-key", refused(l, hello, 502, "provider_error")))
	l.server.credentials = original

	missing := startLive(t, "no-such-model")
	free("no-model", missing.step(t, "no-model", refused(missing, hello, 502, "provider_error")))
	if small := setting("SMALL_MODEL"); small != "" {
		s := startLive(t, small)
		free("too-long", s.step(t, "too-long", refused(s, chatBody(false, strings.Repeat("rice ", 260_000), `"max_completion_tokens":20,`), 502, "provider_error")))
		s.silentAboutSecrets(t)
	}
	l.silentAboutSecrets(t)
	missing.silentAboutSecrets(t)
}

// TestLiveEstimate shows how far the estimate is from the provider's own count.
// It fails only if nothing could be measured: a low estimate is a result.
func TestLiveEstimate(t *testing.T) {
	l := startLive(t, setting("MODEL"))
	repeat := func(s string, n int) string { return strings.Repeat(s, n) }
	measured := 0
	for _, test := range []struct{ name, prompt string }{
		{"one word", "Hello"},
		{"English", repeat("The warehouse team checks every delivery before noon and writes the result in a shared list. ", 20)},
		{"Vietnamese", repeat("Nhóm kho kiểm tra mọi lô hàng trước buổi trưa và ghi kết quả vào danh sách chung. ", 20)},
		{"Chinese", repeat("仓库团队在中午之前检查每一批货物，并把结果写进共享列表。", 20)},
		{"code", repeat("func add(a, b int) int {\n\treturn a + b // no overflow check\n}\n", 20)},
		{"JSON", repeat(`{"id": 48213, "ok": true, "items": [1, 2, 3], "name": "box"}, `, 20)},
		{"digits", repeat("7391 5520 8846 1037 ", 60)},
		{"symbols", repeat("@#~ ^|% }{ $;: <>! ", 60)},
	} {
		content, err := json.Marshal("Answer only with OK. Text: " + test.prompt)
		if err != nil {
			t.Fatal(err)
		}
		before := len(l.gate.settled())
		resp := l.post(`{"model":"chat-default","max_completion_tokens":16,"messages":[{"role":"user","content":` + string(content) + `}]}`)
		_, _ = io.ReadAll(resp.Body)
		eventually(t, "settlement", func() bool { return len(l.gate.settled()) == before+1 })
		result := l.gate.settled()[before].result
		if result == nil || result.Basis != admission.ProviderReported || result.InputTokens == 0 {
			t.Logf("%-10s not measured, status %d", test.name, resp.StatusCode)
			continue
		}
		measured++
		estimate := l.gate.admitted[before].Attempt.InputTokens
		t.Logf("%-10s estimate %5d, real %5d, ratio %.2f", test.name, estimate, result.InputTokens, float64(estimate)/float64(result.InputTokens))
	}
	if measured == 0 {
		t.Error("nothing was measured")
	}
	t.Logf("together %d micro-USD by the gateway's count", l.total())
}

// TestLiveUntilRefused spends money until the provider refuses, to see how a used-up
// limit really looks. It needs TOLLGATE_LIVE_SPEND, and stops there at the latest.
func TestLiveUntilRefused(t *testing.T) {
	var most int64
	if _, err := fmt.Sscan(setting("SPEND"), &most); err != nil {
		t.Skip("TOLLGATE_LIVE_SPEND is not set")
	}
	l := startLive(t, setting("MODEL"))
	l.forgiving = true
	for i := 0; l.total() < most; i++ {
		// Each prompt is new, so nothing comes from the cache.
		body := chatBody(false, fmt.Sprintf("Ignore this list and answer only OK. %d %s", time.Now().UnixNano(), strings.Repeat("rice ", 20_000)), liveLimit())
		resp := l.post(body)
		_, _ = io.Copy(io.Discard, resp.Body)
		if resp.StatusCode == http.StatusOK {
			eventually(t, "settlement", func() bool { return len(l.gate.settled()) == i+1 })
			t.Logf("call %d, together %d micro-USD", i+1, l.total())
			continue
		}
		wait := resp.Header.Get("Retry-After")
		t.Logf("call %d: status %d, Retry-After %q, X-Should-Retry %q", i+1, resp.StatusCode, wait, resp.Header.Get("X-Should-Retry"))
		if seconds, err := time.ParseDuration(wait + "s"); err == nil && seconds <= 2*time.Minute {
			eventually(t, "settlement", func() bool { return len(l.gate.settled()) == i+1 })
			time.Sleep(seconds) // a rate limit
			continue
		}
		l.step(t, "spending-limit", func(t *testing.T) { // the same once more, for the recording
			resp := l.post(body)
			t.Logf("status %d, %+v, X-Should-Retry %q", resp.StatusCode, readError(t, resp.Body), resp.Header.Get("X-Should-Retry"))
		})
		l.silentAboutSecrets(t)
		return
	}
	t.Logf("not refused after %d micro-USD", l.total())
}
