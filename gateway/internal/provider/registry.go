package provider

import (
	"net/url"

	"github.com/ductai202/tollgate-ai/gateway/internal/policy"
)

// hasPathPrefix reports whether baseURL already contains a non-empty path component.
func hasPathPrefix(baseURL string) bool {
	if baseURL == "" {
		return false
	}
	u, err := url.Parse(baseURL)
	return err == nil && u.Path != "" && u.Path != "/"
}

// ForDeployment returns the adapter configured for a specific deployment, taking
// provider type and base_url path prefix into account.
func ForDeployment(d *policy.Deployment) Adapter {
	if d == nil {
		return openAICompat{name: "openai"}
	}
	hasPath := hasPathPrefix(d.BaseURL)
	switch d.Provider {
	case "anthropic":
		return anthropic{}
	case "gemini":
		return gemini{hasPath: hasPath}
	case "openrouter", "openai_compatible":
		return openAICompat{
			name:          d.Provider,
			hasPath:       hasPath,
			allow402Funds: true,
		}
	default:
		return openAICompat{name: d.Provider}
	}
}
