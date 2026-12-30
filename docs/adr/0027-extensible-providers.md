# 0027: Extensible providers without provider SDKs

- Status: Accepted on 2026-12-30
- Date: 2026-12-30

## Context

Through Phase 10, Vectigal supported only OpenAI, Anthropic, and the scripted fake provider, with host-only `base_url` values and no operator view of provider account balances or live deployment health. Operators increasingly need to route through OpenRouter (including `:free` models with paid fallbacks), Groq, DeepSeek, Google Gemini, and local OpenAI-compatible servers such as Ollama or vLLM—without pulling third-party provider SDKs into the gateway or storing provider API keys in the control plane.

## Decision

- **Protocol vs. Profile split via a shared catalog.** [`contracts/providers/providers.json`](../../contracts/providers/providers.json) is the single source of truth for the six provider types (`fake`, `openai`, `anthropic`, `openai_compatible`, `openrouter`, `gemini`), their URL/header/capability rules, and shared validation vectors tested by both the Go gateway and the .NET control plane. Services that speak the OpenAI chat-completions wire format (Groq, DeepSeek, Gemini's OpenAI-compatible endpoint, Ollama, vLLM) are modeled as profiles over `openai_compatible` rather than bespoke adapters.
- **Zero provider SDKs.** The gateway uses a parameterized `openAICompat` adapter over standard-library `net/http`, a first-class `openrouter` adapter built on the same path, and a native `gemini` adapter (which captures `cachedContentTokenCount` and maps Gemini-specific disallowed capabilities). No external vendor SDK is imported.
- **Safe `base_url` prefixes, local HTTP opt-in, and header allowlist.**
  - Host-only providers (`fake`, `openai`, `anthropic`) continue to reject paths.
  - Path-capable providers (`openai_compatible`, `openrouter`, `gemini`) allow clean path prefixes up to 8 segments, while rejecting trailing slashes, `..` traversal, percent-encoding (e.g. `%2f`), query strings, fragments, and userinfo.
  - Plain `http://` is rejected for cloud providers (`openrouter`, `gemini`, `openai`, `anthropic`). For `openai_compatible` deployments whose hosts are explicitly listed in `TOLLGATE_PROVIDER_HOSTS`, plain `http://` is allowed only when `TOLLGATE_ALLOW_INSECURE_LOCAL=true` (Helm: `gateway.allowInsecureLocal: true`).
  - Extra deployment headers are restricted to a per-provider allowlist (`HTTP-Referer` and `X-Title` for `openrouter` and `openai_compatible`). Sensitive headers (`Authorization`, `Cookie`, `Host`, etc.) and CRLF sequences are rejected by both control plane and gateway.
- **Zero-secret accounts, append-only credit ledger, passive telemetry, and atomic rotation.**
  - `provider_accounts` stores metadata (`id`, `name`, `provider`, `credential_ref`, `billing_mode`, `enabled`, thresholds, optional externally synced balance)—never API keys.
  - `provider_account_credits` is an append-only ledger (`top_up`, `adjustment`, `balance_synced`) where `tollgate_app` has `SELECT` and `INSERT` only. Live external balances (OpenRouter and DeepSeek) are pushed by the standalone [`gateway/cmd/provider-sync`](../../gateway/cmd/provider-sync) CLI so the control plane never holds provider credentials.
  - Gateways publish passive per-deployment health, RPM, and TPM telemetry to Redis with a 60-second TTL, non-blocking on the request path.
  - Account-level credential/deployment rotations update `policy_versions` atomically under optimistic concurrency (`If-Match` / `412`).

## Alternatives considered

- **Import official Go SDKs for each provider.**
- **Add a separate Go adapter for every OpenAI-compatible vendor (Groq, DeepSeek, Ollama, vLLM).**
- **Store provider API keys in PostgreSQL so the control plane can poll balances directly.**
- **Allow arbitrary `base_url` values and custom request headers.**

## Advantages

- Adding another OpenAI-compatible vendor requires only routing configuration and a provider profile—no gateway code changes or new release.
- Shared JSON validation vectors in `contracts/providers/providers.json` prevent drift between the Go gateway and the .NET control plane.
- The control plane stays zero-secret: even a database dump exposes no provider API keys.
- Passive Redis telemetry expires automatically after 60 seconds, so dead gateways disappear from the `/providers` health view without cleanup jobs.
- Request-path latency is unaffected by telemetry publication or balance syncing.

## Trade-offs

| Alternative | What it does better | Why we did not choose it |
| --- | --- | --- |
| Vendor SDKs | Vendor-maintained types and helper methods | Larger dependency tree, inconsistent streaming/cancellation semantics, and harder to enforce strict compatibility ([ADR-0005](0005-strict-compatibility.md)) |
| One adapter per vendor | Tighter vendor-specific error parsing | Duplicates the same OpenAI chat-completions translation logic for vendors that share one wire format |
| Store API keys in PostgreSQL | One-click balance polling inside the control plane | Violates the zero-secret control plane boundary; a compromised database or admin session would leak usable provider keys |
| Arbitrary URLs and headers | Supports any proxy or custom auth scheme | Opens SSRF path-traversal, header-injection, and credential-override risks |

Costs that we accept:

- Operators must run `provider-sync` (for example on a cron schedule) to keep OpenRouter or DeepSeek external balances fresh.
- Non-standard vendor extensions outside the OpenAI chat-completions subset are rejected unless a native adapter supports them.
- Health/RPM/TPM telemetry is eventually consistent and expires after 60 seconds if a gateway stops publishing.

## Implementation

Built in Phase 11 (see the [providers guide](../guides/providers.md)):

- **Shared contract:** [`contracts/providers/providers.json`](../../contracts/providers/providers.json) with provider capabilities, URL rules, and header validation cases.
- **Gateway (Go):** parameterized `openai_compatible`, `openrouter`, and native `gemini` adapters, `TOLLGATE_ALLOW_INSECURE_LOCAL`, passive 60s-TTL Redis telemetry, and the [`gateway/cmd/provider-sync`](../../gateway/cmd/provider-sync) CLI.
- **Control plane (.NET):** migration [`20261230064325_ProviderAccounts.cs`](../../control-plane/src/ControlPlane/Data/Migrations/20261230064325_ProviderAccounts.cs) (`provider_accounts` with forced RLS and `compiler_read`, plus append-only `provider_account_credits` with `SELECT, INSERT`-only grants for `tollgate_app`) and atomic `policy_versions` rotation.
- **Helm chart:** `gateway.allowInsecureLocal` (default `false`) in [`values.yaml`](../../deploy/helm/tollgate/values.yaml) and [`gateway.yaml`](../../deploy/helm/tollgate/templates/gateway.yaml), tested in [`tests/helm/chart.py`](../../tests/helm/chart.py).

## Consequences

- Operators can mix cloud providers, free tiers, and local Ollama/vLLM servers behind one model alias with deterministic failover.
- `402` out-of-funds errors trip the deployment circuit immediately and fail over before output starts.
- Free models (`price = 0`) still require an explicit admission path and never silently bypass a closed `budget = 0` gate.
- Any future provider beyond the OpenAI chat-completions subset follows the same pattern: add its entry and validation vectors to `contracts/providers/providers.json` first, then implement both sides against it.
