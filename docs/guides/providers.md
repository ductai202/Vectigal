# Configuring Providers

Vectigal routes chat-completions requests to six provider types defined in [`contracts/providers/providers.json`](../../contracts/providers/providers.json):

| Provider | Path prefix allowed | Plain `http://` | API key required | Extra headers allowed |
| --- | --- | --- | --- | --- |
| `fake` | No | Local only | No | None |
| `openai` | No | No | Yes | None |
| `anthropic` | No | No | Yes | None |
| `openai_compatible` | Yes (up to 8 segments) | With `TOLLGATE_ALLOW_INSECURE_LOCAL=true` | No | `HTTP-Referer`, `X-Title` |
| `openrouter` | Yes (up to 8 segments) | No | Yes | `HTTP-Referer`, `X-Title` |
| `gemini` | Yes (up to 8 segments) | No | Yes | None |

For every provider:

1. Add the upstream host to `TOLLGATE_PROVIDER_HOSTS` (comma-separated, e.g. `openrouter.ai,api.groq.com,api.deepseek.com`).
2. When a credential is required, place the API key in a file named after `credential_ref` inside `TOLLGATE_CREDENTIALS_DIR`. The control plane never stores API keys.
3. Put the deployments and aliases into the routing draft (`PUT /admin/v1/routing/draft`), review, and publish.

All `base_url` values must omit trailing slashes, `..` segments, percent-encoding (such as `%2f`), query strings, fragments, and userinfo (`user:pass@`).

---

## OpenRouter (`:free` primary + paid fallback)

OpenRouter supports optional `HTTP-Referer` and `X-Title` headers for app attribution. Set a `:free` deployment as primary (`priority: 1`) with all price fields set to `0`, and a paid deployment as fallback (`priority: 2`):

```json
{
  "deployments": [
    {
      "id": "d_or_free_llama",
      "provider": "openrouter",
      "base_url": "https://openrouter.ai/api/v1",
      "upstream_model": "meta-llama/llama-3.3-70b-instruct:free",
      "credential_ref": "openrouter-main",
      "region": "global",
      "retention": "zero",
      "context_tokens": 131072,
      "headers": {
        "HTTP-Referer": "https://app.example.com",
        "X-Title": "Vectigal"
      },
      "price": {
        "input_micro_usd_per_mtok": 0,
        "output_micro_usd_per_mtok": 0
      },
      "capabilities": ["tools"]
    },
    {
      "id": "d_or_paid_llama",
      "provider": "openrouter",
      "base_url": "https://openrouter.ai/api/v1",
      "upstream_model": "meta-llama/llama-3.3-70b-instruct",
      "credential_ref": "openrouter-main",
      "region": "global",
      "retention": "zero",
      "context_tokens": 131072,
      "headers": {
        "HTTP-Referer": "https://app.example.com",
        "X-Title": "Vectigal"
      },
      "price": {
        "input_micro_usd_per_mtok": 120000,
        "output_micro_usd_per_mtok": 300000
      },
      "capabilities": ["tools"]
    }
  ],
  "aliases": [
    {
      "name": "chat-fast",
      "strategy": "priority",
      "default_max_output_tokens": 4096,
      "retry_uncertain": false,
      "deployments": [
        { "id": "d_or_free_llama", "priority": 1 },
        { "id": "d_or_paid_llama", "priority": 2 }
      ]
    }
  ]
}
```

### Handling `402` out-of-funds responses

When OpenRouter returns HTTP `402`, the gateway treats it as an immediate account out-of-funds failure: the circuit for that deployment opens at once and the request fails over to the next eligible deployment before any output is committed. A `402` refusal incurs no charge (`charged: nothing`, `reason: refused`).

> [!NOTE]
> Even for free models where every price field is `0`, a closed budget gate (`monthly_budget_micro_usd: 0`) still refuses requests.

---

## Groq

Groq exposes an OpenAI-compatible API at `https://api.groq.com/openai/v1`:

```json
{
  "deployments": [
    {
      "id": "d_groq_llama",
      "provider": "openai_compatible",
      "base_url": "https://api.groq.com/openai/v1",
      "upstream_model": "llama-3.3-70b-versatile",
      "credential_ref": "groq-main",
      "region": "us",
      "retention": "zero",
      "context_tokens": 131072,
      "price": {
        "input_micro_usd_per_mtok": 590000,
        "output_micro_usd_per_mtok": 790000
      },
      "capabilities": ["tools", "json_object"]
    }
  ],
  "aliases": [
    {
      "name": "chat-groq",
      "strategy": "static",
      "default_max_output_tokens": 4096,
      "retry_uncertain": false,
      "deployments": [{ "id": "d_groq_llama", "priority": 1 }]
    }
  ]
}
```

---

## DeepSeek

DeepSeek exposes an OpenAI-compatible API at `https://api.deepseek.com` (or `https://api.deepseek.com/v1`):

```json
{
  "deployments": [
    {
      "id": "d_deepseek_chat",
      "provider": "openai_compatible",
      "base_url": "https://api.deepseek.com/v1",
      "upstream_model": "deepseek-chat",
      "credential_ref": "deepseek-main",
      "region": "global",
      "retention": "30d",
      "context_tokens": 65536,
      "price": {
        "input_micro_usd_per_mtok": 270000,
        "cached_input_micro_usd_per_mtok": 70000,
        "output_micro_usd_per_mtok": 1100000
      },
      "capabilities": ["tools", "json_object"]
    }
  ],
  "aliases": [
    {
      "name": "chat-deepseek",
      "strategy": "static",
      "default_max_output_tokens": 4096,
      "retry_uncertain": false,
      "deployments": [{ "id": "d_deepseek_chat", "priority": 1 }]
    }
  ]
}
```

---

## Google Gemini

You can call Gemini either through the native `gemini` provider (recommended) or through Google's OpenAI-compatible endpoint.

### Native `gemini` provider (recommended)

The native adapter captures `cachedContentTokenCount` from Gemini's usage metadata so cached input tokens are billed at `cached_input_micro_usd_per_mtok`. It also enforces Gemini's disallowed capabilities (`frequency_penalty`, `presence_penalty`, `parallel_tool_calls`, `strict_tools`, `reasoning_effort`, `mid_conversation_system`).

```json
{
  "deployments": [
    {
      "id": "d_gemini_flash",
      "provider": "gemini",
      "base_url": "https://generativelanguage.googleapis.com/v1beta",
      "upstream_model": "gemini-2.5-flash",
      "credential_ref": "gemini-main",
      "region": "global",
      "retention": "zero",
      "context_tokens": 1048576,
      "price": {
        "input_micro_usd_per_mtok": 150000,
        "cached_input_micro_usd_per_mtok": 37500,
        "output_micro_usd_per_mtok": 600000
      },
      "capabilities": ["tools"]
    }
  ],
  "aliases": [
    {
      "name": "chat-gemini",
      "strategy": "static",
      "default_max_output_tokens": 4096,
      "retry_uncertain": false,
      "deployments": [{ "id": "d_gemini_flash", "priority": 1 }]
    }
  ]
}
```

### OpenAI-compatible option

If you prefer the OpenAI wire format, use `provider: "openai_compatible"` with `base_url: "https://generativelanguage.googleapis.com/v1beta/openai"`.

---

## Local Ollama / vLLM

Local servers usually run over plain HTTP with no API key. Add the exact host and port to `TOLLGATE_PROVIDER_HOSTS`, and enable `TOLLGATE_ALLOW_INSECURE_LOCAL=true` (in Helm, set `gateway.allowInsecureLocal: true`). Set `credential_ref` to `""` because `openai_compatible` does not require one.

```sh
TOLLGATE_PROVIDER_HOSTS=127.0.0.1:11434 \
TOLLGATE_ALLOW_INSECURE_LOCAL=true \
go run ./cmd/gateway
```

```json
{
  "deployments": [
    {
      "id": "d_local_ollama",
      "provider": "openai_compatible",
      "base_url": "http://127.0.0.1:11434/v1",
      "upstream_model": "llama3.2",
      "credential_ref": "",
      "region": "local",
      "retention": "zero",
      "context_tokens": 131072,
      "price": {
        "input_micro_usd_per_mtok": 0,
        "output_micro_usd_per_mtok": 0
      },
      "capabilities": ["temperature", "top_p", "json_object"]
    }
  ],
  "aliases": [
    {
      "name": "chat-local",
      "strategy": "static",
      "default_max_output_tokens": 4096,
      "retry_uncertain": false,
      "deployments": [{ "id": "d_local_ollama", "priority": 1 }]
    }
  ]
}
```

> [!WARNING]
> `TOLLGATE_ALLOW_INSECURE_LOCAL=true` only permits plain `http://` for `openai_compatible` deployments whose hosts are explicitly listed in `TOLLGATE_PROVIDER_HOSTS`. Cloud providers (`openai`, `anthropic`, `openrouter`, `gemini`) always require HTTPS.

---

## Tracking credits and syncing live balances

Platform administrators manage provider accounts and credit entries on the **`/providers`** console screen:

- Create zero-secret accounts (`tracked_ledger`, `free`, or `external_synced`) linked to a `credential_ref`.
- Record manual credit top-ups and adjustments in the append-only `provider_account_credits` ledger.
- View live deployment health, RPM, and TPM telemetry published passively by gateways to Redis (60-second TTL).
- Rotate credentials/deployments atomically with optimistic concurrency (`If-Match` / `412`).

To sync live external balances without giving the control plane any provider API keys, build and run [`gateway/cmd/provider-sync`](../../gateway/cmd/provider-sync) (for example on a scheduled job). It currently supports `openrouter` (`GET /api/v1/auth/key`) and `deepseek` (`GET /user/balance`):

```sh
cd gateway && go build -o ../provider-sync ./cmd/provider-sync && cd ..

# OpenRouter
./provider-sync \
  --provider-type openrouter \
  --key-file /secrets/openrouter-main \
  --account-id <provider-account-id> \
  --control-plane https://control-plane.example.com \
  --token-file /secrets/admin-token

# DeepSeek
./provider-sync \
  --provider-type deepseek \
  --key-env DEEPSEEK_API_KEY \
  --account-id <provider-account-id> \
  --control-plane https://control-plane.example.com \
  --token-env TOLLGATE_ADMIN_TOKEN
```

`provider-sync` accepts either `--key-env` or `--key-file` (and `--token-env` or `--token-file`), converts decimal USD amounts to integer micro-USD without floating-point drift, posts to `POST /admin/v1/providers/{accountId}/balance`, and never logs secrets.
