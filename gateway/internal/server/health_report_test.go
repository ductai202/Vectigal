package server

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"testing"
	"time"
)

type fakeStatusReporter struct {
	mu      sync.Mutex
	updates []statusUpdate
	err     error
}

type statusUpdate struct {
	deploymentID string
	fields       map[string]any
	ttl          time.Duration
}

func (f *fakeStatusReporter) SetProviderStatus(_ context.Context, deploymentID string, fields map[string]any, ttl time.Duration) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return f.err
	}
	cp := make(map[string]any, len(fields))
	for k, v := range fields {
		cp[k] = v
	}
	f.updates = append(f.updates, statusUpdate{deploymentID: deploymentID, fields: cp, ttl: ttl})
	return nil
}

func TestParseRateLimitHeaders(t *testing.T) {
	h := http.Header{}
	h.Set("X-RateLimit-Remaining-Requests", "42")
	h.Set("X-RateLimit-Limit-Requests", "60")
	h.Set("X-RateLimit-Remaining-Tokens", "9500")
	h.Set("X-RateLimit-Limit-Tokens", "10000")
	h.Set("X-RateLimit-Reset-Requests", "12s")
	h.Set("X-RateLimit-Reset-Tokens", "bad\r\nheader")

	info := parseRateLimitHeaders(h)
	if info.remainingRequests == nil || *info.remainingRequests != 42 {
		t.Errorf("remainingRequests = %v, want 42", info.remainingRequests)
	}
	if info.limitRequests == nil || *info.limitRequests != 60 {
		t.Errorf("limitRequests = %v, want 60", info.limitRequests)
	}
	if info.remainingTokens == nil || *info.remainingTokens != 9500 {
		t.Errorf("remainingTokens = %v, want 9500", info.remainingTokens)
	}
	if info.limitTokens == nil || *info.limitTokens != 10000 {
		t.Errorf("limitTokens = %v, want 10000", info.limitTokens)
	}
	if info.resetRequests != "12s" {
		t.Errorf("resetRequests = %q, want 12s", info.resetRequests)
	}
	if info.resetTokens != "" {
		t.Errorf("expected unsafe resetTokens to be dropped, got %q", info.resetTokens)
	}
}

func TestHealthReporterAsyncAndNonBlocking(t *testing.T) {
	rep := &fakeStatusReporter{}
	hr := newHealthReporter(rep, "gw-test")
	defer hr.close()

	h := http.Header{}
	h.Set("X-RateLimit-Remaining-Requests", "10")
	hr.report("d_openrouter", http.StatusOK, "usable", h)

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		rep.mu.Lock()
		n := len(rep.updates)
		rep.mu.Unlock()
		if n > 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	rep.mu.Lock()
	defer rep.mu.Unlock()
	if len(rep.updates) != 1 {
		t.Fatalf("expected 1 update, got %d", len(rep.updates))
	}
	u := rep.updates[0]
	if u.deploymentID != "d_openrouter" || u.ttl != 60*time.Second {
		t.Errorf("unexpected target: %+v", u)
	}
	if u.fields["status"] != "usable" || u.fields["remaining_requests"] != int64(10) || u.fields["gateway_id"] != "gw-test" {
		t.Errorf("unexpected fields: %+v", u.fields)
	}

	// Failing reporter must not panic or block
	failing := &fakeStatusReporter{err: errors.New("redis down")}
	hr2 := newHealthReporter(failing, "gw-test")
	defer hr2.close()
	for range 300 {
		hr2.report("d_x", http.StatusTooManyRequests, "rate_limited", h)
	}
}

func TestHealthStatusFromFailure(t *testing.T) {
	cases := []struct {
		code       int
		outOfFunds bool
		want       string
	}{
		{http.StatusOK, false, "degraded"},
		{http.StatusInternalServerError, false, "degraded"},
		{http.StatusTooManyRequests, false, "rate_limited"},
		{http.StatusPaymentRequired, false, "out_of_funds"},
		{http.StatusForbidden, true, "out_of_funds"},
		{0, false, "degraded"},
	}
	for _, tc := range cases {
		if got := healthStatusFromResponse(tc.code, tc.outOfFunds); got != tc.want {
			t.Errorf("healthStatusFromResponse(%d, %v) = %q, want %q", tc.code, tc.outOfFunds, got, tc.want)
		}
	}
}
