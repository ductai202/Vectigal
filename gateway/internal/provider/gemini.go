package provider

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/ductai202/tollgate-ai/gateway/internal/api"
	"github.com/ductai202/tollgate-ai/gateway/internal/sse"
)

// gemini translates between OpenAI Chat Completions and Google's native Gemini API.
type gemini struct {
	hasPath bool
}

type geminiRequest struct {
	SystemInstruction *geminiContent    `json:"systemInstruction,omitzero"`
	Contents          []geminiContent   `json:"contents"`
	Tools             []geminiTool      `json:"tools,omitzero"`
	ToolConfig        *geminiToolConfig `json:"toolConfig,omitzero"`
	GenerationConfig  *geminiGenConfig  `json:"generationConfig,omitzero"`
}

type geminiContent struct {
	Role  string       `json:"role,omitzero"`
	Parts []geminiPart `json:"parts"`
}

type geminiPart struct {
	Text             string                  `json:"text,omitzero"`
	FunctionCall     *geminiFunctionCall     `json:"functionCall,omitzero"`
	FunctionResponse *geminiFunctionResponse `json:"functionResponse,omitzero"`
}

type geminiFunctionCall struct {
	Name string         `json:"name"`
	Args jsontext.Value `json:"args,omitzero"`
}

type geminiFunctionResponse struct {
	Name     string         `json:"name"`
	Response jsontext.Value `json:"response"`
}

type geminiTool struct {
	FunctionDeclarations []geminiFuncDecl `json:"functionDeclarations,omitzero"`
}

type geminiFuncDecl struct {
	Name        string         `json:"name"`
	Description string         `json:"description,omitzero"`
	Parameters  jsontext.Value `json:"parameters,omitzero"`
}

type geminiToolConfig struct {
	FunctionCallingConfig *geminiFuncCallingConfig `json:"functionCallingConfig,omitzero"`
}

type geminiFuncCallingConfig struct {
	Mode                 string   `json:"mode"`
	AllowedFunctionNames []string `json:"allowedFunctionNames,omitzero"`
}

type geminiGenConfig struct {
	MaxOutputTokens  int64          `json:"maxOutputTokens,omitzero"`
	Temperature      *float64       `json:"temperature,omitzero"`
	TopP             *float64       `json:"topP,omitzero"`
	Seed             *int64         `json:"seed,omitzero"`
	StopSequences    []string       `json:"stopSequences,omitzero"`
	ResponseMimeType string         `json:"responseMimeType,omitzero"`
	ResponseSchema   jsontext.Value `json:"responseSchema,omitzero"`
}

type geminiUsageMetadata struct {
	PromptTokenCount        *int64 `json:"promptTokenCount"`
	CandidatesTokenCount    *int64 `json:"candidatesTokenCount"`
	TotalTokenCount         *int64 `json:"totalTokenCount"`
	CachedContentTokenCount *int64 `json:"cachedContentTokenCount"`
}

func (u *geminiUsageMetadata) tokens() *api.Usage {
	if u == nil || (u.PromptTokenCount == nil && u.CandidatesTokenCount == nil) {
		return nil
	}
	var prompt, completion, cached int64
	if u.PromptTokenCount != nil {
		prompt = *u.PromptTokenCount
	}
	if u.CandidatesTokenCount != nil {
		completion = *u.CandidatesTokenCount
	}
	if u.CachedContentTokenCount != nil {
		cached = *u.CachedContentTokenCount
	}
	total := prompt + completion
	if u.TotalTokenCount != nil && *u.TotalTokenCount > 0 {
		total = *u.TotalTokenCount
	}
	usage := &api.Usage{
		PromptTokens:     &prompt,
		CompletionTokens: &completion,
		TotalTokens:      total,
	}
	if cached > 0 {
		usage.PromptTokensDetails = jsontext.Value(fmt.Sprintf(`{"cached_tokens":%d}`, cached))
	}
	return usage
}

func (g gemini) path(model string, stream bool) string {
	prefix := ""
	if !g.hasPath {
		prefix = "/v1beta"
	}
	if stream {
		return prefix + "/models/" + model + ":streamGenerateContent?alt=sse"
	}
	return prefix + "/models/" + model + ":generateContent"
}

func (g gemini) Encode(request *api.ChatRequest, model string, defaultMaxOutput int64) (*Call, *api.Error) {
	switch {
	case request.FrequencyPenalty != nil:
		return nil, api.Incapable("frequency_penalty")
	case request.PresencePenalty != nil:
		return nil, api.Incapable("presence_penalty")
	case request.ParallelToolCalls != nil:
		return nil, api.Incapable("parallel_tool_calls")
	case request.ReasoningEffort != "":
		return nil, api.Incapable("reasoning_effort")
	}

	out := geminiRequest{}
	toolNames := map[string]string{}
	var systemParts []geminiPart

	for i, msg := range request.Messages {
		switch msg.Role {
		case "system", "developer":
			if len(out.Contents) > 0 {
				return nil, api.Incapable("mid_conversation_system")
			}
			systemParts = append(systemParts, geminiTextParts(msg.Content)...)
		case "user":
			parts := geminiTextParts(msg.Content)
			if len(parts) == 0 {
				return nil, api.Invalid(fmt.Sprintf("messages.%d.content", i), "The content must not be empty.")
			}
			out.Contents = append(out.Contents, geminiContent{Role: "user", Parts: parts})
		case "assistant":
			parts := geminiTextParts(msg.Content)
			for j, tc := range msg.ToolCalls {
				args := jsontext.Value(tc.Function.Arguments)
				if len(args) == 0 {
					args = jsontext.Value(`{}`)
				}
				if !args.IsValid() || args.Kind() != '{' {
					return nil, api.Invalid(fmt.Sprintf("messages.%d.tool_calls.%d.function.arguments", i, j), "The arguments must be a JSON object.")
				}
				if tc.ID != "" {
					toolNames[tc.ID] = tc.Function.Name
				}
				parts = append(parts, geminiPart{FunctionCall: &geminiFunctionCall{Name: tc.Function.Name, Args: args}})
			}
			if len(parts) > 0 {
				out.Contents = append(out.Contents, geminiContent{Role: "model", Parts: parts})
			}
		case "tool":
			name := toolNames[msg.ToolCallID]
			if name == "" {
				name = "tool"
			}
			var sb strings.Builder
			for _, p := range geminiTextParts(msg.Content) {
				sb.WriteString(p.Text)
			}
			respText := sb.String()
			var respJSON jsontext.Value
			raw := jsontext.Value(respText)
			if raw.IsValid() && raw.Kind() == '{' {
				respJSON = raw
			} else {
				encoded, _ := json.Marshal(map[string]string{"result": respText})
				respJSON = encoded
			}
			part := geminiPart{FunctionResponse: &geminiFunctionResponse{Name: name, Response: respJSON}}
			if n := len(out.Contents); n > 0 && out.Contents[n-1].Role == "user" && len(out.Contents[n-1].Parts) > 0 && out.Contents[n-1].Parts[0].FunctionResponse != nil {
				out.Contents[n-1].Parts = append(out.Contents[n-1].Parts, part)
			} else {
				out.Contents = append(out.Contents, geminiContent{
					Role:  "user",
					Parts: []geminiPart{part},
				})
			}
		}
	}

	if len(systemParts) > 0 {
		out.SystemInstruction = &geminiContent{Parts: systemParts}
	}
	if len(out.Contents) == 0 {
		return nil, api.Invalid("messages", "At least one user message is required.")
	}

	if len(request.Tools) > 0 {
		decls := make([]geminiFuncDecl, 0, len(request.Tools))
		for _, t := range request.Tools {
			if t.Function.Strict != nil && *t.Function.Strict {
				return nil, api.Incapable("strict_tools")
			}
			decls = append(decls, geminiFuncDecl{
				Name:        t.Function.Name,
				Description: t.Function.Description,
				Parameters:  t.Function.Parameters,
			})
		}
		out.Tools = []geminiTool{{FunctionDeclarations: decls}}
	}

	if request.ToolChoice != nil {
		switch string(request.ToolChoice) {
		case `"none"`:
			out.ToolConfig = &geminiToolConfig{FunctionCallingConfig: &geminiFuncCallingConfig{Mode: "NONE"}}
		case `"auto"`:
			out.ToolConfig = &geminiToolConfig{FunctionCallingConfig: &geminiFuncCallingConfig{Mode: "AUTO"}}
		case `"required"`:
			out.ToolConfig = &geminiToolConfig{FunctionCallingConfig: &geminiFuncCallingConfig{Mode: "ANY"}}
		default:
			var named struct {
				Function struct {
					Name string `json:"name"`
				} `json:"function"`
			}
			if json.Unmarshal(request.ToolChoice, &named) == nil && named.Function.Name != "" {
				out.ToolConfig = &geminiToolConfig{FunctionCallingConfig: &geminiFuncCallingConfig{
					Mode:                 "ANY",
					AllowedFunctionNames: []string{named.Function.Name},
				}}
			}
		}
	}

	gc := geminiGenConfig{
		MaxOutputTokens: request.MaxOutput(defaultMaxOutput),
		Temperature:     request.Temperature,
		TopP:            request.TopP,
		Seed:            request.Seed,
	}
	if request.Stop != nil {
		var one string
		if json.Unmarshal(request.Stop, &one) == nil {
			gc.StopSequences = []string{one}
		} else if err := json.Unmarshal(request.Stop, &gc.StopSequences); err != nil {
			return nil, api.Invalid("stop", "The value must be a string or a list of strings.")
		}
	}
	if rf := request.ResponseFormat; rf != nil && rf.Type != "text" {
		switch rf.Type {
		case "json_object":
			gc.ResponseMimeType = "application/json"
		case "json_schema":
			var wrapper struct {
				Schema jsontext.Value `json:"schema"`
			}
			if err := json.Unmarshal(rf.JSONSchema, &wrapper); err != nil || wrapper.Schema.Kind() != '{' {
				return nil, api.Invalid("response_format.json_schema", "A schema object is required.")
			}
			gc.ResponseMimeType = "application/json"
			gc.ResponseSchema = wrapper.Schema
		default:
			return nil, api.Incapable("response_format")
		}
	}
	out.GenerationConfig = &gc

	body, err := json.Marshal(out)
	if err != nil {
		return nil, api.Invalid("", "The request cannot be encoded.")
	}
	return &Call{Path: g.path(model, request.Stream), Header: http.Header{}, Body: body}, nil
}

func geminiTextParts(content *api.Content) []geminiPart {
	if content == nil {
		return nil
	}
	parts := content.Parts
	if parts == nil {
		if content.Text == "" {
			return nil
		}
		return []geminiPart{{Text: content.Text}}
	}
	var out []geminiPart
	for _, p := range parts {
		if p.Text != "" {
			out = append(out, geminiPart{Text: p.Text})
		}
	}
	return out
}

func (gemini) Authorize(header http.Header, credential string) {
	if credential == "" {
		return
	}
	header.Set("x-goog-api-key", credential)
}

func geminiFinishReason(reason string, hasToolCalls bool) (string, error) {
	switch reason {
	case "STOP":
		if hasToolCalls {
			return "tool_calls", nil
		}
		return "stop", nil
	case "MAX_TOKENS":
		return "length", nil
	case "SAFETY", "RECITATION":
		return "content_filter", nil
	}
	return "", errUnfinished
}

type geminiResponse struct {
	Candidates []struct {
		Content      geminiContent `json:"content"`
		FinishReason string        `json:"finishReason"`
	} `json:"candidates"`
	UsageMetadata *geminiUsageMetadata `json:"usageMetadata"`
	Error         *struct {
		Status string `json:"status"`
		// Message intentionally omitted so it is never logged or leaked.
	} `json:"error"`
}

func (gemini) Decode(raw []byte) (*api.Completion, error) {
	var resp geminiResponse
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, err
	}
	if len(resp.Candidates) == 0 {
		return nil, errUnfinished
	}
	cand := resp.Candidates[0]
	var text strings.Builder
	var toolCalls []api.ToolCall
	for i, part := range cand.Content.Parts {
		if part.Text != "" {
			text.WriteString(part.Text)
		}
		if part.FunctionCall != nil {
			args := string(part.FunctionCall.Args)
			if args == "" {
				args = "{}"
			}
			toolCalls = append(toolCalls, api.ToolCall{
				ID:   fmt.Sprintf("call_%d", i+1),
				Type: "function",
				Function: api.ToolCallFunction{
					Name:      part.FunctionCall.Name,
					Arguments: args,
				},
			})
		}
	}
	finish, err := geminiFinishReason(cand.FinishReason, len(toolCalls) > 0)
	if err != nil {
		return nil, err
	}
	msg := api.ResponseMessage{Role: "assistant", ToolCalls: toolCalls}
	if s := text.String(); s != "" || len(toolCalls) == 0 {
		msg.Content = &s
	}
	return &api.Completion{
		Object:  "chat.completion",
		Created: time.Now().Unix(),
		Usage:   resp.UsageMetadata.tokens(),
		Choices: []api.CompletionChoice{{Message: msg, FinishReason: &finish}},
	}, nil
}

func (gemini) Failure(status int, body []byte) Failure {
	var env struct {
		Error struct {
			Code   int    `json:"code"`
			Status string `json:"status"`
			// Message intentionally omitted so it is never logged or leaked.
		} `json:"error"`
	}
	if json.Unmarshal(body, &env) != nil {
		return Failure{OutOfFunds: status == http.StatusPaymentRequired}
	}
	kind := env.Error.Status
	if kind != "" && !errorName.MatchString(kind) {
		kind = unreadable
	}
	// Standard Gemini 429 RESOURCE_EXHAUSTED is a rate limit, not out of funds.
	return Failure{
		Kind:       kind,
		OutOfFunds: status == http.StatusPaymentRequired,
	}
}

func (gemini) RequestID(header http.Header) string {
	if id := safeID(header.Get("X-Goog-Request-Id")); id != "" {
		return id
	}
	return safeID(header.Get("X-Request-Id"))
}

func (gemini) NewStream() Stream {
	return &geminiStream{created: time.Now().Unix()}
}

type geminiStream struct {
	created   int64
	sentRole  bool
	finished  bool
	toolCalls int
	lastUsage *api.Usage
}

func (s *geminiStream) Translate(event sse.Event) ([]api.Chunk, bool, error) {
	if string(event.Data) == "[DONE]" {
		if !s.finished {
			return nil, false, errUnfinished
		}
		return nil, true, nil
	}
	var resp geminiResponse
	if err := json.Unmarshal(event.Data, &resp); err != nil {
		return nil, false, err
	}
	if resp.Error != nil {
		kind := resp.Error.Status
		if !errorName.MatchString(kind) {
			kind = unreadable
		}
		return nil, false, &ReportedError{Kind: kind}
	}
	if u := resp.UsageMetadata.tokens(); u != nil {
		s.lastUsage = u
	}
	var chunks []api.Chunk
	if len(resp.Candidates) == 0 {
		return chunks, false, nil
	}
	cand := resp.Candidates[0]
	for _, part := range cand.Content.Parts {
		if part.Text != "" {
			txt := part.Text
			delta := api.Delta{Content: &txt}
			if !s.sentRole {
				delta.Role = "assistant"
				s.sentRole = true
			}
			chunks = append(chunks, s.chunk(delta, nil))
		}
		if part.FunctionCall != nil {
			args := string(part.FunctionCall.Args)
			if args == "" {
				args = "{}"
			}
			idx := s.toolCalls
			s.toolCalls++
			call := api.ToolCallDelta{
				Index: idx,
				ID:    fmt.Sprintf("call_%d", idx+1),
				Type:  "function",
			}
			call.Function.Name = part.FunctionCall.Name
			call.Function.Arguments = args
			delta := api.Delta{ToolCalls: []api.ToolCallDelta{call}}
			if !s.sentRole {
				delta.Role = "assistant"
				s.sentRole = true
			}
			chunks = append(chunks, s.chunk(delta, nil))
		}
	}
	if cand.FinishReason != "" {
		finish, err := geminiFinishReason(cand.FinishReason, s.toolCalls > 0)
		if err != nil {
			return nil, false, err
		}
		s.finished = true
		chunks = append(chunks, s.chunk(api.Delta{}, &finish))
		if s.lastUsage != nil {
			chunks = append(chunks, api.Chunk{
				Object:  "chat.completion.chunk",
				Created: s.created,
				Choices: []api.ChunkChoice{},
				Usage:   s.lastUsage,
			})
		}
		return chunks, true, nil
	}
	return chunks, false, nil
}

func (s *geminiStream) chunk(delta api.Delta, finish *string) api.Chunk {
	return api.Chunk{
		Object:  "chat.completion.chunk",
		Created: s.created,
		Choices: []api.ChunkChoice{{Delta: delta, FinishReason: finish}},
	}
}
