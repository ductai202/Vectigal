# Using Tollgate, step by step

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
| 4. Projects and keys | Also rename or pause a project, and change the models of a key |
| 7. See what it cost | **Usage**, one month by day and by project, key, model, or deployment. **Audit log** for who changed what |
| 8. Replace or revoke a key | The buttons next to the key |

A tenant administrator manages the people of a tenant under **Members**. A platform administrator edits the routing draft, reviews the changes, publishes, and can go back to an older version.

**Look up one request.** Each answer of the gateway has the header `x-request-id` (see it with `curl -i`). Open **Request lookup** in the tenant, and paste the ID. It shows each attempt that was charged, with its deployment, tokens, cost, and price version, and the trace ID if the trace was kept. The ledger is a few seconds behind. An attempt that cost nothing is not there. Scripts can use `GET /admin/v1/tenants/{tenant}/requests/{request}`.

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
| 401 `invalid_api_key` | The key is unknown, expired, or revoked | Get a new key |
| 403 | The key or the tenant may not use this model | Ask the administrator |
| 429 `rate_limited`, `token_rate_limited`, `concurrency_limited` | Too much at once | Wait as long as `Retry-After` says. Without it, the request can never pass this limit |
| 429 `budget_exceeded` | The money of this month is used up | Do not try again. Ask for a bigger budget |
| 502 | The provider failed, or nobody knows if it did the work | Follow `x-should-retry` |
| 503 | No provider can answer now, or limits cannot be checked | Try again later |
| A stream without `[DONE]` | The answer is not complete | Do not use it as a full answer |

The [API contract](../architecture/api-contract.md) has every field and every error.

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

`group_by` can also be `day`, `api_key`, `alias`, or `deployment`. `estimated_cost_micro_usd` is the part of the cost that no provider confirmed. Who changed what is in the audit log:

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

   Update all gateways and control planes before you use the two cache prices or `answer_timeout_seconds`. Version 0.1.0 refuses them ([order](../architecture/correct-costs.md#updating-from-v010)).
4. **Check it** with `GET /policy` on the internal port of the gateway. It lists each model that this gateway cannot call, and why.

The adapters were tried with [a few real models](../evidence/phase-10.md#10b-real-providers). Set a hard spending limit at the provider too, and start with a small budget. Some OpenAI models refuse tools unless the request says `"reasoning_effort": "none"`, so declare the capability `reasoning_effort` for them.

## Next

- Watch it: [metrics, traces, and the dashboard](../../deploy/README.md#telemetry)
- Install it: [Kubernetes](../../deploy/README.md#kubernetes-in-a-company)
- When something is wrong: [runbooks](../runbooks/README.md)
