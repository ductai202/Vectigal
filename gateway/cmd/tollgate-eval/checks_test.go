package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func strPtr(s string) *string { return &s }
func int64Ptr(v int64) *int64 { return &v }

func TestEvaluateChecksAllKinds(t *testing.T) {
	schema, err := compileJSONSchema(json.RawMessage(`{
		"type": "object",
		"required": ["city", "temp"],
		"properties": {
			"city": { "type": "string" },
			"temp": { "type": "number" }
		},
		"additionalProperties": false
	}`))
	if err != nil {
		t.Fatalf("compile schema: %v", err)
	}

	t.Run("all pass", func(t *testing.T) {
		checks := Checks{
			Exact:        strPtr(`{"city":"Hanoi","temp":28}`),
			Contains:     []string{"Hanoi", "28"},
			NotContains:  []string{"error", "sorry"},
			JSONSchema:   json.RawMessage(`{"type":"object"}`),
			ToolCall:     &ToolCallCheck{Name: "get_weather", Arguments: json.RawMessage(`{"city":"Hanoi","units":"c","count":1}`)},
			MaxLatencyMs: int64Ptr(500),
			FinishReason: strPtr("stop"),
		}
		resp := ResponseData{
			Content: `{"city":"Hanoi","temp":28}`,
			ToolCalls: []ResponseToolCall{
				{
					Type: "function",
					Function: ResponseToolCallFunction{
						Name:      "get_weather",
						Arguments: `{ "count": 1.0, "units": "c", "city": "Hanoi" }`,
					},
				},
			},
			FinishReason: "stop",
			LatencyMs:    500,
		}

		results := EvaluateChecks(resp, checks, schema)
		if len(results) != 7 {
			t.Fatalf("len(results) = %d, want 7", len(results))
		}
		for _, r := range results {
			if !r.Passed {
				t.Errorf("check %q failed unexpectedly: %v", r.Kind, r.Detail)
			}
			if r.Detail != nil {
				t.Errorf("check %q detail = %q, want nil on pass", r.Kind, *r.Detail)
			}
		}
	})

	t.Run("all fail with safe details and no canary leakage", func(t *testing.T) {
		canaryAnswer := "SECRET_CUSTOMER_ANSWER_999"
		canaryExpected := "SECRET_EXPECTED_TEXT_888"
		canaryForbidden := "SECRET_FORBIDDEN_777"

		checks := Checks{
			Exact:        strPtr(canaryExpected),
			Contains:     []string{canaryExpected},
			NotContains:  []string{canaryForbidden},
			JSONSchema:   json.RawMessage(`{"type":"object"}`),
			ToolCall:     &ToolCallCheck{Name: "get_weather", Arguments: json.RawMessage(`{"city":"Hanoi"}`)},
			MaxLatencyMs: int64Ptr(500),
			FinishReason: strPtr("stop"),
		}
		resp := ResponseData{
			Content: canaryAnswer + " " + canaryForbidden,
			ToolCalls: []ResponseToolCall{
				{
					Type: "function",
					Function: ResponseToolCallFunction{
						Name:      "get_weather",
						Arguments: `{"city":"Saigon"}`,
					},
				},
			},
			FinishReason: "length",
			LatencyMs:    520,
		}

		results := EvaluateChecks(resp, checks, schema)
		if len(results) != 7 {
			t.Fatalf("len(results) = %d, want 7", len(results))
		}
		for _, r := range results {
			if r.Passed {
				t.Errorf("check %q passed unexpectedly", r.Kind)
			}
			if r.Detail == nil || *r.Detail == "" {
				t.Errorf("check %q missing failure detail", r.Kind)
				continue
			}
			for _, canary := range []string{canaryAnswer, canaryExpected, canaryForbidden, "Saigon", "Hanoi"} {
				if strings.Contains(*r.Detail, canary) {
					t.Errorf("check %q leaked %q in detail %q", r.Kind, canary, *r.Detail)
				}
			}
		}

		byKind := make(map[string]string, len(results))
		for _, r := range results {
			byKind[r.Kind] = *r.Detail
		}
		if byKind["exact"] != "mismatch" {
			t.Errorf("exact detail = %q", byKind["exact"])
		}
		if byKind["json_schema"] != "invalid json" {
			t.Errorf("json_schema detail = %q, want invalid json", byKind["json_schema"])
		}
		if byKind["tool_call"] != "tool arguments mismatch" {
			t.Errorf("tool_call detail = %q", byKind["tool_call"])
		}
		if byKind["max_latency_ms"] != "latency 520ms > 500ms" {
			t.Errorf("max_latency_ms detail = %q", byKind["max_latency_ms"])
		}
		if byKind["finish_reason"] != "finish_reason length != stop" {
			t.Errorf("finish_reason detail = %q", byKind["finish_reason"])
		}
	})

	t.Run("json_schema fails on valid json violating schema without leaking values", func(t *testing.T) {
		checks := Checks{JSONSchema: json.RawMessage(`{"type":"object"}`)}
		resp := ResponseData{Content: `{"city":"SECRET_CITY_VALUE","temp":"not-a-number"}`}
		results := EvaluateChecks(resp, checks, schema)
		if len(results) != 1 || results[0].Passed {
			t.Fatalf("expected single failed check, got %+v", results)
		}
		if results[0].Detail == nil || *results[0].Detail != "schema validation failed" {
			t.Errorf("detail = %v, want schema validation failed", results[0].Detail)
		}
	})

	t.Run("json_schema fails on trailing garbage", func(t *testing.T) {
		checks := Checks{JSONSchema: json.RawMessage(`{"type":"object"}`)}
		resp := ResponseData{Content: `{"city":"Hanoi","temp":20} trailing`}
		results := EvaluateChecks(resp, checks, schema)
		if len(results) != 1 || results[0].Passed {
			t.Fatalf("expected failure on trailing garbage, got %+v", results)
		}
		if results[0].Detail == nil || *results[0].Detail != "invalid json" {
			t.Errorf("detail = %v, want invalid json", results[0].Detail)
		}
	})

	t.Run("tool_call name not found and name-only match", func(t *testing.T) {
		checksMissing := Checks{ToolCall: &ToolCallCheck{Name: "lookup"}}
		res := EvaluateChecks(ResponseData{}, checksMissing, nil)
		if len(res) != 1 || res[0].Passed || res[0].Detail == nil || *res[0].Detail != "tool call not found" {
			t.Errorf("unexpected result: %+v", res)
		}

		checksNameOnly := Checks{ToolCall: &ToolCallCheck{Name: "lookup"}}
		res = EvaluateChecks(ResponseData{
			ToolCalls: []ResponseToolCall{
				{Function: ResponseToolCallFunction{Name: "other", Arguments: "{}"}},
				{Function: ResponseToolCallFunction{Name: "lookup", Arguments: `{"x":1}`}},
			},
		}, checksNameOnly, nil)
		if len(res) != 1 || !res[0].Passed {
			t.Errorf("expected pass for name-only match, got %+v", res)
		}
	})

	t.Run("no checks returns empty non-nil slice", func(t *testing.T) {
		res := EvaluateChecks(ResponseData{Content: "ok"}, Checks{}, nil)
		if res == nil || len(res) != 0 {
			t.Errorf("expected empty non-nil slice, got %#v", res)
		}
	})
}
