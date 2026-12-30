package provider

import (
	"net/http"
	"strings"
	"testing"

	"github.com/ductai202/tollgate-ai/gateway/internal/api"
	"github.com/ductai202/tollgate-ai/gateway/internal/policy"
	"github.com/ductai202/tollgate-ai/gateway/internal/sse"
)

func TestOpenAICompatPathJoining(t *testing.T) {
	req := &api.ChatRequest{
		Model:    "test-model",
		Messages: []api.Message{{Role: "user", Content: &api.Content{Text: "hi"}}},
	}
	tests := []struct {
		name     string
		provider string
		baseURL  string
		wantPath string
	}{
		{"openai host only", "openai", "https://api.openai.com", "/v1/chat/completions"},
		{"fake host only", "fake", "http://127.0.0.1:9090", "/v1/chat/completions"},
		{"openrouter with path prefix", "openrouter", "https://openrouter.ai/api/v1", "/chat/completions"},
		{"openrouter host only", "openrouter", "https://openrouter.ai", "/v1/chat/completions"},
		{"openai_compatible with path prefix", "openai_compatible", "https://api.groq.com/openai/v1", "/chat/completions"},
		{"openai_compatible host only", "openai_compatible", "https://api.deepseek.com", "/v1/chat/completions"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			ad := ForDeployment(&policy.Deployment{Provider: tc.provider, BaseURL: tc.baseURL})
			call, apiErr := ad.Encode(req, "m", 100)
			if apiErr != nil {
				t.Fatalf("Encode error: %v", apiErr)
			}
			if call.Path != tc.wantPath {
				t.Errorf("Path = %q, want %q", call.Path, tc.wantPath)
			}
		})
	}
}

func TestOpenAICompatAuthorizeEmptyCredential(t *testing.T) {
	ad := ForDeployment(&policy.Deployment{Provider: "openai_compatible", BaseURL: "http://127.0.0.1:11434/v1"})
	h := http.Header{}
	ad.Authorize(h, "")
	if got := h.Get("Authorization"); got != "" {
		t.Errorf("expected no Authorization header for empty credential, got %q", got)
	}
	ad.Authorize(h, "sk-test")
	if got := h.Get("Authorization"); got != "Bearer sk-test" {
		t.Errorf("Authorization = %q, want Bearer sk-test", got)
	}
}

func TestOpenRouterFailure402AndRequestID(t *testing.T) {
	ad := ForDeployment(&policy.Deployment{Provider: "openrouter", BaseURL: "https://openrouter.ai/api/v1"})
	f := ad.Failure(http.StatusPaymentRequired, []byte(`{"error":{"message":"Insufficient credits","code":402}}`))
	if !f.OutOfFunds {
		t.Errorf("expected 402 to be classified as OutOfFunds=true, got %+v", f)
	}

	compat := ForDeployment(&policy.Deployment{Provider: "openai_compatible", BaseURL: "https://api.deepseek.com/v1"})
	f2 := compat.Failure(http.StatusPaymentRequired, []byte(`{"error":{"message":"Insufficient Balance"}}`))
	if !f2.OutOfFunds {
		t.Errorf("expected 402 on openai_compatible to be OutOfFunds=true, got %+v", f2)
	}

	h := http.Header{}
	h.Set("X-Openrouter-Id", "gen-abc123")
	if got := ad.RequestID(h); got != "gen-abc123" {
		t.Errorf("RequestID = %q, want gen-abc123", got)
	}
	h2 := http.Header{}
	h2.Set("Openrouter-Request-Id", "or-xyz789")
	if got := ad.RequestID(h2); got != "or-xyz789" {
		t.Errorf("RequestID = %q, want or-xyz789", got)
	}
}

func TestOpenRouterProcessingSSECommentIgnored(t *testing.T) {
	stream := ": OPENROUTER PROCESSING\n\n" +
		`data: {"id":"1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}]}` + "\n\n" +
		`data: {"id":"1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}` + "\n\n" +
		"data: [DONE]\n\n"

	reader := sse.NewReader(strings.NewReader(stream), 64<<10)
	ad := ForDeployment(&policy.Deployment{Provider: "openrouter", BaseURL: "https://openrouter.ai/api/v1"})
	tr := ad.NewStream()
	var gotText string
	var done bool
	for {
		ev, err := reader.Next()
		if err != nil {
			t.Fatalf("unexpected SSE error: %v", err)
		}
		chunks, isDone, err := tr.Translate(ev)
		if err != nil {
			t.Fatalf("unexpected Translate error: %v", err)
		}
		for _, ch := range chunks {
			for _, choice := range ch.Choices {
				if choice.Delta.Content != nil {
					gotText += *choice.Delta.Content
				}
			}
		}
		if isDone {
			done = true
			break
		}
	}
	if !done || gotText != "ok" {
		t.Errorf("done=%v gotText=%q, want true/ok", done, gotText)
	}
}
