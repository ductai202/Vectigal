package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Comparison summarizes differences between a baseline Result and a current Result.
type Comparison struct {
	RegressedToFailed []string
	RegressedToError  []string
	Improved          []string
	Unchanged         int
	CurrentErrors     []string
}

// HasRegressions reports whether any previously passing case became failed or error.
func (c *Comparison) HasRegressions() bool {
	return len(c.RegressedToFailed) > 0 || len(c.RegressedToError) > 0
}

// LoadResult reads and validates a previously saved evaluation Result JSON file.
func LoadResult(path string) (*Result, error) {
	raw, err := os.ReadFile(filepath.Clean(path))
	if err != nil {
		return nil, fmt.Errorf("read baseline: %w", err)
	}
	var res Result
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, fmt.Errorf("parse baseline: %w", err)
	}
	if strings.TrimSpace(res.TestSetSHA256) == "" {
		return nil, errors.New("baseline is missing test_set_sha256")
	}
	return &res, nil
}

// CompareBaseline compares current against baseline for the same dataset hash.
func CompareBaseline(baseline, current *Result) (*Comparison, error) {
	if baseline == nil || current == nil {
		return nil, errors.New("baseline and current results are required")
	}
	if baseline.TestSetSHA256 != current.TestSetSHA256 {
		return nil, fmt.Errorf("test_set_sha256 mismatch: baseline %s != current %s", baseline.TestSetSHA256, current.TestSetSHA256)
	}

	baseByID := make(map[string]CaseResult, len(baseline.Cases))
	for _, c := range baseline.Cases {
		baseByID[c.ID] = c
	}

	cmp := &Comparison{}
	for _, cur := range current.Cases {
		if cur.Status == "error" {
			cmp.CurrentErrors = append(cmp.CurrentErrors, cur.ID)
		}
		prev, ok := baseByID[cur.ID]
		if !ok {
			continue
		}
		switch {
		case prev.Status == "passed" && cur.Status == "failed":
			cmp.RegressedToFailed = append(cmp.RegressedToFailed, cur.ID)
		case prev.Status == "passed" && cur.Status == "error":
			cmp.RegressedToError = append(cmp.RegressedToError, cur.ID)
		case (prev.Status == "failed" || prev.Status == "error") && cur.Status == "passed":
			cmp.Improved = append(cmp.Improved, cur.ID)
		default:
			cmp.Unchanged++
		}
	}
	return cmp, nil
}
