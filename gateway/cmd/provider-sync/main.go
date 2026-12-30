// Command provider-sync fetches provider account balances and posts them to the
// Tollgate control plane. It uses only the Go standard library and never logs secrets.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

type config struct {
	providerType string
	apiKey       string
	baseURL      string
	accountID    string
	controlPlane string
	adminToken   string
}

type balancePayload struct {
	RemainingMicroUSD int64  `json:"remaining_micro_usd"`
	LimitMicroUSD     *int64 `json:"limit_micro_usd,omitempty"`
	Source            string `json:"source"`
}

func main() {
	providerType := flag.String("provider-type", "", "Provider type: openrouter or deepseek")
	keyEnv := flag.String("key-env", "", "Environment variable holding the provider API key")
	keyFile := flag.String("key-file", "", "File holding the provider API key")
	baseURL := flag.String("base-url", "", "Optional provider base URL override")
	accountID := flag.String("account-id", "", "Control-plane provider account ID")
	controlPlane := flag.String("control-plane", "", "Control-plane base URL")
	tokenEnv := flag.String("token-env", "", "Environment variable holding the admin token")
	tokenFile := flag.String("token-file", "", "File holding the admin token")
	flag.Parse()

	apiKey, err := readSecret(*keyEnv, *keyFile, "key")
	if err != nil {
		fmt.Fprintln(os.Stderr, "provider-sync:", err)
		os.Exit(1)
	}
	adminToken, err := readSecret(*tokenEnv, *tokenFile, "token")
	if err != nil {
		fmt.Fprintln(os.Stderr, "provider-sync:", err)
		os.Exit(1)
	}
	cfg := config{
		providerType: strings.TrimSpace(*providerType),
		apiKey:       apiKey,
		baseURL:      strings.TrimRight(strings.TrimSpace(*baseURL), "/"),
		accountID:    strings.TrimSpace(*accountID),
		controlPlane: strings.TrimRight(strings.TrimSpace(*controlPlane), "/"),
		adminToken:   adminToken,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := syncBalance(ctx, cfg); err != nil {
		fmt.Fprintln(os.Stderr, "provider-sync:", err)
		os.Exit(1)
	}
}

func readSecret(envName, filePath, label string) (string, error) {
	if envName != "" && filePath != "" {
		return "", fmt.Errorf("specify only one of --%s-env or --%s-file", label, label)
	}
	if envName != "" {
		v := strings.TrimSpace(os.Getenv(envName))
		if v == "" {
			return "", fmt.Errorf("environment variable %s is empty", envName)
		}
		return v, nil
	}
	if filePath != "" {
		raw, err := os.ReadFile(filePath) //nolint:gosec // path is an explicit CLI flag provided by the operator
		if err != nil {
			return "", fmt.Errorf("cannot read %s file", label)
		}
		v := strings.TrimSpace(string(raw))
		if v == "" {
			return "", fmt.Errorf("%s file is empty", label)
		}
		return v, nil
	}
	return "", fmt.Errorf("set --%s-env or --%s-file", label, label)
}

func syncBalance(ctx context.Context, cfg config) error {
	if cfg.accountID == "" || cfg.controlPlane == "" {
		return errors.New("account-id and control-plane are required")
	}
	client := &http.Client{
		Timeout: 15 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	var payload balancePayload
	var err error
	switch cfg.providerType {
	case "openrouter":
		base := cfg.baseURL
		if base == "" {
			base = "https://openrouter.ai"
		}
		payload, err = fetchOpenRouterBalance(ctx, client, base, cfg.apiKey)
	case "deepseek":
		base := cfg.baseURL
		if base == "" {
			base = "https://api.deepseek.com"
		}
		payload, err = fetchDeepSeekBalance(ctx, client, base, cfg.apiKey)
	default:
		return fmt.Errorf("unsupported provider-type %q", cfg.providerType)
	}
	if err != nil {
		return err
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	targetURL := strings.TrimRight(cfg.controlPlane, "/") + "/admin/v1/providers/" + url.PathEscape(cfg.accountID) + "/balance"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, targetURL, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+cfg.adminToken)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return errors.New("failed to post balance to control plane")
	}
	defer func() { _ = resp.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("control plane returned HTTP %d", resp.StatusCode)
	}
	return nil
}

func fetchOpenRouterBalance(ctx context.Context, client *http.Client, baseURL, apiKey string) (balancePayload, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(baseURL, "/")+"/api/v1/auth/key", nil)
	if err != nil {
		return balancePayload{}, err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	resp, err := client.Do(req)
	if err != nil {
		return balancePayload{}, errors.New("failed to query openrouter auth/key")
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return balancePayload{}, fmt.Errorf("openrouter returned HTTP %d", resp.StatusCode)
	}
	var body struct {
		Data struct {
			Usage          json.Number `json:"usage"`
			Limit          json.Number `json:"limit"`
			LimitRemaining json.Number `json:"limit_remaining"`
		} `json:"data"`
	}
	dec := json.NewDecoder(io.LimitReader(resp.Body, 64<<10))
	dec.UseNumber()
	if err := dec.Decode(&body); err != nil {
		return balancePayload{}, errors.New("invalid openrouter balance response")
	}
	if body.Data.LimitRemaining == "" {
		return balancePayload{}, errors.New("openrouter key has no limit_remaining")
	}
	rem, err := dollarsStringToMicroUSD(body.Data.LimitRemaining.String())
	if err != nil {
		return balancePayload{}, errors.New("invalid openrouter limit_remaining")
	}
	payload := balancePayload{RemainingMicroUSD: rem, Source: "openrouter_auth_key"}
	if body.Data.Limit != "" {
		lim, err := dollarsStringToMicroUSD(body.Data.Limit.String())
		if err != nil {
			return balancePayload{}, errors.New("invalid openrouter limit")
		}
		payload.LimitMicroUSD = &lim
	}
	return payload, nil
}

func fetchDeepSeekBalance(ctx context.Context, client *http.Client, baseURL, apiKey string) (balancePayload, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(baseURL, "/")+"/user/balance", nil)
	if err != nil {
		return balancePayload{}, err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	resp, err := client.Do(req)
	if err != nil {
		return balancePayload{}, errors.New("failed to query deepseek user/balance")
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return balancePayload{}, fmt.Errorf("deepseek returned HTTP %d", resp.StatusCode)
	}
	var body struct {
		BalanceInfos []struct {
			Currency     string `json:"currency"`
			TotalBalance string `json:"total_balance"`
		} `json:"balance_infos"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&body); err != nil {
		return balancePayload{}, errors.New("invalid deepseek balance response")
	}
	if len(body.BalanceInfos) == 0 {
		return balancePayload{}, errors.New("deepseek balance_infos is empty")
	}
	var chosen *struct {
		Currency     string `json:"currency"`
		TotalBalance string `json:"total_balance"`
	}
	for i := range body.BalanceInfos {
		if strings.EqualFold(body.BalanceInfos[i].Currency, "USD") {
			chosen = &body.BalanceInfos[i]
			break
		}
	}
	if chosen == nil {
		return balancePayload{}, errors.New("deepseek balance_infos has no USD entry")
	}
	rem, err := dollarsStringToMicroUSD(chosen.TotalBalance)
	if err != nil {
		return balancePayload{}, errors.New("invalid deepseek total_balance")
	}
	return balancePayload{RemainingMicroUSD: rem, Source: "deepseek_balance"}, nil
}

// dollarsStringToMicroUSD converts a decimal dollar string to integer micro-USD
// (1 USD = 1_000_000 micro-USD) rounded half-up without float precision drift.
func dollarsStringToMicroUSD(s string) (int64, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, errors.New("empty amount")
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok {
		return 0, errors.New("invalid decimal amount")
	}
	scaled := new(big.Rat).Mul(r, big.NewRat(1_000_000, 1))
	num := scaled.Num()
	den := scaled.Denom()
	neg := num.Sign() < 0
	absNum := new(big.Int).Abs(num)
	q, rem := new(big.Int).QuoRem(absNum, den, new(big.Int))
	// Half-away-from-zero rounding.
	if new(big.Int).Lsh(rem, 1).Cmp(den) >= 0 {
		q.Add(q, big.NewInt(1))
	}
	if neg {
		q.Neg(q)
	}
	if !q.IsInt64() {
		return 0, errors.New("amount out of range")
	}
	return q.Int64(), nil
}
