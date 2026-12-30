# Using Vectigal, step by step

From an empty system to a key that calls a model, stays within its budget, and is revoked in the end. It takes about 15 minutes and costs nothing, because a fake provider answers.

This guide uses the Admin API, because it can do everything. There is also a [web console](#the-same-in-a-browser) for most of it. You need Docker, Python, and a shell. On Windows, use Git Bash. In a [GitHub Codespace](https://codespaces.new/ductai202/tollgate-ai) all of this should be there, and step 1 has already run. That way was not tried yet. Run all commands from the repository root, in the same terminal.

| Who | Does what | Steps |
| --- | --- | --- |
| Platform administrator | Starts the system, decides which models exist, sets the budgets | 1, 2, 3 |
| Tenant administrator | Creates projects and keys, limits them, revokes them | 4, 6, 8 |
| Application developer | Calls a model | 5 |
| Tenant viewer | Reads what it cost | 7 |

In this guide, one platform administrator does everything. The [design](../architecture/control-plane.md) lists what each role may do.

## 1. Start

```sh
python deploy/compose/up.py
```

It starts the gateway, the control plane, PostgreSQL, Redis, and the fake provider, and publishes one model with the name `chat`. The first start builds the images and takes a few minutes. Then prepare the terminal:

```sh
ADMIN=http://127.0.0.1:18090/admin/v1
GATEWAY=http://127.0.0.1:18080/v1
TOKEN=$(cat deploy/compose/.admin-token)

admin() { curl -sS --fail-with-body -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" "$@"; }
field() { python -c "import json, sys; print(json.load(sys.stdin)['$1'])" | tr -d '\r'; }
etag() { admin --output /dev/null --dump-header - "$1" | tr -d '\r' | sed -n 's/^etag: //Ip'; }
```

The last one is for changes. A change must name the version that you have seen, so that two administrators cannot overwrite each other without noticing.

## 2. Create a tenant

A tenant is a customer or a department. It says where its data may go, and which models it may use.

```sh
T=$ADMIN/tenants/$(admin "$ADMIN/tenants" -d '{"name": "Acme", "allowed_regions": ["eu"], "allowed_retention": ["zero"], "allowed_aliases": ["chat"]}' | field id)
admin "$T"
```

## 3. Give it a budget

**A tenant without a budget cannot call anything.** Money is counted in micro-USD, so 1,000,000 is one dollar a month.

```sh
admin -X PUT "$T/limits" -H "If-Match: $(etag "$T/limits")" \
  -d '{"rpm": 600, "burst": 50, "tpm": null, "concurrency": 20, "monthly_budget_micro_usd": 1000000}'
```

| Limit | Meaning |
| --- | --- |
| `rpm`, `burst` | Requests a minute, and how many may come at once |
| `tpm` | Tokens a minute |
| `concurrency` | Requests at the same time |
| `monthly_budget_micro_usd` | Money in one calendar month, in UTC |

The same limits exist for a project and for a key. A request must fit into all of them. `null` means that there is no limit on this level.

## 4. Create a project and a key

```sh
P=$T/projects/$(admin "$T/projects" -d '{"name": "Support bot"}' | field id)
ISSUED=$(admin "$P/keys" -d '{"name": "backend", "aliases": ["chat"]}')
KEY=$(echo "$ISSUED" | field token)
K=$P/keys/$(echo "$ISSUED" | field id)
```

The token is shown only in this answer. The database keeps only a hash of it. A key can use the models in `aliases`, and nothing else.

### The same in a browser

Open `http://localhost:18090`, and sign in as `admin@tollgate.example`. The password is in `deploy/compose/.console-password`. Choose the tenant, then create a project and issue a key. The console shows the key once too.

What you can also do there, instead of the calls in this guide:

| Step | In the console |
| --- | --- |
| 2. Create a tenant | **Tenants**, then create. Its limits open next |
| 3 and 6. Budget and limits | **Limits** of the tenant, a project, or a key. If somebody else saved first, you see both versions and choose |
| 4. Projects and keys | Also rename or pause a project, change the models of a key, manage **Prompts** (versions, comparison, rollouts, and rollbacks), and upload or compare **Evaluations** |
| 7. See what it cost | **Usage**, one month by day and by project, key, model, deployment, prompt, or prompt version. **Audit log** for who changed what |
| 8. Replace or revoke a key | The buttons next to the key |

A tenant administrator manages the people of a tenant under **Members**. A platform administrator edits the routing draft, reviews the changes, publishes, and can go back to an older version.

**Look up one request.** Each answer of the gateway has the header `x-request-id` (see it with `curl -i`). Open **Request lookup** in the tenant, and paste the ID. It shows each attempt that was charged, with its deployment, tokens, cost, price version, prompt ID and version (if a prompt was used), and the trace ID if the trace was kept. The ledger is a few seconds behind. An attempt that cost nothing is not there. Scripts can use `GET /admin/v1/tenants/{tenant}/requests/{request}`.

## 5. Call a model

Gateways ask for changes every 5 seconds, so give a new key a moment.

```sh
sleep 6
curl -sS "$GATEWAY/chat/completions" -H "Authorization: Bearer $KEY" \
  -d '{"model": "chat", "messages": [{"role": "user", "content": "Hello"}]}'
```

With `"stream": true` the answer comes in pieces, and ends with `data: [DONE]`:

```sh
curl -sSN "$GATEWAY/chat/completions" -H "Authorization: Bearer $KEY" \
  -d '{"model": "chat", "stream": true, "messages": [{"role": "user", "content": "Hello"}]}'
```

An application that uses a library of OpenAI only changes the address and the key:

```python
client = OpenAI(base_url="http://127.0.0.1:18080/v1", api_key=KEY)
```

What a client should do with an error:

| Answer | Meaning | What to do |
| --- | --- | --- |
| 400 `invalid_request` | Invalid field, or missing or unknown prompt variable (names the variable, never its value) | Fix the request or variables |
| 401 `invalid_api_key` | The key is unknown, expired, or revoked | Get a new key |
| 403 | The key or the tenant may not use this model | Ask the administrator |
| 404 `prompt_not_found` | The prompt does not exist in this project, or has no active version in this environment | Check `prompt.id` and `prompt.environment` |
| 413 `request_too_large` | The request body or the messages built from a prompt exceed the size limit | Shorten the input or variable values |
| 429 `rate_limited`, `token_rate_limited`, `concurrency_limited` | Too much at once | Wait as long as `Retry-After` says. Without it, the request can never pass this limit |
| 429 `budget_exceeded` | The money of this month is used up | Do not try again. Ask for a bigger budget |
| 502 | The provider failed, or nobody knows if it did the work | Follow `x-should-retry` |
| 503 | No provider can answer now, limits cannot be checked, or `prompt_unavailable` if a prompt failed validation | Try again later, or fix the prompt version |
| A stream without `[DONE]` | The answer is not complete | Do not use it as a full answer |

The [API contract](../architecture/api-contract.md) has every field and every error.

### Use a stored prompt

A tenant administrator can store versioned prompts under a project (in the console under **Prompts**, or via the Admin API) and roll them out to `development`, `staging`, or `production`:

```sh
PR=$P/prompts/$(admin "$P/prompts" -d '{"name": "support-reply", "description": "Support replies", "owner": "support"}' | field id)
admin "$PR/versions" -d '{"messages": [{"role": "system", "content": "Help {{customer}} with {{product}}."}], "note": "v1"}'
admin -X PUT "$PR/environments/production" -H 'If-Match: "0"' -d '{"stable_version": 1}'
sleep 6
```

An application calls the gateway with a `prompt` object. `prompt.id` is the prompt's `name`. `environment` defaults to `production`. `variables` fills every `{{name}}` placeholder once. `rollout_key` is optional; with it, a conversation stays on the same version as a rollout percentage increases. `messages` may be `[]` when `prompt` is set:

```sh
curl -isS "$GATEWAY/chat/completions" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "chat",
    "prompt": {
      "id": "support-reply",
      "environment": "production",
      "variables": {"customer": "Kim", "product": "Router X"},
      "rollout_key": "conversation-8841"
    },
    "messages": [{"role": "user", "content": "It does not start."}]
  }'
```

The gateway prepends the rendered prompt messages before the client's `messages`, strips `prompt` before calling the provider, and returns the chosen version in the `X-Tollgate-Prompt-Version` response header. With the OpenAI Python SDK, pass it via `extra_body={"prompt": {...}}`.

### Evaluate prompts and models

Before promoting a prompt version from `staging` to `production` or switching models, run a golden dataset through the gateway with `tollgate-eval`. It uses a normal API key (so limits, budgets, routing, and the ledger apply), checks deterministic rules (`exact`, `contains`, `not_contains`, `json_schema`, `tool_call`, `max_latency_ms`, `finish_reason`), stores only scores and `request_id`s (never questions or answers), and exits non-zero on `--baseline` regressions so CI can stop a release.

```sh
cd gateway && go build -o ../tollgate-eval ./cmd/tollgate-eval && cd ..
TOLLGATE_API_KEY="$KEY" ./tollgate-eval \
  --dataset docs/examples/eval-dataset.json \
  --gateway http://127.0.0.1:18080 \
  --repeat 2 \
  --out eval-run.json
```

Upload `eval-run.json` with `--upload` (using `TOLLGATE_TOKEN`) or in the console under the project's **Evaluations** tab to view live cost from the ledger and compare runs of the same dataset. See the [evaluation guide](evaluation.md) and sample dataset [`eval-dataset.json`](../examples/eval-dataset.json) for all flags and check formats.

## 6. Limit one key

This key may now send 2 requests at once, and one a minute after that:

```sh
admin -X PUT "$K/limits" -H "If-Match: $(etag "$K/limits")" \
  -d '{"rpm": 1, "burst": 2, "tpm": null, "concurrency": null, "monthly_budget_micro_usd": null}'
sleep 6
for i in 1 2 3 4; do
  curl -sS -o /dev/null -w '%{http_code}\n' "$GATEWAY/chat/completions" -H "Authorization: Bearer $KEY" \
    -d '{"model": "chat", "messages": [{"role": "user", "content": "Hello"}]}'
done
```

The answers are 200, 200, 429, 429.

## 7. See what it cost

The numbers are a few seconds behind the gateways.

```sh
sleep 3
admin "$T/usage?group_by=project"
```

`group_by` can also be `day`, `api_key`, `alias`, `deployment`, `prompt`, or `prompt_version`. `estimated_cost_micro_usd` is the part of the cost that no provider confirmed. Who changed what is in the audit log:

```sh
admin "$T/audit-events"
```

## 8. Replace or revoke a key

To replace a key without a gap, rotate it. The old key works for 24 more hours here, and the answer has the new one:

```sh
NEW=$(admin -X POST "$K/rotate" -d '{"overlap_hours": 24}' | field token)
```

If a key was stolen, revoke it. It stops on every gateway within about a second:

```sh
admin -X POST "$K/revoke"
sleep 2
curl -sS "$GATEWAY/models" -H "Authorization: Bearer $KEY"
```

The answer is `invalid_api_key`. The new key goes on working.

## 9. Stop

```sh
python deploy/compose/up.py --down
```

This deletes all data of this guide.

## Use a real provider

1. **Allow the host.** Add it to `TOLLGATE_PROVIDER_HOSTS` of the gateway, for example `api.openai.com`.
2. **Store the API key of the provider** as a file in `TOLLGATE_CREDENTIALS_DIR`. The name of the file is the `credential_ref` of the deployment. In Kubernetes, this is the Secret `secrets.providers`. The control plane never sees the key.
3. **Describe the model** in the routing draft, compare, and publish, as in [Change the routing](../../control-plane/README.md#change-the-routing). One name can lead to several deployments. The strategy decides which one is first: `static`, `priority`, `cost`, or `latency`.
   The price can have two more numbers, for input that the provider reads from its cache and for input that it writes to it. Copy them from the price list, or the ledger is wrong. This matters most if writing costs more than normal input:

   ```json
   {
     "price": {
       "input_micro_usd_per_mtok": 1000000,
       "cached_input_micro_usd_per_mtok": 100000,
       "cache_write_micro_usd_per_mtok": 1250000,
       "output_micro_usd_per_mtok": 5000000
     }
   }
   ```

   One US dollar for a million tokens is `1000000`. The numbers above are an example, not a price list.

   Two more settings decide what happens if a provider fails:

   | Setting | Where | Meaning |
   | --- | --- | --- |
   | `answer_timeout_seconds` | Deployment | How long one call **without** streaming may take, from 1 to 600. Set it well above the slowest normal answer, because an answer that comes later is lost but still charged |
   | `retry_uncertain` | Alias | Also repeat a call that the provider may already have charged, such as after an error 500 from OpenAI. Clients see fewer errors, and one request can cost several times |

   Update all gateways and control planes before you use the two cache prices, `answer_timeout_seconds`, or prompts (see [Upgrade order](#upgrade-order)).
4. **Check it** with `GET /policy` on the internal port of the gateway. It lists each model and prompt that this gateway cannot use, and why.

The adapters were tried with [a few real models](../evidence/phase-10.md#10b-real-providers). Set a hard spending limit at the provider too, and start with a small budget. Some OpenAI models refuse tools unless the request says `"reasoning_effort": "none"`, so declare the capability `reasoning_effort` for them.

For copy-pasteable setups covering OpenRouter (`:free` + paid fallback), Groq, DeepSeek, Google Gemini, local Ollama/vLLM, and balance syncing with `provider-sync`, see [Configuring Providers](providers.md).

## Upgrade order

Snapshots and usage events keep their older format until a new feature is used, so upgrades and rollbacks work without downtime when done in order:

1. **Going forward:** run the database migration, update all control planes, and update all gateways **before** setting cache prices, `answer_timeout_seconds`, or rolling out the first prompt. An older gateway (such as `0.1.0`) refuses a snapshot that contains unknown fields or `prompts` and stops serving once its previous snapshot expires after 15 minutes.
2. **Going back:** before downgrading to `0.1.0`:
   - Take all prompts out of use in every environment (`PUT .../environments/{env}` with `{"stable_version": null}` and `If-Match`) and remove any new routing fields.
   - Wait until every gateway has loaded the new policy without prompts and all in-flight prompt requests have finished.
   - Wait until all usage events have drained into the ledger (`XLEN usage-events` in Redis is `0`). An older control plane rejects usage events carrying `prompt_id` and `prompt_version` into `usage_rejects`, leaving those costs out of the ledger.
   - Only then install the older control plane and gateway images.

This whole sequence is verified by [`tests/e2e/upgrade.py`](../../tests/e2e/upgrade.py).

## Next

- Watch it: [metrics, traces, and the dashboard](../../deploy/README.md#telemetry)
- Install it: [Kubernetes](../../deploy/README.md#kubernetes-in-a-company)
- When something is wrong: [runbooks](../runbooks/README.md)
