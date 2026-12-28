// Command tollgate-eval runs golden evaluation datasets against a Tollgate AI gateway.
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

// Dataset describes an evaluation test set loaded from JSON.
type Dataset struct {
	Name   string         `json:"name"`
	Model  string         `json:"model"`
	Prompt *DatasetPrompt `json:"prompt,omitempty"`
	Cases  []Case         `json:"cases"`
}

// DatasetPrompt identifies an optional gateway-managed prompt for all cases.
type DatasetPrompt struct {
	ID          string `json:"id"`
	Environment string `json:"environment,omitempty"`
	RolloutKey  string `json:"rollout_key,omitempty"`
}

// Case is a single evaluation test case.
type Case struct {
	ID         string            `json:"id"`
	Messages   []json.RawMessage `json:"messages,omitempty"`
	Variables  map[string]string `json:"variables,omitempty"`
	RolloutKey string            `json:"rollout_key,omitempty"`
	Tools      []json.RawMessage `json:"tools,omitempty"`
	Checks     Checks            `json:"checks"`
}

// Checks holds the deterministic checks evaluated on a case response.
type Checks struct {
	Exact        *string         `json:"exact,omitempty"`
	Contains     []string        `json:"contains,omitempty"`
	NotContains  []string        `json:"not_contains,omitempty"`
	JSONSchema   json.RawMessage `json:"json_schema,omitempty"`
	ToolCall     *ToolCallCheck  `json:"tool_call,omitempty"`
	MaxLatencyMs *int64          `json:"max_latency_ms,omitempty"`
	FinishReason *string         `json:"finish_reason,omitempty"`
}

// ToolCallCheck verifies that the assistant invoked a specific function tool.
type ToolCallCheck struct {
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments,omitempty"`
}

// LoadedDataset is a validated dataset paired with its exact file SHA-256 and compiled schemas.
type LoadedDataset struct {
	Dataset
	SHA256          string
	CompiledSchemas map[string]*jsonschema.Schema
}

// LoadDataset reads, hashes, parses, and validates a dataset JSON file.
func LoadDataset(path string) (*LoadedDataset, error) {
	raw, err := os.ReadFile(filepath.Clean(path))
	if err != nil {
		return nil, fmt.Errorf("read dataset: %w", err)
	}
	return ParseDataset(raw)
}

// ParseDataset hashes raw bytes, parses JSON strictly, and validates all cases and schemas.
func ParseDataset(raw []byte) (*LoadedDataset, error) {
	sum := sha256.Sum256(raw)

	var ds Dataset
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&ds); err != nil {
		return nil, fmt.Errorf("parse dataset: %w", err)
	}
	if err := ensureEOF(dec); err != nil {
		return nil, fmt.Errorf("parse dataset: %w", err)
	}

	if err := validateTrimmedRequired("dataset name", ds.Name); err != nil {
		return nil, err
	}
	if err := validateTrimmedRequired("dataset model", ds.Model); err != nil {
		return nil, err
	}
	if ds.Prompt != nil {
		if err := validateTrimmedRequired("dataset prompt.id", ds.Prompt.ID); err != nil {
			return nil, err
		}
		switch ds.Prompt.Environment {
		case "", "development", "staging", "production":
		default:
			return nil, fmt.Errorf("dataset prompt.environment must be development, staging, or production, got %q", ds.Prompt.Environment)
		}
	}
	if len(ds.Cases) == 0 {
		return nil, errors.New("dataset cases must not be empty")
	}

	seen := make(map[string]struct{}, len(ds.Cases))
	compiled := make(map[string]*jsonschema.Schema)

	for i, c := range ds.Cases {
		if err := validateTrimmedRequired(fmt.Sprintf("case %d: id", i), c.ID); err != nil {
			return nil, err
		}
		if _, dup := seen[c.ID]; dup {
			return nil, fmt.Errorf("case %q: duplicate case id", c.ID)
		}
		seen[c.ID] = struct{}{}

		if ds.Prompt == nil && len(c.Messages) == 0 {
			return nil, fmt.Errorf("case %q: messages is required when prompt is not set", c.ID)
		}
		if ds.Prompt == nil && len(c.Variables) > 0 {
			return nil, fmt.Errorf("case %q: variables require a prompt", c.ID)
		}
		if c.Checks.MaxLatencyMs != nil && *c.Checks.MaxLatencyMs < 0 {
			return nil, fmt.Errorf("case %q: max_latency_ms must be >= 0", c.ID)
		}
		if c.Checks.ToolCall != nil {
			if strings.TrimSpace(c.Checks.ToolCall.Name) == "" {
				return nil, fmt.Errorf("case %q: tool_call.name must not be empty", c.ID)
			}
			if hasJSONValue(c.Checks.ToolCall.Arguments) && !json.Valid(c.Checks.ToolCall.Arguments) {
				return nil, fmt.Errorf("case %q: tool_call.arguments must be valid JSON", c.ID)
			}
		}
		if hasJSONValue(c.Checks.JSONSchema) {
			schema, err := compileJSONSchema(c.Checks.JSONSchema)
			if err != nil {
				return nil, fmt.Errorf("case %q: invalid json_schema: %w", c.ID, err)
			}
			compiled[c.ID] = schema
		}
	}

	return &LoadedDataset{
		Dataset:         ds,
		SHA256:          hex.EncodeToString(sum[:]),
		CompiledSchemas: compiled,
	}, nil
}

func validateTrimmedRequired(field, value string) error {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return fmt.Errorf("%s must not be empty", field)
	}
	if trimmed != value {
		return fmt.Errorf("%s must not have leading or trailing whitespace", field)
	}
	return nil
}

func ensureEOF(dec *json.Decoder) error {
	var extra any
	if err := dec.Decode(&extra); err != nil {
		if errors.Is(err, io.EOF) {
			return nil
		}
		return err
	}
	return errors.New("unexpected trailing JSON content")
}

func hasJSONValue(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) > 0 && !bytes.Equal(trimmed, []byte("null"))
}

func compileJSONSchema(raw json.RawMessage) (*jsonschema.Schema, error) {
	if !json.Valid(raw) {
		return nil, errors.New("malformed JSON")
	}
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	compiler := jsonschema.NewCompiler()
	const resourceURL = "mem://case-schema.json"
	if err := compiler.AddResource(resourceURL, doc); err != nil {
		return nil, err
	}
	return compiler.Compile(resourceURL)
}
