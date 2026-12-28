package main

import (
	"encoding/json"
	"fmt"
	"slices"
	"time"
)

const (
	// SchemaVersion is the current evaluation result JSON schema version.
	SchemaVersion = 1
	// MaxTotalRuns caps len(cases) * repeat before sending any request.
	MaxTotalRuns = 3000
	// MaxResultBytes caps the serialized result JSON size at 1 MiB.
	MaxResultBytes = 1048576
)

// Result is the serialized evaluation report. It never contains questions, answers, or variables.
type Result struct {
	SchemaVersion     int          `json:"schema_version"`
	TestSetName       string       `json:"test_set_name"`
	TestSetSHA256     string       `json:"test_set_sha256"`
	Model             string       `json:"model"`
	PromptID          *string      `json:"prompt_id"`
	PromptEnvironment *string      `json:"prompt_environment"`
	PromptVersion     *int         `json:"prompt_version"`
	Repeat            int          `json:"repeat"`
	Incomplete        bool         `json:"incomplete"`
	StopReason        *string      `json:"stop_reason"`
	StartedAt         time.Time    `json:"started_at"`
	FinishedAt        time.Time    `json:"finished_at"`
	Cases             []CaseResult `json:"cases"`
}

// CaseResult aggregates all repeated runs for a single test case.
type CaseResult struct {
	ID              string      `json:"id"`
	Status          string      `json:"status"`
	PassedRuns      int         `json:"passed_runs"`
	FailedRuns      int         `json:"failed_runs"`
	ErrorRuns       int         `json:"error_runs"`
	MedianLatencyMs int64       `json:"median_latency_ms"`
	Runs            []RunResult `json:"runs"`
}

// RunResult records one gateway request attempt for a case.
type RunResult struct {
	Attempt       int           `json:"attempt"`
	Status        string        `json:"status"`
	RequestID     string        `json:"request_id"`
	PromptVersion *int          `json:"prompt_version"`
	LatencyMs     int64         `json:"latency_ms"`
	ErrorCode     *string       `json:"error_code"`
	Checks        []CheckResult `json:"checks"`
}

func summarizeCase(id string, runs []RunResult) CaseResult {
	if runs == nil {
		runs = []RunResult{}
	}
	var passed, failed, errored int
	latencies := make([]int64, 0, len(runs))
	for _, r := range runs {
		switch r.Status {
		case "passed":
			passed++
		case "failed":
			failed++
		default:
			errored++
		}
		latencies = append(latencies, r.LatencyMs)
	}

	status := "passed"
	switch {
	case failed > 0:
		status = "failed"
	case errored > 0 || len(runs) == 0:
		status = "error"
	}

	return CaseResult{
		ID:              id,
		Status:          status,
		PassedRuns:      passed,
		FailedRuns:      failed,
		ErrorRuns:       errored,
		MedianLatencyMs: medianInt64(latencies),
		Runs:            runs,
	}
}

func medianInt64(values []int64) int64 {
	if len(values) == 0 {
		return 0
	}
	sorted := slices.Clone(values)
	slices.Sort(sorted)
	mid := len(sorted) / 2
	if len(sorted)%2 == 1 {
		return sorted[mid]
	}
	return (sorted[mid-1] + sorted[mid]) / 2
}

func resolveTopLevelPromptVersion(cases []CaseResult) *int {
	var seen *int
	for _, c := range cases {
		for _, r := range c.Runs {
			if r.PromptVersion == nil {
				continue
			}
			if seen == nil {
				v := *r.PromptVersion
				seen = &v
				continue
			}
			if *seen != *r.PromptVersion {
				return nil
			}
		}
	}
	return seen
}

// MarshalResult encodes Result to JSON and enforces the 1 MiB maximum size.
func MarshalResult(r *Result) ([]byte, error) {
	data, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("marshal result: %w", err)
	}
	data = append(data, '\n')
	if len(data) <= MaxResultBytes {
		return data, nil
	}
	compact, err := json.Marshal(r)
	if err != nil {
		return nil, fmt.Errorf("marshal result: %w", err)
	}
	if len(compact) <= MaxResultBytes {
		return compact, nil
	}
	return nil, fmt.Errorf("result JSON is %d bytes, exceeding maximum of %d bytes (1 MiB)", len(compact), MaxResultBytes)
}
