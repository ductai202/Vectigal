package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func writeTempFile(t *testing.T, dir, name, content string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
		t.Fatalf("write %s: %v", name, err)
	}
	return p
}

func TestCompareBaseline(t *testing.T) {
	hash := strings.Repeat("a", 64)
	base := &Result{
		SchemaVersion: 1,
		TestSetSHA256: hash,
		Cases: []CaseResult{
			{ID: "c1", Status: "passed"},
			{ID: "c2", Status: "passed"},
			{ID: "c3", Status: "failed"},
			{ID: "c4", Status: "passed"},
		},
	}

	t.Run("detects failed and error regressions separately", func(t *testing.T) {
		cur := &Result{
			SchemaVersion: 1,
			TestSetSHA256: hash,
			Cases: []CaseResult{
				{ID: "c1", Status: "failed"},
				{ID: "c2", Status: "error"},
				{ID: "c3", Status: "passed"},
				{ID: "c4", Status: "passed"},
			},
		}
		cmp, err := CompareBaseline(base, cur)
		if err != nil {
			t.Fatalf("CompareBaseline: %v", err)
		}
		if !cmp.HasRegressions() {
			t.Fatalf("expected regressions")
		}
		if len(cmp.RegressedToFailed) != 1 || cmp.RegressedToFailed[0] != "c1" {
			t.Errorf("RegressedToFailed = %v, want [c1]", cmp.RegressedToFailed)
		}
		if len(cmp.RegressedToError) != 1 || cmp.RegressedToError[0] != "c2" {
			t.Errorf("RegressedToError = %v, want [c2]", cmp.RegressedToError)
		}
		if len(cmp.Improved) != 1 || cmp.Improved[0] != "c3" {
			t.Errorf("Improved = %v, want [c3]", cmp.Improved)
		}
	})

	t.Run("refuses mismatched hash", func(t *testing.T) {
		cur := &Result{SchemaVersion: 1, TestSetSHA256: strings.Repeat("b", 64)}
		_, err := CompareBaseline(base, cur)
		if err == nil || !strings.Contains(err.Error(), "test_set_sha256") {
			t.Errorf("expected test_set_sha256 mismatch error, got %v", err)
		}
	})
}

func TestCLIEndToEndOutUploadBaselineAndSecretHygiene(t *testing.T) {
	dir := t.TempDir()
	apiKey := "tg_live_secret_api_key_xyz"
	oidcToken := "eyJhbGciOiJSUzI1NiJ9.secret_oidc_token.sig"

	dsJSON := `{
		"name": "golden",
		"model": "chat",
		"cases": [
			{ "id": "c1", "messages": [{"role":"user","content":"hello"}], "checks": { "exact": "world" } }
		]
	}`
	dsPath := writeTempFile(t, dir, "dataset.json", dsJSON)
	keyPath := writeTempFile(t, dir, "key.txt", "  "+apiKey+"\n")
	tokenPath := writeTempFile(t, dir, "token.txt", oidcToken+"\r\n")
	outPath := filepath.Join(dir, "result.json")

	answer := "world"
	var gwHits atomic.Int32
	gw := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		gwHits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Request-Id", "req_cli_1")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"` + answer + `"},"finish_reason":"stop"}]}`))
	}))
	defer gw.Close()

	var uploadedAuth string
	var uploadedBody []byte
	uploadStatus := http.StatusCreated
	cp := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		uploadedAuth = r.Header.Get("Authorization")
		uploadedBody, _ = io.ReadAll(r.Body)
		w.WriteHeader(uploadStatus)
	}))
	defer cp.Close()

	// 1. Run with --key-file, --out, --upload, --token-file -> exit 0
	var stdout, stderr bytes.Buffer
	code := runCLI(context.Background(), []string{
		"--dataset", dsPath,
		"--gateway", gw.URL,
		"--key-file", keyPath,
		"--out", outPath,
		"--upload", cp.URL + "/admin/v1/tenants/t1/projects/p1/evaluations",
		"--token-file", tokenPath,
	}, func(string) string { return "" }, &stdout, &stderr)
	if code != 0 {
		t.Fatalf("runCLI exit=%d, stderr=%s", code, stderr.String())
	}
	if uploadedAuth != "Bearer "+oidcToken {
		t.Errorf("upload Authorization = %q, want Bearer <token>", uploadedAuth)
	}
	saved, err := os.ReadFile(outPath)
	if err != nil {
		t.Fatalf("read outPath: %v", err)
	}
	if !bytes.Equal(saved, uploadedBody) {
		t.Errorf("uploaded payload differed from saved file")
	}

	// 2. Now degrade answer and run with --baseline outPath -> must exit non-zero
	answer = "wrong"
	stdout.Reset()
	stderr.Reset()
	code = runCLI(context.Background(), []string{
		"--dataset", dsPath,
		"--gateway", gw.URL,
		"--key-env", "MY_KEY",
		"--baseline", outPath,
	}, func(k string) string {
		if k == "MY_KEY" {
			return apiKey
		}
		return ""
	}, &stdout, &stderr)
	if code == 0 {
		t.Fatalf("expected non-zero exit code on regression")
	}
	// Without --out, stdout must still be valid result JSON
	var parsed Result
	if err := json.Unmarshal(stdout.Bytes(), &parsed); err != nil {
		t.Errorf("stdout is not valid Result JSON: %v\nstdout=%s", err, stdout.String())
	}

	// 3. Mismatched baseline hash must fail BEFORE sending any gateway request
	badBasePath := writeTempFile(t, dir, "bad-base.json", `{"schema_version":1,"test_set_sha256":"`+strings.Repeat("0", 64)+`","cases":[]}`)
	hitsBefore := gwHits.Load()
	stdout.Reset()
	stderr.Reset()
	code = runCLI(context.Background(), []string{
		"--dataset", dsPath,
		"--gateway", gw.URL,
		"--key-file", keyPath,
		"--baseline", badBasePath,
	}, func(string) string { return "" }, &stdout, &stderr)
	if code == 0 {
		t.Fatalf("expected non-zero exit on baseline hash mismatch")
	}
	if gwHits.Load() != hitsBefore {
		t.Errorf("gateway should not have been called on baseline hash mismatch")
	}

	// 4. Upload failure must return non-zero and never leak token
	uploadStatus = http.StatusUnauthorized
	stdout.Reset()
	stderr.Reset()
	code = runCLI(context.Background(), []string{
		"--dataset", dsPath,
		"--gateway", gw.URL,
		"--key-file", keyPath,
		"--upload", cp.URL + "/upload",
		"--token-file", tokenPath,
	}, func(string) string { return "" }, &stdout, &stderr)
	if code == 0 {
		t.Fatalf("expected non-zero exit on upload 401")
	}
	for _, secret := range []string{apiKey, oidcToken} {
		if strings.Contains(stdout.String(), secret) || strings.Contains(stderr.String(), secret) {
			t.Errorf("secret %q leaked in CLI output", secret)
		}
	}

	// 5. Direct --key flag must be rejected
	stdout.Reset()
	stderr.Reset()
	code = runCLI(context.Background(), []string{
		"--dataset", dsPath,
		"--gateway", gw.URL,
		"--key", apiKey,
	}, func(string) string { return "" }, &stdout, &stderr)
	if code == 0 {
		t.Fatalf("expected non-zero exit when passing forbidden --key flag")
	}

	// 6. Unreadable baseline file fails fast before calling gateway
	hitsBefore = gwHits.Load()
	stdout.Reset()
	stderr.Reset()
	code = runCLI(context.Background(), []string{
		"--dataset", dsPath,
		"--gateway", gw.URL,
		"--key-file", keyPath,
		"--baseline", filepath.Join(dir, "does-not-exist.json"),
	}, func(string) string { return "" }, &stdout, &stderr)
	if code == 0 {
		t.Fatalf("expected non-zero exit on unreadable baseline file")
	}
	if gwHits.Load() != hitsBefore {
		t.Errorf("gateway should not have been called when baseline file is unreadable")
	}

	// 7. Missing upload token fails fast before calling gateway
	hitsBefore = gwHits.Load()
	stdout.Reset()
	stderr.Reset()
	code = runCLI(context.Background(), []string{
		"--dataset", dsPath,
		"--gateway", gw.URL,
		"--key-file", keyPath,
		"--upload", cp.URL + "/upload",
	}, func(string) string { return "" }, &stdout, &stderr)
	if code == 0 {
		t.Fatalf("expected non-zero exit when upload token is missing")
	}
	if gwHits.Load() != hitsBefore {
		t.Errorf("gateway should not have been called when upload token is missing")
	}

	// 8. Verify exact wire JSON schema keys on saved result file
	var rawMap map[string]any
	if err := json.Unmarshal(saved, &rawMap); err != nil {
		t.Fatalf("unmarshal saved json: %v", err)
	}
	for _, key := range []string{
		"schema_version", "test_set_name", "test_set_sha256", "model",
		"prompt_id", "prompt_environment", "prompt_version", "repeat",
		"incomplete", "stop_reason", "started_at", "finished_at", "cases",
	} {
		if _, ok := rawMap[key]; !ok {
			t.Errorf("result JSON missing required key %q", key)
		}
	}
}
