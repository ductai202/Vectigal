package policy

import (
	"encoding/json"
	"os"
	"slices"
	"testing"
)

type providerCatalogFile struct {
	Providers []struct {
		Name                   string   `json:"name"`
		AllowPath              bool     `json:"allow_path"`
		AllowHTTPLocal         bool     `json:"allow_http_local"`
		CredentialRequired     bool     `json:"credential_required"`
		DisallowedCapabilities []string `json:"disallowed_capabilities"`
		AllowedHeaders         []string `json:"allowed_headers"`
	} `json:"providers"`
	URLCases struct {
		Valid []struct {
			Provider string `json:"provider"`
			BaseURL  string `json:"base_url"`
		} `json:"valid"`
		Invalid []struct {
			Provider string `json:"provider"`
			BaseURL  string `json:"base_url"`
			Reason   string `json:"reason"`
		} `json:"invalid"`
	} `json:"url_cases"`
	HeaderCases struct {
		Valid []struct {
			Provider string            `json:"provider"`
			Headers  map[string]string `json:"headers"`
		} `json:"valid"`
		Invalid []struct {
			Provider string            `json:"provider"`
			Headers  map[string]string `json:"headers"`
			Reason   string            `json:"reason"`
		} `json:"invalid"`
	} `json:"header_cases"`
}

func loadProviderCatalog(t *testing.T) providerCatalogFile {
	t.Helper()
	raw, err := os.ReadFile("../../../contracts/providers/providers.json")
	if err != nil {
		t.Fatal(err)
	}
	var cat providerCatalogFile
	if err := json.Unmarshal(raw, &cat); err != nil {
		t.Fatal(err)
	}
	return cat
}

func makeSnapshotWithDeployment(t *testing.T, dep map[string]any) []byte {
	t.Helper()
	doc := map[string]any{
		"schema_version": 1,
		"version":        1,
		"issued_at":      "2026-12-30T00:00:00Z",
		"keys":           []any{},
		"limits":         []any{},
		"tenants":        []any{},
		"aliases":        []any{},
		"deployments":    []any{dep},
	}
	raw, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func baseDeployment(providerName, baseURL string) map[string]any {
	cred := "provider_key"
	if providerName == "fake" || providerName == "openai_compatible" {
		cred = ""
	}
	return map[string]any{
		"id":             "d_test",
		"provider":       providerName,
		"region":         "us",
		"base_url":       baseURL,
		"upstream_model": "model-1",
		"credential_ref": cred,
		"retention":      "zero",
		"context_tokens": 4096,
		"capabilities":   []string{"tools"},
		"price": map[string]any{
			"version":                   1,
			"input_micro_usd_per_mtok":  0,
			"output_micro_usd_per_mtok": 0,
		},
	}
}

func TestProviderCatalogVectors(t *testing.T) {
	cat := loadProviderCatalog(t)
	allOpts := Options{
		AllowInsecureFake:  true,
		AllowInsecureLocal: true,
		AllowedHosts:       []string{"api.openai.com", "api.anthropic.com", "127.0.0.1:9090", "openrouter.ai", "api.groq.com", "api.deepseek.com", "generativelanguage.googleapis.com", "127.0.0.1:11434"},
	}

	t.Run("catalog matches impossible capabilities", func(t *testing.T) {
		for _, p := range cat.Providers {
			spec, ok := providers[p.Name]
			if !ok {
				t.Fatalf("missing provider spec for %q", p.Name)
			}
			if spec.allowPath != p.AllowPath {
				t.Errorf("%s allowPath=%v, want %v", p.Name, spec.allowPath, p.AllowPath)
			}
			if spec.allowHTTPLocal != p.AllowHTTPLocal {
				t.Errorf("%s allowHTTPLocal=%v, want %v", p.Name, spec.allowHTTPLocal, p.AllowHTTPLocal)
			}
			if spec.credentialRequired != p.CredentialRequired {
				t.Errorf("%s credentialRequired=%v, want %v", p.Name, spec.credentialRequired, p.CredentialRequired)
			}
			if !slices.Equal(spec.disallowed, p.DisallowedCapabilities) && (len(spec.disallowed) > 0 || len(p.DisallowedCapabilities) > 0) {
				t.Errorf("%s disallowed=%v, want %v", p.Name, spec.disallowed, p.DisallowedCapabilities)
			}
			if !slices.Equal(spec.allowedHeaders, p.AllowedHeaders) && (len(spec.allowedHeaders) > 0 || len(p.AllowedHeaders) > 0) {
				t.Errorf("%s allowedHeaders=%v, want %v", p.Name, spec.allowedHeaders, p.AllowedHeaders)
			}
		}
	})

	t.Run("valid url cases", func(t *testing.T) {
		for _, tc := range cat.URLCases.Valid {
			raw := makeSnapshotWithDeployment(t, baseDeployment(tc.Provider, tc.BaseURL))
			snap, err := Parse(raw, allOpts)
			if err != nil {
				t.Errorf("valid case (%s, %s) rejected: %v", tc.Provider, tc.BaseURL, err)
				continue
			}
			if snap.Deployments[0].Blocked != "" {
				t.Errorf("valid case (%s, %s) unexpectedly blocked: %s", tc.Provider, tc.BaseURL, snap.Deployments[0].Blocked)
			}
		}
	})

	t.Run("invalid url cases", func(t *testing.T) {
		for _, tc := range cat.URLCases.Invalid {
			raw := makeSnapshotWithDeployment(t, baseDeployment(tc.Provider, tc.BaseURL))
			if _, err := Parse(raw, allOpts); err == nil {
				t.Errorf("invalid case (%s, %s) accepted; reason: %s", tc.Provider, tc.BaseURL, tc.Reason)
			}
		}
	})

	t.Run("valid header cases", func(t *testing.T) {
		for _, tc := range cat.HeaderCases.Valid {
			dep := baseDeployment(tc.Provider, "https://openrouter.ai/api/v1")
			dep["headers"] = tc.Headers
			raw := makeSnapshotWithDeployment(t, dep)
			if _, err := Parse(raw, allOpts); err != nil {
				t.Errorf("valid header case (%s, %v) rejected: %v", tc.Provider, tc.Headers, err)
			}
		}
	})

	t.Run("invalid header cases", func(t *testing.T) {
		for _, tc := range cat.HeaderCases.Invalid {
			url := "https://openrouter.ai/api/v1"
			if tc.Provider == "openai" {
				url = "https://api.openai.com"
			}
			dep := baseDeployment(tc.Provider, url)
			dep["headers"] = tc.Headers
			raw := makeSnapshotWithDeployment(t, dep)
			if _, err := Parse(raw, allOpts); err == nil {
				t.Errorf("invalid header case (%s, %v) accepted; reason: %s", tc.Provider, tc.Headers, tc.Reason)
			}
		}
	})
}

func TestAllowInsecureLocalAndPausedDeployment(t *testing.T) {
	t.Run("http openai_compatible blocked when AllowInsecureLocal is false", func(t *testing.T) {
		raw := makeSnapshotWithDeployment(t, baseDeployment("openai_compatible", "http://127.0.0.1:11434/v1"))
		snap, err := Parse(raw, Options{
			AllowedHosts:       []string{"127.0.0.1:11434"},
			AllowInsecureLocal: false,
		})
		if err != nil {
			t.Fatalf("Parse failed: %v", err)
		}
		if snap.Deployments[0].Blocked == "" {
			t.Fatal("expected local http deployment to be blocked when AllowInsecureLocal=false")
		}
	})

	t.Run("http openai_compatible allowed when AllowInsecureLocal is true", func(t *testing.T) {
		raw := makeSnapshotWithDeployment(t, baseDeployment("openai_compatible", "http://127.0.0.1:11434/v1"))
		snap, err := Parse(raw, Options{
			AllowedHosts:       []string{"127.0.0.1:11434"},
			AllowInsecureLocal: true,
		})
		if err != nil {
			t.Fatalf("Parse failed: %v", err)
		}
		if snap.Deployments[0].Blocked != "" {
			t.Fatalf("expected unblocked, got %q", snap.Deployments[0].Blocked)
		}
		if snap.Deployments[0].NeedsCredential() {
			t.Fatal("expected NeedsCredential=false for openai_compatible with empty credential_ref")
		}
	})

	t.Run("enabled false pauses deployment", func(t *testing.T) {
		dep := baseDeployment("openrouter", "https://openrouter.ai/api/v1")
		dep["enabled"] = false
		raw := makeSnapshotWithDeployment(t, dep)
		snap, err := Parse(raw, Options{AllowedHosts: []string{"openrouter.ai"}})
		if err != nil {
			t.Fatalf("Parse failed: %v", err)
		}
		d := snap.Deployments[0]
		if d.IsEnabled() {
			t.Fatal("expected IsEnabled() == false")
		}
		if d.Blocked != "deployment is paused" {
			t.Fatalf("Blocked = %q, want %q", d.Blocked, "deployment is paused")
		}
	})

	t.Run("credential required for openrouter and gemini", func(t *testing.T) {
		for _, tc := range []struct{ prov, url string }{
			{"openrouter", "https://openrouter.ai/api/v1"},
			{"gemini", "https://generativelanguage.googleapis.com/v1beta"},
		} {
			dep := baseDeployment(tc.prov, tc.url)
			dep["credential_ref"] = ""
			raw := makeSnapshotWithDeployment(t, dep)
			if _, err := Parse(raw, Options{AllowedHosts: []string{"openrouter.ai", "generativelanguage.googleapis.com"}}); err == nil {
				t.Errorf("expected %s with empty credential_ref to be rejected", tc.prov)
			}
		}
	})
}
