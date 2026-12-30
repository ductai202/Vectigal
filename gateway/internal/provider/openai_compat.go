package provider

import (
	"encoding/json/v2"
	"net/http"
	"slices"

	"github.com/ductai202/tollgate-ai/gateway/internal/api"
	"github.com/ductai202/tollgate-ai/gateway/internal/sse"
)

// openAICompat speaks the OpenAI Chat Completions protocol for OpenAI, fake,
// OpenRouter, and OpenAI-compatible providers.
type openAICompat struct {
	name          string
	hasPath       bool
	allow402Funds bool
}

func (a openAICompat) chatPath() string {
	if (a.name == "openrouter" || a.name == "openai_compatible") && a.hasPath {
		return "/chat/completions"
	}
	return "/v1/chat/completions"
}

func (a openAICompat) Encode(request *api.ChatRequest, model string, defaultMaxOutput int64) (*Call, *api.Error) {
	body, err := json.Marshal(request.Upstream(model, defaultMaxOutput))
	if err != nil {
		return nil, api.Invalid("", "The request cannot be encoded.")
	}
	return &Call{Path: a.chatPath(), Header: http.Header{}, Body: body}, nil
}

func (openAICompat) Authorize(header http.Header, credential string) {
	if credential == "" {
		return
	}
	header.Set("Authorization", "Bearer "+credential)
}

func (openAICompat) Decode(raw []byte) (*api.Completion, error) {
	var completion api.Completion
	if err := json.Unmarshal(raw, &completion); err != nil {
		return nil, err
	}
	if len(completion.Choices) != 1 || completion.Choices[0].FinishReason == nil {
		return nil, errUnfinished
	}
	return &completion, nil
}

// spendingCodes are documented at developers.openai.com/api/docs/guides/error-codes.
var spendingCodes = []string{
	"insufficient_quota", "credit_balance_exhausted", "organization_spend_limit_exceeded",
	"project_spend_limit_exceeded", "api_key_spend_limit_exceeded", "organization_usage_limit_exceeded",
}

// Failure classifies error responses without leaking provider error messages.
func (a openAICompat) Failure(status int, body []byte) Failure {
	outOfFunds402 := a.allow402Funds && status == http.StatusPaymentRequired
	var answer struct {
		Error providerError `json:"error"`
	}
	if json.Unmarshal(body, &answer) != nil {
		return Failure{OutOfFunds: outOfFunds402}
	}
	var code string
	_ = json.Unmarshal(answer.Error.Code, &code)
	return Failure{
		Kind: answer.Error.kind(),
		OutOfFunds: outOfFunds402 ||
			(status == http.StatusTooManyRequests && (answer.Error.Type == "insufficient_quota" || slices.Contains(spendingCodes, code))),
	}
}

func (a openAICompat) RequestID(header http.Header) string {
	if id := safeID(header.Get("X-Request-Id")); id != "" {
		return id
	}
	if a.name == "openrouter" {
		if id := safeID(header.Get("X-Openrouter-Id")); id != "" {
			return id
		}
		if id := safeID(header.Get("Openrouter-Request-Id")); id != "" {
			return id
		}
	}
	return ""
}

func (openAICompat) NewStream() Stream { return &openAIStream{} }

type openAIStream struct{ finished bool }

func (s *openAIStream) Translate(event sse.Event) ([]api.Chunk, bool, error) {
	if string(event.Data) == "[DONE]" {
		if !s.finished {
			return nil, false, errUnfinished
		}
		return nil, true, nil
	}
	var chunk api.Chunk
	if err := json.Unmarshal(event.Data, &chunk); err != nil {
		return nil, false, err
	}
	if chunk.Error != nil && chunk.Error.Kind() != 'n' {
		var reported providerError
		_ = json.Unmarshal(chunk.Error, &reported) // the error counts, even in another form
		return nil, false, &ReportedError{reported.kind()}
	}
	for _, choice := range chunk.Choices {
		s.finished = s.finished || choice.FinishReason != nil
	}
	return []api.Chunk{chunk}, false, nil
}
