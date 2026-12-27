// Package provider translates between the gateway's format and each provider's.
// It does no I/O, so the rules about retries, limits, and cancellation stay in
// one place, the server.
package provider

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"net/http"
	"regexp"

	"github.com/ductai202/tollgate-ai/gateway/internal/api"
	"github.com/ductai202/tollgate-ai/gateway/internal/sse"
)

// ReasoningNotPreserved warns that the model lost its reasoning from earlier
// steps, because the client's format cannot carry it. See ADR-0005.
const ReasoningNotPreserved = "reasoning_not_preserved"

// Call is a request in the provider's own format.
type Call struct {
	Path    string
	Header  http.Header // never holds the credential
	Body    []byte
	Warning string // a known degradation, or empty
}

// Adapter speaks one provider's API.
type Adapter interface {
	// Encode translates a request. It returns an error for anything the provider
	// cannot honor.
	Encode(request *api.ChatRequest, model string, defaultMaxOutput int64) (*Call, *api.Error)
	// Authorize adds the credential.
	Authorize(header http.Header, credential string)
	// Decode translates a complete response. It fails if the answer is unfinished.
	Decode(raw []byte) (*api.Completion, error)
	// NewStream returns the translator for one streaming response.
	NewStream() Stream
	// Failure reads an error response. The body can be cut off, or come from a
	// proxy on the way.
	Failure(status int, body []byte) Failure
	// RequestID returns the provider's own ID of the call, or nothing.
	RequestID(header http.Header) string
}

// Failure is what an error response of a provider means.
type Failure struct {
	Kind       string // the provider's name for the error, safe to log. Empty if it has none
	Free       bool   // the provider says that it does not charge for this error
	OutOfFunds bool   // the account has reached a spending limit, so waiting does not help
}

// ReportedError is an error that the provider sent inside a stream.
type ReportedError struct{ Kind string }

func (e *ReportedError) Error() string { return "provider: the provider reported the error " + e.Kind }

// providerError is the common part of the error formats. The message is left out,
// because it can repeat the prompt or tell about the account.
type providerError struct {
	Type    string         `json:"type"`
	Message jsontext.Value `json:"message"` // never logged or passed on
	Code    jsontext.Value `json:"code"`    // some services send a number
	Details struct {
		Code string `json:"error_code"`
	} `json:"details"`
}

const unreadable = "unreadable"

var errorName, requestID = regexp.MustCompile(`^[A-Za-z0-9_.]{1,64}$`), regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

// kind joins the type and the code. The provider can send any text there, so only
// what looks like a name is kept.
func (e providerError) kind() string {
	code := e.Details.Code
	if e.Code.Kind() == '"' {
		_ = json.Unmarshal(e.Code, &code)
	}
	kind := e.Type
	if kind != "" && !errorName.MatchString(kind) {
		kind = unreadable
	}
	switch {
	case code == "" || code == kind || !errorName.MatchString(code):
		return kind
	case kind == "":
		return code
	default:
		return kind + "/" + code
	}
}

func safeID(id string) string {
	if requestID.MatchString(id) {
		return id
	}
	return ""
}

// Stream translates the events of one response, in order.
type Stream interface {
	// Translate returns the chunks for one event. done is true only when the
	// provider has finished the whole answer. Any error means it never will.
	Translate(event sse.Event) (chunks []api.Chunk, done bool, err error)
}

var (
	errUnfinished = errors.New("provider: the answer is unfinished")
	errUnexpected = errors.New("provider: the answer has content the gateway cannot represent")
)

// For returns the adapter for a provider name that policy has accepted.
func For(name string) Adapter {
	if name == "anthropic" {
		return anthropic{}
	}
	return openAI{} // the fake provider speaks this format too
}
