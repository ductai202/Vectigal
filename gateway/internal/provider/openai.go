package provider

import "net/http"

// openAI delegates to the parameterized openAICompat adapter.
type openAI = openAICompat

// ensure openAI satisfies Adapter.
var _ Adapter = openAI{}

func newOpenAI() Adapter { return openAICompat{name: "openai"} }

var _ = http.MethodPost
