package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestOpenRouterBalanceSync(t *testing.T) {
	var gotAuth string
	var gotPayload map[string]any

	orServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/auth/key" || r.Header.Get("Authorization") != "Bearer or-key" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"data":{"usage":1.25,"limit":10.5,"limit_remaining":9.25}}`))
	}))
	defer orServer.Close()

	cpServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		if r.URL.Path != "/admin/v1/providers/acc_1/balance" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if err := json.NewDecoder(r.Body).Decode(&gotPayload); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer cpServer.Close()

	err := syncBalance(config{
		providerType: "openrouter",
		apiKey:       "or-key",
		baseURL:      orServer.URL,
		accountID:    "acc_1",
		controlPlane: cpServer.URL,
		adminToken:   "adm-tok",
	})
	if err != nil {
		t.Fatalf("syncBalance failed: %v", err)
	}
	if gotAuth != "Bearer adm-tok" {
		t.Errorf("gotAuth = %q, want Bearer adm-tok", gotAuth)
	}
	if gotPayload["remaining_micro_usd"] != float64(9_250_000) || gotPayload["limit_micro_usd"] != float64(10_500_000) || gotPayload["source"] != "openrouter_auth_key" {
		t.Errorf("unexpected payload: %#v", gotPayload)
	}
}

func TestDeepSeekBalanceSync(t *testing.T) {
	var gotPayload map[string]any

	dsServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/user/balance" || r.Header.Get("Authorization") != "Bearer ds-key" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"is_available":true,"balance_infos":[{"currency":"USD","total_balance":"4.50"}]}`))
	}))
	defer dsServer.Close()

	cpServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := json.NewDecoder(r.Body).Decode(&gotPayload); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer cpServer.Close()

	err := syncBalance(config{
		providerType: "deepseek",
		apiKey:       "ds-key",
		baseURL:      dsServer.URL,
		accountID:    "acc_ds",
		controlPlane: cpServer.URL,
		adminToken:   "adm-tok",
	})
	if err != nil {
		t.Fatalf("syncBalance failed: %v", err)
	}
	if gotPayload["remaining_micro_usd"] != float64(4_500_000) || gotPayload["source"] != "deepseek_balance" {
		t.Errorf("unexpected payload: %#v", gotPayload)
	}
}

func TestDollarsToMicroUSD(t *testing.T) {
	cases := []struct {
		in   string
		want int64
	}{
		{"0", 0},
		{"1", 1_000_000},
		{"9.25", 9_250_000},
		{"0.000001", 1},
		{"10.1234567", 10_123_457},
		{"-2.5", -2_500_000},
	}
	for _, tc := range cases {
		got, err := dollarsStringToMicroUSD(tc.in)
		if err != nil || got != tc.want {
			t.Errorf("dollarsStringToMicroUSD(%q) = (%d, %v), want (%d, nil)", tc.in, got, err, tc.want)
		}
	}
}
