package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math/big"
	"strings"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

// CheckResult is the outcome of one deterministic check.
// Detail MUST NEVER include raw prompt, variable, or answer text.
type CheckResult struct {
	Kind   string  `json:"kind"`
	Passed bool    `json:"passed"`
	Detail *string `json:"detail"`
}

// ResponseData holds the extracted assistant output and timing for check evaluation.
type ResponseData struct {
	Content      string
	ToolCalls    []ResponseToolCall
	FinishReason string
	LatencyMs    int64
}

// ResponseToolCall represents one assistant tool call returned by the gateway.
type ResponseToolCall struct {
	ID       string                   `json:"id"`
	Type     string                   `json:"type"`
	Function ResponseToolCallFunction `json:"function"`
}

// ResponseToolCallFunction names the invoked function and its JSON-encoded arguments.
type ResponseToolCallFunction struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

// EvaluateChecks runs all configured deterministic checks in a stable order.
func EvaluateChecks(resp ResponseData, checks Checks, schema *jsonschema.Schema) []CheckResult {
	results := make([]CheckResult, 0, 7)

	if checks.Exact != nil {
		if resp.Content == *checks.Exact {
			results = append(results, CheckResult{Kind: "exact", Passed: true})
		} else {
			results = append(results, failCheck("exact", "mismatch"))
		}
	}

	if len(checks.Contains) > 0 {
		allFound := true
		for _, sub := range checks.Contains {
			if !strings.Contains(resp.Content, sub) {
				allFound = false
				break
			}
		}
		if allFound {
			results = append(results, CheckResult{Kind: "contains", Passed: true})
		} else {
			results = append(results, failCheck("contains", "missing substring"))
		}
	}

	if len(checks.NotContains) > 0 {
		forbiddenFound := false
		for _, sub := range checks.NotContains {
			if strings.Contains(resp.Content, sub) {
				forbiddenFound = true
				break
			}
		}
		if !forbiddenFound {
			results = append(results, CheckResult{Kind: "not_contains", Passed: true})
		} else {
			results = append(results, failCheck("not_contains", "forbidden substring present"))
		}
	}

	if schema != nil {
		results = append(results, evaluateJSONSchema(resp.Content, schema))
	}

	if checks.ToolCall != nil {
		results = append(results, evaluateToolCall(resp.ToolCalls, checks.ToolCall))
	}

	if checks.MaxLatencyMs != nil {
		if resp.LatencyMs <= *checks.MaxLatencyMs {
			results = append(results, CheckResult{Kind: "max_latency_ms", Passed: true})
		} else {
			results = append(results, failCheck("max_latency_ms", fmt.Sprintf("latency %dms > %dms", resp.LatencyMs, *checks.MaxLatencyMs)))
		}
	}

	if checks.FinishReason != nil {
		if resp.FinishReason == *checks.FinishReason {
			results = append(results, CheckResult{Kind: "finish_reason", Passed: true})
		} else {
			detail := fmt.Sprintf("finish_reason %s != %s", safeReasonToken(resp.FinishReason), safeReasonToken(*checks.FinishReason))
			results = append(results, failCheck("finish_reason", detail))
		}
	}

	return results
}

func failCheck(kind, detail string) CheckResult {
	return CheckResult{
		Kind:   kind,
		Passed: false,
		Detail: &detail,
	}
}

func evaluateJSONSchema(content string, schema *jsonschema.Schema) CheckResult {
	if !json.Valid([]byte(content)) {
		return failCheck("json_schema", "invalid json")
	}
	doc, err := jsonschema.UnmarshalJSON(strings.NewReader(content))
	if err != nil {
		return failCheck("json_schema", "invalid json")
	}
	if err := schema.Validate(doc); err != nil {
		return failCheck("json_schema", "schema validation failed")
	}
	return CheckResult{Kind: "json_schema", Passed: true}
}

func evaluateToolCall(calls []ResponseToolCall, want *ToolCallCheck) CheckResult {
	var matching []ResponseToolCall
	for _, tc := range calls {
		if tc.Function.Name == want.Name {
			matching = append(matching, tc)
		}
	}
	if len(matching) == 0 {
		return failCheck("tool_call", "tool call not found")
	}
	if !hasJSONValue(want.Arguments) {
		return CheckResult{Kind: "tool_call", Passed: true}
	}
	wantVal, err := parseJSONNumberValue(want.Arguments)
	if err != nil {
		return failCheck("tool_call", "tool arguments mismatch")
	}
	for _, tc := range matching {
		gotVal, err := parseJSONNumberValue([]byte(tc.Function.Arguments))
		if err != nil {
			continue
		}
		if jsonValueEqual(gotVal, wantVal) {
			return CheckResult{Kind: "tool_call", Passed: true}
		}
	}
	return failCheck("tool_call", "tool arguments mismatch")
}

func parseJSONNumberValue(raw []byte) (any, error) {
	if !json.Valid(raw) {
		return nil, fmt.Errorf("invalid json")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	if err := ensureEOF(dec); err != nil {
		return nil, err
	}
	return v, nil
}

func jsonValueEqual(a, b any) bool {
	switch av := a.(type) {
	case nil:
		return b == nil
	case bool:
		bv, ok := b.(bool)
		return ok && av == bv
	case string:
		bv, ok := b.(string)
		return ok && av == bv
	case json.Number:
		bv, ok := b.(json.Number)
		if !ok {
			return false
		}
		ar, okA := new(big.Rat).SetString(string(av))
		br, okB := new(big.Rat).SetString(string(bv))
		if !okA || !okB {
			return string(av) == string(bv)
		}
		return ar.Cmp(br) == 0
	case []any:
		bv, ok := b.([]any)
		if !ok || len(av) != len(bv) {
			return false
		}
		for i := range av {
			if !jsonValueEqual(av[i], bv[i]) {
				return false
			}
		}
		return true
	case map[string]any:
		bv, ok := b.(map[string]any)
		if !ok || len(av) != len(bv) {
			return false
		}
		for k, v := range av {
			other, exists := bv[k]
			if !exists || !jsonValueEqual(v, other) {
				return false
			}
		}
		return true
	default:
		return false
	}
}

func safeReasonToken(s string) string {
	const maxLen = 32
	if s == "" {
		return "<empty>"
	}
	var b strings.Builder
	for _, r := range s {
		if b.Len() >= maxLen {
			break
		}
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "<unknown>"
	}
	return b.String()
}
