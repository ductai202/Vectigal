package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

const (
	maxRateLimitRetries = 5
	defaultRetryWait    = time.Second
	maxRetryAfterWait   = 60 * time.Second
	maxResponseBytes    = 10 << 20 // 10 MiB safety cap per gateway response
)

// Runner executes a LoadedDataset against a Tollgate gateway.
type Runner struct {
	Client     *http.Client
	GatewayURL string
	APIKey     string
	Repeat     int
	Timeout    time.Duration
	AnswerOut  io.Writer
	Now        func() time.Time
	Sleep      func(context.Context, time.Duration) error
}

type gatewayChatRequest struct {
	Model    string            `json:"model"`
	Messages []json.RawMessage `json:"messages"`
	Prompt   *gatewayPromptRef `json:"prompt,omitempty"`
	Tools    []json.RawMessage `json:"tools,omitempty"`
}

type gatewayPromptRef struct {
	ID          string            `json:"id"`
	Environment string            `json:"environment,omitempty"`
	Variables   map[string]string `json:"variables,omitempty"`
	RolloutKey  string            `json:"rollout_key,omitempty"`
}

type gatewayChatResponse struct {
	Choices []struct {
		Message struct {
			Content   *string            `json:"content"`
			ToolCalls []ResponseToolCall `json:"tool_calls"`
		} `json:"message"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
}

type gatewayErrorEnvelope struct {
	Error struct {
		Type string `json:"type"`
		Code string `json:"code"`
	} `json:"error"`
}

// Run executes all cases in ds repeat times and returns the aggregated Result.
func (r *Runner) Run(ctx context.Context, ds *LoadedDataset) (*Result, error) {
	if r.Repeat < 1 {
		return nil, errors.New("repeat must be >= 1")
	}
	if len(ds.Cases) == 0 {
		return nil, errors.New("dataset has no cases")
	}
	if r.Repeat > MaxTotalRuns/len(ds.Cases) {
		return nil, fmt.Errorf("total runs (%d cases * %d repeat) exceeds maximum of %d", len(ds.Cases), r.Repeat, MaxTotalRuns)
	}

	nowFn := r.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	sleepFn := r.Sleep
	if sleepFn == nil {
		sleepFn = sleepContext
	}
	client := r.Client
	if client == nil {
		client = &http.Client{}
	}
	timeout := r.Timeout
	if timeout <= 0 {
		timeout = 30 * time.Second
	}

	endpoint := strings.TrimRight(strings.TrimSpace(r.GatewayURL), "/") + "/v1/chat/completions"
	startedAt := nowFn().UTC()

	var promptID, promptEnv *string
	if ds.Prompt != nil {
		id := ds.Prompt.ID
		promptID = &id
		if ds.Prompt.Environment != "" {
			env := ds.Prompt.Environment
			promptEnv = &env
		}
	}

	caseResults := make([]CaseResult, len(ds.Cases))
	incomplete := false
	var stopReason *string

	stopped := false
	for ci, c := range ds.Cases {
		runs := make([]RunResult, 0, r.Repeat)
		if !stopped {
			bodyBytes, err := marshalCaseRequest(ds, c)
			if err != nil {
				return nil, fmt.Errorf("case %q: build request: %w", c.ID, err)
			}
			for attempt := 1; attempt <= r.Repeat; attempt++ {
				runRes, budgetExceeded := r.executeAttempt(ctx, client, endpoint, bodyBytes, c, ds.CompiledSchemas[c.ID], attempt, timeout, nowFn, sleepFn)
				runs = append(runs, runRes)
				if budgetExceeded {
					incomplete = true
					reason := "budget_exceeded"
					stopReason = &reason
					stopped = true
					break
				}
				if ctx.Err() != nil {
					incomplete = true
					reason := "cancelled"
					stopReason = &reason
					stopped = true
					break
				}
			}
		}
		caseResults[ci] = summarizeCase(c.ID, runs)
	}

	finishedAt := nowFn().UTC()
	return &Result{
		SchemaVersion:     SchemaVersion,
		TestSetName:       ds.Name,
		TestSetSHA256:     ds.SHA256,
		Model:             ds.Model,
		PromptID:          promptID,
		PromptEnvironment: promptEnv,
		PromptVersion:     resolveTopLevelPromptVersion(caseResults),
		Repeat:            r.Repeat,
		Incomplete:        incomplete,
		StopReason:        stopReason,
		StartedAt:         startedAt,
		FinishedAt:        finishedAt,
		Cases:             caseResults,
	}, nil
}

func marshalCaseRequest(ds *LoadedDataset, c Case) ([]byte, error) {
	msgs := c.Messages
	if msgs == nil {
		msgs = []json.RawMessage{}
	}
	req := gatewayChatRequest{
		Model:    ds.Model,
		Messages: msgs,
		Tools:    c.Tools,
	}
	if ds.Prompt != nil {
		rolloutKey := ds.Prompt.RolloutKey
		if c.RolloutKey != "" {
			rolloutKey = c.RolloutKey
		}
		req.Prompt = &gatewayPromptRef{
			ID:          ds.Prompt.ID,
			Environment: ds.Prompt.Environment,
			Variables:   c.Variables,
			RolloutKey:  rolloutKey,
		}
	}
	return json.Marshal(req)
}

func (r *Runner) executeAttempt(
	ctx context.Context,
	client *http.Client,
	endpoint string,
	bodyBytes []byte,
	c Case,
	schema *jsonschema.Schema,
	attempt int,
	timeout time.Duration,
	nowFn func() time.Time,
	sleepFn func(context.Context, time.Duration) error,
) (RunResult, bool) {
	for retry := 0; retry <= maxRateLimitRetries; retry++ {
		reqCtx, cancel := context.WithTimeout(ctx, timeout)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
		if err != nil {
			cancel()
			return errorRun(attempt, nil, nil, 0, "network_error"), false
		}
		req.Header.Set("Authorization", "Bearer "+r.APIKey)
		req.Header.Set("Content-Type", "application/json")

		start := nowFn()
		resp, err := client.Do(req)
		if err != nil {
			latencyMs := nonNegativeLatencyMs(nowFn().Sub(start))
			cancel()
			return errorRun(attempt, nil, nil, latencyMs, classifyTransportError(reqCtx, err)), false
		}

		respBody, readErr := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
		_ = resp.Body.Close()
		latencyMs := nonNegativeLatencyMs(nowFn().Sub(start))
		cancel()

		requestID := optionalString(resp.Header.Get("X-Request-Id"))
		promptVersion := parsePromptVersionHeader(resp.Header.Get("X-Tollgate-Prompt-Version"))

		if readErr != nil {
			return errorRun(attempt, requestID, promptVersion, latencyMs, classifyTransportError(reqCtx, readErr)), false
		}

		if resp.StatusCode == http.StatusTooManyRequests {
			if isBudgetExceeded(respBody) {
				return errorRun(attempt, requestID, promptVersion, latencyMs, "budget_exceeded"), true
			}
			if retry < maxRateLimitRetries {
				wait := parseRetryAfterHeader(resp.Header.Get("Retry-After"), nowFn())
				if err := sleepFn(ctx, wait); err != nil {
					return errorRun(attempt, requestID, promptVersion, latencyMs, "rate_limited"), false
				}
				continue
			}
			return errorRun(attempt, requestID, promptVersion, latencyMs, "rate_limited"), false
		}

		if resp.StatusCode != http.StatusOK {
			return errorRun(attempt, requestID, promptVersion, latencyMs, fmt.Sprintf("http_%d", resp.StatusCode)), false
		}

		var parsed gatewayChatResponse
		if err := json.Unmarshal(respBody, &parsed); err != nil || len(parsed.Choices) == 0 {
			return errorRun(attempt, requestID, promptVersion, latencyMs, "invalid_response"), false
		}

		choice := parsed.Choices[0]
		content := ""
		if choice.Message.Content != nil {
			content = *choice.Message.Content
		}

		if r.AnswerOut != nil {
			writeShownAnswer(r.AnswerOut, c.ID, attempt, content, choice.Message.ToolCalls)
		}

		respData := ResponseData{
			Content:      content,
			ToolCalls:    choice.Message.ToolCalls,
			FinishReason: choice.FinishReason,
			LatencyMs:    latencyMs,
		}
		checkResults := EvaluateChecks(respData, c.Checks, schema)

		status := "passed"
		for _, cr := range checkResults {
			if !cr.Passed {
				status = "failed"
				break
			}
		}

		return RunResult{
			Attempt:       attempt,
			Status:        status,
			RequestID:     requestID,
			PromptVersion: promptVersion,
			LatencyMs:     latencyMs,
			ErrorCode:     nil,
			Checks:        checkResults,
		}, false
	}

	return errorRun(attempt, nil, nil, 0, "rate_limited"), false
}

func errorRun(attempt int, requestID *string, promptVersion *int, latencyMs int64, code string) RunResult {
	return RunResult{
		Attempt:       attempt,
		Status:        "error",
		RequestID:     requestID,
		PromptVersion: promptVersion,
		LatencyMs:     latencyMs,
		ErrorCode:     &code,
		Checks:        []CheckResult{},
	}
}

func optionalString(raw string) *string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func nonNegativeLatencyMs(d time.Duration) int64 {
	ms := d.Milliseconds()
	if ms < 0 {
		return 0
	}
	return ms
}

func classifyTransportError(reqCtx context.Context, err error) string {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(reqCtx.Err(), context.DeadlineExceeded) {
		return "timeout"
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return "timeout"
	}
	return "network_error"
}

func isBudgetExceeded(body []byte) bool {
	var env gatewayErrorEnvelope
	if err := json.Unmarshal(body, &env); err != nil {
		return false
	}
	code := strings.ToLower(strings.TrimSpace(env.Error.Code))
	errType := strings.ToLower(strings.TrimSpace(env.Error.Type))
	return code == "budget_exceeded" || errType == "insufficient_quota"
}

func parsePromptVersionHeader(raw string) *int {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v <= 0 {
		return nil
	}
	return &v
}

func parseRetryAfterHeader(raw string, now time.Time) time.Duration {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return defaultRetryWait
	}
	if secs, err := strconv.Atoi(raw); err == nil {
		if secs <= 0 {
			return defaultRetryWait
		}
		return min(time.Duration(secs)*time.Second, maxRetryAfterWait)
	}
	if t, err := http.ParseTime(raw); err == nil {
		diff := time.Duration(math.Ceil(t.Sub(now).Seconds())) * time.Second
		if diff <= 0 {
			return defaultRetryWait
		}
		return min(diff, maxRetryAfterWait)
	}
	return defaultRetryWait
}

func sleepContext(ctx context.Context, d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func writeShownAnswer(w io.Writer, caseID string, attempt int, content string, toolCalls []ResponseToolCall) {
	if content != "" {
		_, _ = fmt.Fprintf(w, "[%s attempt %d] %s\n", caseID, attempt, content)
		return
	}
	if len(toolCalls) > 0 {
		names := make([]string, 0, len(toolCalls))
		for _, tc := range toolCalls {
			names = append(names, tc.Function.Name)
		}
		_, _ = fmt.Fprintf(w, "[%s attempt %d] (tool_calls: %s)\n", caseID, attempt, strings.Join(names, ", "))
		return
	}
	_, _ = fmt.Fprintf(w, "[%s attempt %d] (empty)\n", caseID, attempt)
}
