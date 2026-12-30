package provider

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/ductai202/tollgate-ai/gateway/internal/api"
	"github.com/ductai202/tollgate-ai/gateway/internal/policy"
	"github.com/ductai202/tollgate-ai/gateway/internal/sse"
)

func TestGeminiEncodeAndAuthorize(t *testing.T) {
	ad := ForDeployment(&policy.Deployment{
		Provider: "gemini",
		BaseURL:  "https://generativelanguage.googleapis.com/v1beta",
	})
	temp := 0.5
	req := &api.ChatRequest{
		Model:       "gemini-2.5-flash",
		Stream:      false,
		Temperature: &temp,
		Messages: []api.Message{
			{Role: "system", Content: &api.Content{Text: "Be concise."}},
			{Role: "user", Content: &api.Content{Text: "Hi"}},
		},
		ResponseFormat: &api.ResponseFormat{Type: "json_object"},
	}
	call, apiErr := ad.Encode(req, "gemini-2.5-flash", 256)
	if apiErr != nil {
		t.Fatalf("Encode error: %v", apiErr)
	}
	if call.Path != "/models/gemini-2.5-flash:generateContent" {
		t.Errorf("Path = %q, want /models/gemini-2.5-flash:generateContent", call.Path)
	}
	var payload map[string]any
	if err := json.Unmarshal(call.Body, &payload); err != nil {
		t.Fatalf("invalid JSON body: %v", err)
	}
	if payload["systemInstruction"] == nil {
		t.Errorf("missing systemInstruction in %s", call.Body)
	}
	gc, ok := payload["generationConfig"].(map[string]any)
	if !ok {
		t.Fatalf("missing generationConfig in %s", call.Body)
	}
	if gc["maxOutputTokens"] != float64(256) || gc["temperature"] != float64(0.5) || gc["responseMimeType"] != "application/json" {
		t.Errorf("unexpected generationConfig: %#v", gc)
	}

	h := http.Header{}
	ad.Authorize(h, "goog-secret")
	if h.Get("x-goog-api-key") != "goog-secret" {
		t.Errorf("x-goog-api-key = %q, want goog-secret", h.Get("x-goog-api-key"))
	}

	// Host-only baseURL should add /v1beta prefix and stream adds ?alt=sse
	adHost := ForDeployment(&policy.Deployment{
		Provider: "gemini",
		BaseURL:  "https://generativelanguage.googleapis.com",
	})
	req.Stream = true
	callStream, apiErr := adHost.Encode(req, "gemini-2.5-flash", 256)
	if apiErr != nil {
		t.Fatalf("stream Encode error: %v", apiErr)
	}
	if callStream.Path != "/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse" {
		t.Errorf("stream Path = %q, want /v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse", callStream.Path)
	}
}

func TestGeminiDecodeTextToolsAndCachedTokens(t *testing.T) {
	ad := ForDeployment(&policy.Deployment{
		Provider: "gemini",
		BaseURL:  "https://generativelanguage.googleapis.com/v1beta",
	})
	rawText := []byte(`{
		"candidates": [{
			"content": {"role": "model", "parts": [{"text": "Hello from Gemini"}]},
			"finishReason": "STOP"
		}],
		"usageMetadata": {
			"promptTokenCount": 100,
			"candidatesTokenCount": 20,
			"totalTokenCount": 120,
			"cachedContentTokenCount": 40
		}
	}`)
	comp, err := ad.Decode(rawText)
	if err != nil {
		t.Fatalf("Decode text error: %v", err)
	}
	if len(comp.Choices) != 1 || comp.Choices[0].Message.Content == nil || *comp.Choices[0].Message.Content != "Hello from Gemini" {
		t.Fatalf("unexpected completion: %+v", comp)
	}
	if *comp.Choices[0].FinishReason != "stop" {
		t.Errorf("FinishReason = %q, want stop", *comp.Choices[0].FinishReason)
	}
	if comp.Usage == nil || *comp.Usage.PromptTokens != 100 || *comp.Usage.CompletionTokens != 20 {
		t.Fatalf("unexpected usage: %+v", comp.Usage)
	}
	if !strings.Contains(string(comp.Usage.PromptTokensDetails), `"cached_tokens":40`) {
		t.Errorf("expected cached_tokens=40 in %s", comp.Usage.PromptTokensDetails)
	}

	rawTool := []byte(`{
		"candidates": [{
			"content": {"role": "model", "parts": [{"functionCall": {"name": "get_weather", "args": {"city": "Hanoi"}}}]},
			"finishReason": "STOP"
		}],
		"usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 5, "totalTokenCount": 15}
	}`)
	toolComp, err := ad.Decode(rawTool)
	if err != nil {
		t.Fatalf("Decode tool error: %v", err)
	}
	if *toolComp.Choices[0].FinishReason != "tool_calls" {
		t.Errorf("FinishReason = %q, want tool_calls", *toolComp.Choices[0].FinishReason)
	}
	if len(toolComp.Choices[0].Message.ToolCalls) != 1 || toolComp.Choices[0].Message.ToolCalls[0].Function.Name != "get_weather" {
		t.Fatalf("unexpected tool calls: %+v", toolComp.Choices[0].Message.ToolCalls)
	}
}

func TestGeminiStreamAndErrors(t *testing.T) {
	ad := ForDeployment(&policy.Deployment{
		Provider: "gemini",
		BaseURL:  "https://generativelanguage.googleapis.com/v1beta",
	})
	tr := ad.NewStream()
	chunks1, done1, err := tr.Translate(sse.Event{
		Data: []byte(`{"candidates":[{"content":{"role":"model","parts":[{"text":"Hi "}]}}]}`),
	})
	if err != nil || done1 || len(chunks1) == 0 {
		t.Fatalf("chunk1: chunks=%d done=%v err=%v", len(chunks1), done1, err)
	}
	chunks2, done2, err := tr.Translate(sse.Event{
		Data: []byte(`{"candidates":[{"content":{"role":"model","parts":[{"text":"there"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":2,"totalTokenCount":7,"cachedContentTokenCount":1}}`),
	})
	if err != nil || !done2 || len(chunks2) == 0 {
		t.Fatalf("chunk2: chunks=%d done=%v err=%v", len(chunks2), done2, err)
	}
	var got string
	var sawFinish bool
	var sawUsage bool
	for _, c := range append(chunks1, chunks2...) {
		if c.Usage != nil {
			sawUsage = true
		}
		for _, ch := range c.Choices {
			if ch.Delta.Content != nil {
				got += *ch.Delta.Content
			}
			if ch.FinishReason != nil && *ch.FinishReason == "stop" {
				sawFinish = true
			}
		}
	}
	if got != "Hi there" || !sawFinish || !sawUsage {
		t.Errorf("got=%q sawFinish=%v sawUsage=%v", got, sawFinish, sawUsage)
	}

	// Failure: 429 RESOURCE_EXHAUSTED is rate limit (OutOfFunds=false), message never leaked in Kind
	f := ad.Failure(http.StatusTooManyRequests, []byte(`{"error":{"code":429,"message":"secret-prompt-echo","status":"RESOURCE_EXHAUSTED"}}`))
	if f.OutOfFunds {
		t.Errorf("expected standard 429 RESOURCE_EXHAUSTED OutOfFunds=false, got %+v", f)
	}
	if f.Kind != "RESOURCE_EXHAUSTED" {
		t.Errorf("Kind = %q, want RESOURCE_EXHAUSTED", f.Kind)
	}
	if strings.Contains(f.Kind, "secret-prompt-echo") {
		t.Errorf("secret leaked in Failure.Kind: %q", f.Kind)
	}

	// Encode tool response round-trip
	req := &api.ChatRequest{
		Model: "gemini-2.5-flash",
		Messages: []api.Message{
			{Role: "user", Content: &api.Content{Text: "weather?"}},
			{Role: "assistant", ToolCalls: []api.ToolCall{{ID: "c1", Type: "function", Function: api.ToolCallFunction{Name: "get_weather", Arguments: `{"city":"Hanoi"}`}}}},
			{Role: "tool", ToolCallID: "c1", Content: &api.Content{Text: `{"temp":30}`}},
		},
		Tools: []api.Tool{{Type: "function", Function: api.ToolFunction{Name: "get_weather", Parameters: jsontext.Value(`{"type":"object"}`)}}},
	}
	if _, apiErr := ad.Encode(req, "gemini-2.5-flash", 100); apiErr != nil {
		t.Fatalf("tool round-trip Encode failed: %v", apiErr)
	}
}

func TestGeminiStreamDoneWithoutFinishReason(t *testing.T) {
	ad := ForDeployment(&policy.Deployment{
		Provider: "gemini",
		BaseURL:  "https://generativelanguage.googleapis.com/v1beta",
	})
	tr := ad.NewStream()
	if _, done, err := tr.Translate(sse.Event{
		Data: []byte(`{"candidates":[{"content":{"role":"model","parts":[{"text":"partial"}]}}]}`),
	}); err != nil || done {
		t.Fatalf("first event: done=%v err=%v", done, err)
	}
	_, done, err := tr.Translate(sse.Event{Data: []byte("[DONE]")})
	if done || !errors.Is(err, errUnfinished) {
		t.Fatalf("[DONE] without finishReason: done=%v err=%v, want done=false err=errUnfinished", done, err)
	}
}

func TestGeminiStreamMidStreamError(t *testing.T) {
	ad := ForDeployment(&policy.Deployment{
		Provider: "gemini",
		BaseURL:  "https://generativelanguage.googleapis.com/v1beta",
	})
	t.Run("valid status", func(t *testing.T) {
		tr := ad.NewStream()
		_, done, err := tr.Translate(sse.Event{
			Data: []byte(`{"error":{"code":500,"status":"INTERNAL","message":"secret-leak"}}`),
		})
		if done {
			t.Fatalf("expected done=false on error event")
		}
		var rep *ReportedError
		if !errors.As(err, &rep) {
			t.Fatalf("err = %v, want *ReportedError", err)
		}
		if rep.Kind != "INTERNAL" {
			t.Errorf("Kind = %q, want INTERNAL", rep.Kind)
		}
		if strings.Contains(err.Error(), "secret-leak") {
			t.Errorf("secret leaked in error: %v", err)
		}
	})
	t.Run("invalid status falls back to unreadable", func(t *testing.T) {
		tr := ad.NewStream()
		_, done, err := tr.Translate(sse.Event{
			Data: []byte(`{"error":{"status":"bad status with spaces!","message":"secret-leak"}}`),
		})
		if done {
			t.Fatalf("expected done=false on error event")
		}
		var rep *ReportedError
		if !errors.As(err, &rep) {
			t.Fatalf("err = %v, want *ReportedError", err)
		}
		if rep.Kind != unreadable {
			t.Errorf("Kind = %q, want %q", rep.Kind, unreadable)
		}
	})
}

func TestGeminiEncodeParallelAndMultipartToolResponses(t *testing.T) {
	ad := ForDeployment(&policy.Deployment{
		Provider: "gemini",
		BaseURL:  "https://generativelanguage.googleapis.com/v1beta",
	})
	req := &api.ChatRequest{
		Model: "gemini-2.5-flash",
		Messages: []api.Message{
			{Role: "user", Content: &api.Content{Text: "check both"}},
			{Role: "assistant", ToolCalls: []api.ToolCall{
				{ID: "c1", Type: "function", Function: api.ToolCallFunction{Name: "get_weather", Arguments: `{"city":"Hanoi"}`}},
				{ID: "c2", Type: "function", Function: api.ToolCallFunction{Name: "get_time", Arguments: `{"tz":"UTC"}`}},
			}},
			{Role: "tool", ToolCallID: "c1", Content: &api.Content{Parts: []api.Part{{Type: "text", Text: "sunny"}, {Type: "text", Text: " 30C"}}}},
			{Role: "tool", ToolCallID: "c2", Content: &api.Content{Text: `{"hour":12}`}},
		},
	}
	call, apiErr := ad.Encode(req, "gemini-2.5-flash", 100)
	if apiErr != nil {
		t.Fatalf("Encode error: %v", apiErr)
	}
	var payload geminiRequest
	if err := json.Unmarshal(call.Body, &payload); err != nil {
		t.Fatalf("unmarshal payload: %v", err)
	}
	if len(payload.Contents) != 3 {
		t.Fatalf("len(contents) = %d, want 3 (parallel tool responses merged in one user turn)", len(payload.Contents))
	}
	toolTurn := payload.Contents[2]
	if toolTurn.Role != "user" {
		t.Errorf("toolTurn.Role = %q, want user", toolTurn.Role)
	}
	if len(toolTurn.Parts) != 2 {
		t.Fatalf("len(toolTurn.Parts) = %d, want 2", len(toolTurn.Parts))
	}
	if toolTurn.Parts[0].FunctionResponse == nil || toolTurn.Parts[0].FunctionResponse.Name != "get_weather" {
		t.Fatalf("part 0 = %+v", toolTurn.Parts[0])
	}
	if string(toolTurn.Parts[0].FunctionResponse.Response) != `{"result":"sunny 30C"}` {
		t.Errorf("part 0 response = %s, want {\"result\":\"sunny 30C\"}", toolTurn.Parts[0].FunctionResponse.Response)
	}
	if toolTurn.Parts[1].FunctionResponse == nil || toolTurn.Parts[1].FunctionResponse.Name != "get_time" {
		t.Fatalf("part 1 = %+v", toolTurn.Parts[1])
	}
	if string(toolTurn.Parts[1].FunctionResponse.Response) != `{"hour":12}` {
		t.Errorf("part 1 response = %s, want {\"hour\":12}", toolTurn.Parts[1].FunctionResponse.Response)
	}
}
