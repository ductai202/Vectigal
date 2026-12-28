package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func mustParseDataset(t *testing.T, raw string) *LoadedDataset {
	t.Helper()
	ds, err := ParseDataset([]byte(raw))
	if err != nil {
		t.Fatalf("ParseDataset: %v", err)
	}
	return ds
}

func TestRunnerHappyPathAndPrivacy(t *testing.T) {
	canaryPrompt := "CANARY_PROMPT_SECRET_ALPHA"
	canaryVar := "CANARY_VAR_SECRET_BETA"
	canaryAnswer := "CANARY_ANSWER_SECRET_GAMMA"
	apiKey := "tg_live_super_secret_key_12345"

	var receivedBody map[string]any
	var receivedAuth string
	var callCount atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := callCount.Add(1)
		if r.Method != http.MethodPost || r.URL.Path != "/v1/chat/completions" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		receivedAuth = r.Header.Get("Authorization")
		if err := json.NewDecoder(r.Body).Decode(&receivedBody); err != nil {
			t.Errorf("decode body: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Request-Id", "req_"+strconv.Itoa(int(n)))
		w.Header().Set("X-Tollgate-Prompt-Version", "2")
		_, _ = w.Write([]byte(`{
			"id": "chatcmpl-1",
			"choices": [{
				"index": 0,
				"message": { "role": "assistant", "content": "` + canaryAnswer + ` ok" },
				"finish_reason": "stop"
			}]
		}`))
	}))
	defer srv.Close()

	ds := mustParseDataset(t, `{
		"name": "support-golden",
		"model": "chat",
		"prompt": { "id": "prm_1", "environment": "staging" },
		"cases": [
			{
				"id": "case-1",
				"messages": [{ "role": "user", "content": "`+canaryPrompt+`" }],
				"variables": { "customer": "`+canaryVar+`" },
				"checks": {
					"contains": ["ok"],
					"finish_reason": "stop"
				}
			},
			{
				"id": "case-2",
				"checks": {
					"contains": ["ok"]
				}
			}
		]
	}`)

	var answersBuf bytes.Buffer
	nowTick := time.Date(2026, 12, 28, 8, 0, 0, 0, time.UTC)
	runner := &Runner{
		Client:     srv.Client(),
		GatewayURL: srv.URL,
		APIKey:     apiKey,
		Repeat:     1,
		Timeout:    5 * time.Second,
		AnswerOut:  &answersBuf,
		Now: func() time.Time {
			t := nowTick
			nowTick = nowTick.Add(120 * time.Millisecond)
			return t
		},
	}

	res, err := runner.Run(context.Background(), ds)
	if err != nil {
		t.Fatalf("Run() error: %v", err)
	}

	if receivedAuth != "Bearer "+apiKey {
		t.Errorf("Authorization header = %q, want Bearer <key>", receivedAuth)
	}
	// Second request had omitted messages -> should send empty array []
	if msgs, ok := receivedBody["messages"].([]any); !ok || len(msgs) != 0 {
		t.Errorf("expected empty messages array on prompt-only case, got %#v", receivedBody["messages"])
	}

	if res.SchemaVersion != 1 {
		t.Errorf("SchemaVersion = %d, want 1", res.SchemaVersion)
	}
	if res.PromptID == nil || *res.PromptID != "prm_1" {
		t.Errorf("PromptID = %v, want prm_1", res.PromptID)
	}
	if res.PromptEnvironment == nil || *res.PromptEnvironment != "staging" {
		t.Errorf("PromptEnvironment = %v, want staging", res.PromptEnvironment)
	}
	if res.PromptVersion == nil || *res.PromptVersion != 2 {
		t.Errorf("PromptVersion = %v, want 2", res.PromptVersion)
	}
	if res.Incomplete || res.StopReason != nil {
		t.Errorf("expected complete run, got incomplete=%v stop_reason=%v", res.Incomplete, res.StopReason)
	}
	if len(res.Cases) != 2 {
		t.Fatalf("len(Cases) = %d, want 2", len(res.Cases))
	}
	if res.Cases[0].Status != "passed" || res.Cases[0].PassedRuns != 1 || res.Cases[0].Runs[0].RequestID == nil || *res.Cases[0].Runs[0].RequestID != "req_1" {
		t.Errorf("case 0 unexpected: %+v", res.Cases[0])
	}

	// Verify --show-answers printed answers to AnswerOut
	if !strings.Contains(answersBuf.String(), canaryAnswer) {
		t.Errorf("expected AnswerOut to contain answer when --show-answers enabled")
	}

	// Verify zero canary/secret leakage in serialized JSON
	payload, err := MarshalResult(res)
	if err != nil {
		t.Fatalf("MarshalResult() error: %v", err)
	}
	for _, secret := range []string{canaryPrompt, canaryVar, canaryAnswer, apiKey} {
		if strings.Contains(string(payload), secret) {
			t.Errorf("serialized result JSON leaked secret %q", secret)
		}
	}
}

func TestRunnerRepeatAggregationAndMixedPromptVersion(t *testing.T) {
	var call atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		n := call.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Request-Id", "req_"+strconv.Itoa(int(n)))
		switch n {
		case 1:
			w.Header().Set("X-Tollgate-Prompt-Version", "1")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"good"},"finish_reason":"stop"}]}`))
		case 2:
			w.Header().Set("X-Tollgate-Prompt-Version", "2")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"bad"},"finish_reason":"stop"}]}`))
		case 3:
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":{"code":"provider_error"}}`))
		}
	}))
	defer srv.Close()

	ds := mustParseDataset(t, `{
		"name": "repeat-test",
		"model": "chat",
		"prompt": { "id": "prm_1" },
		"cases": [{ "id": "c1", "checks": { "exact": "good" } }]
	}`)

	runner := &Runner{
		Client:     srv.Client(),
		GatewayURL: srv.URL,
		APIKey:     "k",
		Repeat:     3,
		Timeout:    5 * time.Second,
	}

	res, err := runner.Run(context.Background(), ds)
	if err != nil {
		t.Fatalf("Run() error: %v", err)
	}
	// Mixed prompt versions (1 and 2) -> top-level prompt_version must be nil
	if res.PromptVersion != nil {
		t.Errorf("PromptVersion = %d, want nil for mixed versions", *res.PromptVersion)
	}
	c := res.Cases[0]
	if c.PassedRuns != 1 || c.FailedRuns != 1 || c.ErrorRuns != 1 {
		t.Errorf("counts = (%d,%d,%d), want (1,1,1)", c.PassedRuns, c.FailedRuns, c.ErrorRuns)
	}
	// Spec: "failed" if failed_runs > 0
	if c.Status != "failed" {
		t.Errorf("Status = %q, want failed", c.Status)
	}
	if c.Runs[2].Status != "error" || c.Runs[2].ErrorCode == nil || *c.Runs[2].ErrorCode != "http_503" {
		t.Errorf("run 3 = %+v, want error http_503", c.Runs[2])
	}
}

func TestRunnerRefusesOver3000TotalRunsBeforeSendingAnyRequest(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	ds := mustParseDataset(t, `{
		"name": "big",
		"model": "chat",
		"cases": [
			{ "id": "c1", "messages": [{"role":"user","content":"1"}], "checks": {} },
			{ "id": "c2", "messages": [{"role":"user","content":"2"}], "checks": {} }
		]
	}`)

	runner := &Runner{
		Client:     srv.Client(),
		GatewayURL: srv.URL,
		APIKey:     "k",
		Repeat:     1501, // 2 * 1501 = 3002 > 3000
		Timeout:    5 * time.Second,
	}
	_, err := runner.Run(context.Background(), ds)
	if err == nil {
		t.Fatalf("expected error for >3000 total runs")
	}
	if hits.Load() != 0 {
		t.Errorf("sent %d requests, want 0", hits.Load())
	}
}

func TestRunnerRateLimit429RetriesWithRetryAfterAndExhaustion(t *testing.T) {
	t.Run("retries and succeeds", func(t *testing.T) {
		var attempts atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			n := attempts.Add(1)
			w.Header().Set("X-Request-Id", "req_rl_"+strconv.Itoa(int(n)))
			if n <= 2 {
				w.Header().Set("Retry-After", "3")
				w.WriteHeader(http.StatusTooManyRequests)
				_, _ = w.Write([]byte(`{"error":{"type":"rate_limit_error","code":"rate_limited"}}`))
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}]}`))
		}))
		defer srv.Close()

		var slept []time.Duration
		ds := mustParseDataset(t, `{"name":"rl","model":"chat","cases":[{"id":"c1","messages":[{"role":"user","content":"hi"}],"checks":{"exact":"ok"}}]}`)
		runner := &Runner{
			Client:     srv.Client(),
			GatewayURL: srv.URL,
			APIKey:     "k",
			Repeat:     1,
			Timeout:    5 * time.Second,
			Sleep: func(_ context.Context, d time.Duration) error {
				slept = append(slept, d)
				return nil
			},
		}

		res, err := runner.Run(context.Background(), ds)
		if err != nil {
			t.Fatalf("Run() error: %v", err)
		}
		if res.Cases[0].Status != "passed" {
			t.Errorf("Status = %q, want passed", res.Cases[0].Status)
		}
		if len(slept) != 2 || slept[0] != 3*time.Second || slept[1] != 3*time.Second {
			t.Errorf("slept = %v, want [3s 3s]", slept)
		}
	})

	t.Run("exhausts retries and records rate_limited error", func(t *testing.T) {
		var attempts atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			attempts.Add(1)
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"error":{"type":"rate_limit_error","code":"token_rate_limited"}}`))
		}))
		defer srv.Close()

		ds := mustParseDataset(t, `{"name":"rl","model":"chat","cases":[{"id":"c1","messages":[{"role":"user","content":"hi"}],"checks":{}}]}`)
		runner := &Runner{
			Client:     srv.Client(),
			GatewayURL: srv.URL,
			APIKey:     "k",
			Repeat:     1,
			Timeout:    5 * time.Second,
			Sleep:      func(context.Context, time.Duration) error { return nil },
		}
		res, err := runner.Run(context.Background(), ds)
		if err != nil {
			t.Fatalf("Run() error: %v", err)
		}
		if attempts.Load() != 6 { // 1 initial + 5 retries
			t.Errorf("attempts = %d, want 6", attempts.Load())
		}
		run := res.Cases[0].Runs[0]
		if run.Status != "error" || run.ErrorCode == nil || *run.ErrorCode != "rate_limited" {
			t.Errorf("run = %+v, want status=error error_code=rate_limited", run)
		}
	})
}

func TestRunnerBudgetExceededStopsImmediately(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		n := hits.Add(1)
		w.Header().Set("X-Request-Id", "req_b_"+strconv.Itoa(int(n)))
		if n == 1 {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}]}`))
			return
		}
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"error":{"type":"insufficient_quota","code":"budget_exceeded","message":"Monthly budget exhausted."}}`))
	}))
	defer srv.Close()

	ds := mustParseDataset(t, `{
		"name": "budget-test",
		"model": "chat",
		"cases": [
			{ "id": "c1", "messages": [{"role":"user","content":"1"}], "checks": {"exact":"ok"} },
			{ "id": "c2", "messages": [{"role":"user","content":"2"}], "checks": {"exact":"ok"} },
			{ "id": "c3", "messages": [{"role":"user","content":"3"}], "checks": {"exact":"ok"} }
		]
	}`)

	runner := &Runner{
		Client:     srv.Client(),
		GatewayURL: srv.URL,
		APIKey:     "k",
		Repeat:     1,
		Timeout:    5 * time.Second,
		Sleep:      func(context.Context, time.Duration) error { return nil },
	}
	res, err := runner.Run(context.Background(), ds)
	if err != nil {
		t.Fatalf("Run() error: %v", err)
	}
	if hits.Load() != 2 {
		t.Errorf("hits = %d, want 2 (must stop immediately on budget_exceeded)", hits.Load())
	}
	if !res.Incomplete {
		t.Errorf("Incomplete = false, want true")
	}
	if res.StopReason == nil || *res.StopReason != "budget_exceeded" {
		t.Errorf("StopReason = %v, want budget_exceeded", res.StopReason)
	}
	if res.Cases[0].Status != "passed" {
		t.Errorf("c1 status = %q, want passed", res.Cases[0].Status)
	}
	if res.Cases[1].Status != "error" || res.Cases[1].ErrorRuns != 1 {
		t.Errorf("c2 = %+v, want error", res.Cases[1])
	}
	if res.Cases[2].Status != "error" || len(res.Cases[2].Runs) != 0 {
		t.Errorf("c3 = %+v, want status=error with 0 runs", res.Cases[2])
	}
}

func TestRunnerTechnicalFailuresAreErrorsNotFailures(t *testing.T) {
	t.Run("http statuses and malformed json", func(t *testing.T) {
		var step atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			switch step.Add(1) {
			case 1:
				w.WriteHeader(http.StatusUnauthorized)
			case 2:
				w.WriteHeader(http.StatusBadGateway)
			case 3:
				_, _ = w.Write([]byte(`not-json`))
			case 4:
				_, _ = w.Write([]byte(`{"choices":[]}`))
			}
		}))
		defer srv.Close()

		ds := mustParseDataset(t, `{
			"name": "errors",
			"model": "chat",
			"cases": [
				{ "id": "c1", "messages": [{"role":"user","content":"1"}], "checks": {} },
				{ "id": "c2", "messages": [{"role":"user","content":"2"}], "checks": {} },
				{ "id": "c3", "messages": [{"role":"user","content":"3"}], "checks": {} },
				{ "id": "c4", "messages": [{"role":"user","content":"4"}], "checks": {} }
			]
		}`)

		runner := &Runner{Client: srv.Client(), GatewayURL: srv.URL, APIKey: "k", Repeat: 1, Timeout: 5 * time.Second}
		res, err := runner.Run(context.Background(), ds)
		if err != nil {
			t.Fatalf("Run() error: %v", err)
		}
		wantCodes := []string{"http_401", "http_502", "invalid_response", "invalid_response"}
		for i, want := range wantCodes {
			c := res.Cases[i]
			if c.Status != "error" || c.FailedRuns != 0 || c.ErrorRuns != 1 {
				t.Errorf("case %d: status=%q failed=%d error=%d", i, c.Status, c.FailedRuns, c.ErrorRuns)
			}
			if c.Runs[0].ErrorCode == nil || *c.Runs[0].ErrorCode != want {
				t.Errorf("case %d: error_code=%v, want %q", i, c.Runs[0].ErrorCode, want)
			}
		}
	})

	t.Run("timeout", func(t *testing.T) {
		unblock := make(chan struct{})
		srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			select {
			case <-r.Context().Done():
			case <-unblock:
			}
		}))
		defer func() {
			close(unblock)
			srv.Close()
		}()

		ds := mustParseDataset(t, `{"name":"to","model":"chat","cases":[{"id":"c1","messages":[{"role":"user","content":"1"}],"checks":{}}]}`)
		runner := &Runner{Client: srv.Client(), GatewayURL: srv.URL, APIKey: "k", Repeat: 1, Timeout: 30 * time.Millisecond}
		res, err := runner.Run(context.Background(), ds)
		if err != nil {
			t.Fatalf("Run() error: %v", err)
		}
		run := res.Cases[0].Runs[0]
		if run.Status != "error" || run.ErrorCode == nil || *run.ErrorCode != "timeout" {
			t.Errorf("run = %+v, want error timeout", run)
		}
	})

	t.Run("network error", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
		closedURL := srv.URL
		srv.Close()

		ds := mustParseDataset(t, `{"name":"net","model":"chat","cases":[{"id":"c1","messages":[{"role":"user","content":"1"}],"checks":{}}]}`)
		runner := &Runner{Client: &http.Client{}, GatewayURL: closedURL, APIKey: "k", Repeat: 1, Timeout: 2 * time.Second}
		res, err := runner.Run(context.Background(), ds)
		if err != nil {
			t.Fatalf("Run() error: %v", err)
		}
		run := res.Cases[0].Runs[0]
		if run.Status != "error" || run.ErrorCode == nil || *run.ErrorCode != "network_error" {
			t.Errorf("run = %+v, want error network_error", run)
		}
		if run.RequestID != nil {
			t.Errorf("run.RequestID = %q, want nil", *run.RequestID)
		}
		assertNullRequestIDInJSON(t, res)
	})
}

func assertNullRequestIDInJSON(t *testing.T, res *Result) {
	t.Helper()
	raw, err := MarshalResult(res)
	if err != nil {
		t.Fatalf("MarshalResult() error: %v", err)
	}
	var doc struct {
		Cases []struct {
			Runs []map[string]any `json:"runs"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("json.Unmarshal: %v", err)
	}
	if len(doc.Cases) == 0 || len(doc.Cases[0].Runs) == 0 {
		t.Fatalf("expected at least one case run in marshaled result")
	}
	val, present := doc.Cases[0].Runs[0]["request_id"]
	if !present {
		t.Fatalf("marshaled run missing request_id key: %s", string(raw))
	}
	if val != nil {
		t.Fatalf("marshaled run request_id = %#v, want null", val)
	}
	compact, err := json.Marshal(res)
	if err != nil {
		t.Fatalf("json.Marshal: %v", err)
	}
	if !strings.Contains(string(compact), `"request_id":null`) {
		t.Fatalf("compact JSON did not contain \"request_id\":null: %s", string(compact))
	}
}

func TestMarshalResultEnforcesOneMiBLimit(t *testing.T) {
	res := &Result{
		SchemaVersion: 1,
		TestSetName:   "huge",
		TestSetSHA256: strings.Repeat("a", 64),
		Model:         "chat",
		Repeat:        1,
		StartedAt:     time.Now().UTC(),
		FinishedAt:    time.Now().UTC(),
		Cases:         make([]CaseResult, 0, 6000),
	}
	reqID := "req_1234567890"
	for i := 0; i < 6000; i++ {
		res.Cases = append(res.Cases, CaseResult{
			ID:     "case-" + strconv.Itoa(i) + "-" + strings.Repeat("x", 150),
			Status: "passed",
			Runs:   []RunResult{{Attempt: 1, Status: "passed", RequestID: &reqID, Checks: []CheckResult{}}},
		})
	}
	_, err := MarshalResult(res)
	if err == nil {
		t.Fatalf("expected error when serialized result exceeds 1 MiB")
	}
	if !strings.Contains(err.Error(), "1048576") {
		t.Errorf("error = %q, want mention of 1048576 bytes", err.Error())
	}
}

func TestParseRetryAfterHeaderAndMedianLatencyAndCaseStatus(t *testing.T) {
	now := time.Date(2026, 12, 28, 8, 0, 0, 0, time.UTC)
	if got := parseRetryAfterHeader("5", now); got != 5*time.Second {
		t.Errorf("seconds Retry-After = %v, want 5s", got)
	}
	if got := parseRetryAfterHeader(now.Add(7*time.Second).Format(http.TimeFormat), now); got != 7*time.Second {
		t.Errorf("HTTP-date Retry-After = %v, want 7s", got)
	}
	if got := parseRetryAfterHeader("99999", now); got != maxRetryAfterWait {
		t.Errorf("capped Retry-After = %v, want %v", got, maxRetryAfterWait)
	}
	if got := parseRetryAfterHeader("", now); got != defaultRetryWait {
		t.Errorf("empty Retry-After = %v, want %v", got, defaultRetryWait)
	}

	if got := medianInt64([]int64{300, 100, 200}); got != 200 {
		t.Errorf("odd median = %d, want 200", got)
	}
	if got := medianInt64([]int64{400, 100, 200, 300}); got != 250 {
		t.Errorf("even median = %d, want 250", got)
	}

	c := summarizeCase("mixed-pass-error", []RunResult{
		{Attempt: 1, Status: "passed", LatencyMs: 100, Checks: []CheckResult{}},
		{Attempt: 2, Status: "error", LatencyMs: 200, Checks: []CheckResult{}},
	})
	if c.Status != "error" || c.MedianLatencyMs != 150 {
		t.Errorf("mixed pass+error case = %+v, want status=error median=150", c)
	}
}

func TestExampleDatasetIsValid(t *testing.T) {
	ds, err := LoadDataset("../../../docs/examples/eval-dataset.json")
	if err != nil {
		t.Fatalf("LoadDataset(docs/examples/eval-dataset.json) error: %v", err)
	}
	if len(ds.Cases) < 4 {
		t.Errorf("expected at least 4 example cases, got %d", len(ds.Cases))
	}
}
