package provider

// openAI delegates to the parameterized openAICompat adapter.
type openAI = openAICompat

// ensure openAI satisfies Adapter.
var _ Adapter = openAI{}
