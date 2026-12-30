package server

import (
	"context"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"sync"
	"time"
)

const (
	providerStatusTTL    = 60 * time.Second
	healthReportQueueCap = 256
	healthWriteTimeout   = 500 * time.Millisecond
)

// StatusReporter optionally receives best-effort live provider health and
// rate-limit updates. Implementations must never leak secrets.
type StatusReporter interface {
	SetProviderStatus(ctx context.Context, deploymentID string, fields map[string]any, ttl time.Duration) error
}

// safeResetValue allows only short, printable duration/timestamp strings with no control chars.
var safeResetValue = regexp.MustCompile(`^[A-Za-z0-9.:+\-TZ ]{1,64}$`)

type rateLimitInfo struct {
	remainingRequests *int64
	limitRequests     *int64
	remainingTokens   *int64
	limitTokens       *int64
	resetRequests     string
	resetTokens       string
}

func parseInt64Header(h http.Header, name string) *int64 {
	raw := h.Get(name)
	if raw == "" {
		return nil
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || v < 0 {
		return nil
	}
	return &v
}

func parseSafeResetHeader(h http.Header, name string) string {
	raw := h.Get(name)
	if raw == "" || !safeResetValue.MatchString(raw) {
		return ""
	}
	return raw
}

func parseRateLimitHeaders(h http.Header) rateLimitInfo {
	if h == nil {
		return rateLimitInfo{}
	}
	return rateLimitInfo{
		remainingRequests: parseInt64Header(h, "x-ratelimit-remaining-requests"),
		limitRequests:     parseInt64Header(h, "x-ratelimit-limit-requests"),
		remainingTokens:   parseInt64Header(h, "x-ratelimit-remaining-tokens"),
		limitTokens:       parseInt64Header(h, "x-ratelimit-limit-tokens"),
		resetRequests:     parseSafeResetHeader(h, "x-ratelimit-reset-requests"),
		resetTokens:       parseSafeResetHeader(h, "x-ratelimit-reset-tokens"),
	}
}

type healthEvent struct {
	deploymentID string
	statusCode   int
	status       string
	headers      rateLimitInfo
	seenUnix     int64
}

type healthReporter struct {
	reporter  StatusReporter
	gatewayID string
	queue     chan healthEvent
	stop      chan struct{}
	done      sync.WaitGroup
	once      sync.Once
}

func defaultGatewayID() string {
	if id := os.Getenv("TOLLGATE_GATEWAY_ID"); id != "" {
		return id
	}
	if host, err := os.Hostname(); err == nil && host != "" {
		return host
	}
	return "gateway"
}

func newHealthReporter(reporter StatusReporter, gatewayID string) *healthReporter {
	if reporter == nil {
		return nil
	}
	if gatewayID == "" {
		gatewayID = defaultGatewayID()
	}
	hr := &healthReporter{
		reporter:  reporter,
		gatewayID: gatewayID,
		queue:     make(chan healthEvent, healthReportQueueCap),
		stop:      make(chan struct{}),
	}
	hr.done.Add(1)
	go hr.loop()
	return hr
}

func (hr *healthReporter) loop() {
	defer hr.done.Done()
	for {
		select {
		case ev := <-hr.queue:
			hr.write(ev)
		case <-hr.stop:
			return
		}
	}
}

func (hr *healthReporter) write(ev healthEvent) {
	fields := map[string]any{
		"status":         ev.status,
		"last_seen_unix": ev.seenUnix,
		"gateway_id":     hr.gatewayID,
	}
	if ev.statusCode > 0 {
		fields["last_status_code"] = ev.statusCode
	}
	if ev.headers.remainingRequests != nil {
		fields["remaining_requests"] = *ev.headers.remainingRequests
	}
	if ev.headers.limitRequests != nil {
		fields["limit_requests"] = *ev.headers.limitRequests
	}
	if ev.headers.remainingTokens != nil {
		fields["remaining_tokens"] = *ev.headers.remainingTokens
	}
	if ev.headers.limitTokens != nil {
		fields["limit_tokens"] = *ev.headers.limitTokens
	}
	if ev.headers.resetRequests != "" {
		fields["reset_requests"] = ev.headers.resetRequests
	}
	if ev.headers.resetTokens != "" {
		fields["reset_tokens"] = ev.headers.resetTokens
	}
	ctx, cancel := context.WithTimeout(context.Background(), healthWriteTimeout)
	defer cancel()
	_ = hr.reporter.SetProviderStatus(ctx, ev.deploymentID, fields, providerStatusTTL)
}

// report enqueues a non-blocking live health update. Dropped if queue is full.
func (hr *healthReporter) report(deploymentID string, statusCode int, status string, h http.Header) {
	if hr == nil || deploymentID == "" {
		return
	}
	ev := healthEvent{
		deploymentID: deploymentID,
		statusCode:   statusCode,
		status:       status,
		headers:      parseRateLimitHeaders(h),
		seenUnix:     time.Now().Unix(),
	}
	select {
	case hr.queue <- ev:
	default:
	}
}

func (hr *healthReporter) close() {
	if hr == nil {
		return
	}
	hr.once.Do(func() {
		close(hr.stop)
		hr.done.Wait()
	})
}

func healthStatusFromResponse(statusCode int, outOfFunds bool) string {
	switch {
	case outOfFunds || statusCode == http.StatusPaymentRequired:
		return "out_of_funds"
	case statusCode == http.StatusTooManyRequests:
		return "rate_limited"
	case statusCode >= http.StatusOK && statusCode < http.StatusMultipleChoices:
		return "usable"
	default:
		return "degraded"
	}
}
