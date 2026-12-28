package main

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseDatasetValid(t *testing.T) {
	raw := []byte(`{
		"name": "support-golden",
		"model": "chat",
		"prompt": { "id": "prm_123", "environment": "staging" },
		"cases": [
			{
				"id": "greeting-1",
				"messages": [{ "role": "user", "content": "Hi" }],
				"variables": { "customer": "Ada" },
				"tools": [{ "type": "function", "function": { "name": "get_weather", "parameters": { "type": "object" } } }],
				"checks": {
					"exact": "Hello Ada",
					"contains": ["Hello", "Ada"],
					"not_contains": ["error"],
					"json_schema": { "type": "object", "required": ["answer"] },
					"tool_call": { "name": "get_weather", "arguments": { "city": "Hanoi" } },
					"max_latency_ms": 2000,
					"finish_reason": "stop"
				}
			},
			{
				"id": "prompt-only-2",
				"checks": {
					"contains": ["Welcome"]
				}
			}
		]
	}`)

	ds, err := ParseDataset(raw)
	if err != nil {
		t.Fatalf("ParseDataset() unexpected error: %v", err)
	}

	wantSum := sha256.Sum256(raw)
	wantHash := hex.EncodeToString(wantSum[:])
	if ds.SHA256 != wantHash {
		t.Errorf("SHA256 = %q, want %q", ds.SHA256, wantHash)
	}
	if ds.Name != "support-golden" {
		t.Errorf("Name = %q, want %q", ds.Name, "support-golden")
	}
	if ds.Model != "chat" {
		t.Errorf("Model = %q, want %q", ds.Model, "chat")
	}
	if ds.Prompt == nil || ds.Prompt.ID != "prm_123" || ds.Prompt.Environment != "staging" {
		t.Fatalf("Prompt = %+v, want id=prm_123 env=staging", ds.Prompt)
	}
	if len(ds.Cases) != 2 {
		t.Fatalf("len(Cases) = %d, want 2", len(ds.Cases))
	}
	if ds.CompiledSchemas["greeting-1"] == nil {
		t.Errorf("expected compiled json_schema for greeting-1")
	}
	if ds.CompiledSchemas["prompt-only-2"] != nil {
		t.Errorf("expected nil compiled schema for prompt-only-2")
	}
}

func TestLoadDatasetHashesExactFileBytes(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "ds.json")
	content := []byte("{\n  \"name\": \"basic\",\n  \"model\": \"chat\",\n  \"cases\": [{\"id\": \"c1\", \"messages\": [{\"role\": \"user\", \"content\": \"hi\"}], \"checks\": {}}]\n}\n")
	if err := os.WriteFile(path, content, 0o600); err != nil {
		t.Fatalf("write file: %v", err)
	}

	ds, err := LoadDataset(path)
	if err != nil {
		t.Fatalf("LoadDataset() error: %v", err)
	}
	sum := sha256.Sum256(content)
	if ds.SHA256 != hex.EncodeToString(sum[:]) {
		t.Errorf("SHA256 = %q, want %q", ds.SHA256, hex.EncodeToString(sum[:]))
	}
}

func TestParseDatasetValidationErrors(t *testing.T) {
	tests := []struct {
		name    string
		json    string
		wantErr string
	}{
		{
			name:    "invalid json",
			json:    `{not-json`,
			wantErr: "parse dataset",
		},
		{
			name:    "unknown field",
			json:    `{"name":"a","model":"chat","typo":1,"cases":[{"id":"c1","messages":[{"role":"user","content":"hi"}],"checks":{}}]}`,
			wantErr: "parse dataset",
		},
		{
			name:    "empty name",
			json:    `{"name":"  ","model":"chat","cases":[{"id":"c1","messages":[{"role":"user","content":"hi"}],"checks":{}}]}`,
			wantErr: "name",
		},
		{
			name:    "empty model",
			json:    `{"name":"a","model":"","cases":[{"id":"c1","messages":[{"role":"user","content":"hi"}],"checks":{}}]}`,
			wantErr: "model",
		},
		{
			name:    "empty cases",
			json:    `{"name":"a","model":"chat","cases":[]}`,
			wantErr: "cases",
		},
		{
			name:    "empty case id",
			json:    `{"name":"a","model":"chat","cases":[{"id":" ","messages":[{"role":"user","content":"hi"}],"checks":{}}]}`,
			wantErr: "id",
		},
		{
			name:    "duplicate case id",
			json:    `{"name":"a","model":"chat","cases":[{"id":"c1","messages":[{"role":"user","content":"hi"}],"checks":{}},{"id":"c1","messages":[{"role":"user","content":"bye"}],"checks":{}}]}`,
			wantErr: "duplicate",
		},
		{
			name:    "prompt with empty id",
			json:    `{"name":"a","model":"chat","prompt":{"id":""},"cases":[{"id":"c1","checks":{}}]}`,
			wantErr: "prompt.id",
		},
		{
			name:    "messages missing when prompt is not set",
			json:    `{"name":"a","model":"chat","cases":[{"id":"c1","checks":{}}]}`,
			wantErr: "messages",
		},
		{
			name:    "variables set without prompt",
			json:    `{"name":"a","model":"chat","cases":[{"id":"c1","messages":[{"role":"user","content":"hi"}],"variables":{"k":"v"},"checks":{}}]}`,
			wantErr: "variables",
		},
		{
			name:    "invalid json_schema syntax",
			json:    `{"name":"a","model":"chat","cases":[{"id":"c1","messages":[{"role":"user","content":"hi"}],"checks":{"json_schema":{"type":123}}}]}`,
			wantErr: "json_schema",
		},
		{
			name:    "tool_call missing name",
			json:    `{"name":"a","model":"chat","cases":[{"id":"c1","messages":[{"role":"user","content":"hi"}],"checks":{"tool_call":{"name":""}}}]}`,
			wantErr: "tool_call.name",
		},
		{
			name:    "negative max_latency_ms",
			json:    `{"name":"a","model":"chat","cases":[{"id":"c1","messages":[{"role":"user","content":"hi"}],"checks":{"max_latency_ms":-1}}]}`,
			wantErr: "max_latency_ms",
		},
		{
			name:    "name with leading or trailing whitespace",
			json:    `{"name":" support-golden ","model":"chat","cases":[{"id":"c1","messages":[{"role":"user","content":"hi"}],"checks":{}}]}`,
			wantErr: "whitespace",
		},
		{
			name:    "model with leading or trailing whitespace",
			json:    `{"name":"a","model":" chat","cases":[{"id":"c1","messages":[{"role":"user","content":"hi"}],"checks":{}}]}`,
			wantErr: "whitespace",
		},
		{
			name:    "prompt.id with leading or trailing whitespace",
			json:    `{"name":"a","model":"chat","prompt":{"id":"support-reply "},"cases":[{"id":"c1","checks":{}}]}`,
			wantErr: "whitespace",
		},
		{
			name:    "case id with leading or trailing whitespace",
			json:    `{"name":"a","model":"chat","cases":[{"id":" c1","messages":[{"role":"user","content":"hi"}],"checks":{}}]}`,
			wantErr: "whitespace",
		},
		{
			name:    "invalid prompt.environment",
			json:    `{"name":"a","model":"chat","prompt":{"id":"support-reply","environment":"canary"},"cases":[{"id":"c1","checks":{}}]}`,
			wantErr: "prompt.environment",
		},
		{
			name:    "prompt.environment with whitespace",
			json:    `{"name":"a","model":"chat","prompt":{"id":"support-reply","environment":" staging "},"cases":[{"id":"c1","checks":{}}]}`,
			wantErr: "prompt.environment",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ParseDataset([]byte(tc.json))
			if err == nil {
				t.Fatalf("expected error containing %q, got nil", tc.wantErr)
			}
			if !strings.Contains(strings.ToLower(err.Error()), strings.ToLower(tc.wantErr)) {
				t.Errorf("error = %q, want substring %q", err.Error(), tc.wantErr)
			}
		})
	}
}

func TestParseDatasetValidPromptEnvironments(t *testing.T) {
	for _, env := range []string{"", "development", "staging", "production"} {
		t.Run("env_"+env, func(t *testing.T) {
			raw := `{"name":"a","model":"chat","prompt":{"id":"support-reply","environment":"` + env + `"},"cases":[{"id":"c1","checks":{}}]}`
			if _, err := ParseDataset([]byte(raw)); err != nil {
				t.Fatalf("ParseDataset(env=%q) unexpected error: %v", env, err)
			}
		})
	}
}
