# Evaluating prompts and models with `tollgate-eval`

`tollgate-eval` is a small Go command-line tool that runs a golden test set through a Vectigal gateway using a normal API key. Every request goes through the same limits, budgets, routing, and usage ledger as application traffic.

The result file stores only scores, check outcomes, latencies, request IDs, and prompt versions. **It never stores questions, variable values, or model answers.**

## How the workflow works

Think of `tollgate-eval` as unit tests for prompts and models. Before rolling a new prompt version (`v2`) or a cheaper model out to production users, you run the exact same golden test set against both versions through the real gateway and compare pass/fail results, technical errors, latency, and real ledger cost.

```text
1. Application repository
   eval-dataset.json (golden cases + deterministic checks)
          |
          v
2. Run baseline (e.g. prompt v1)
   tollgate-eval --out baseline.json
          |
          v
   Vectigal Gateway ──► OpenAI / Anthropic
   (normal API key: limits, budget, routing, and ledger all apply;
    returns x-request-id and x-tollgate-prompt-version)
          |
          v
   baseline.json (score sheet only: status, latency, request_id;
                  NO questions and NO model answers)
          |
          v
3. Deploy candidate (e.g. prompt v2) to staging
   tollgate-eval --baseline baseline.json --out candidate.json
          |
     +----+---------------------------+
     |                                |
     v                                v
Any case regressed               No regressions
(passed -> failed/error)              |
     |                                v
     v                       4. Upload baseline.json & candidate.json
CI stops (exit != 0)            to the Control Plane (CLI or Console)
                                      |
                                      v
                             5. Console -> Evaluations -> Compare
                                - Worse cases listed first
                                - Technical errors shown apart
                                - Live cost fetched from the ledger
                                  by request_id (+ median latency)
                                -> Safe to roll out v2 to production
```

## Why Vectigal is designed this way

The core pattern (golden dataset in Git, CLI runner in CI, baseline regression gate, staging before production) is standard across production LLM teams. Vectigal makes three deliberate trade-offs compared to common SaaS evaluation platforms (see [ADR-0026](../adr/0026-evaluation.md)):

| Area | Common SaaS eval tools (e.g. Braintrust, Langfuse, cloud Promptfoo) | Vectigal (`tollgate-eval` + Control Plane) | Why Vectigal chose this |
| --- | --- | --- | --- |
| **Pass / fail scoring** | Deterministic checks plus LLM-as-a-judge (1–5 scores for tone or quality) | Deterministic checks only (`exact`, `contains`, `not_contains`, `json_schema`, `tool_call`, `max_latency_ms`, `finish_reason`) | Reproducible in CI, zero extra judge cost, and no model style bias. Any model-judge score would be noisy and never decide pass/fail. |
| **Questions & answers** | Stored in the cloud dashboard so old failures can be read weeks later | **Never stored** in the result file or Control Plane (`UnmappedMemberHandling.Disallow` rejects content fields) | Golden datasets often resemble real customer data; Vectigal keeps zero customer text in the control plane. To inspect answers, re-run locally with `--show-answers`. |
| **Execution & cost** | Usually calls provider APIs directly and estimates cost | Runs through the **real Vectigal gateway** with a normal API key; Control Plane looks up **live cost from the ledger** by `request_id` | Tests routing, fallback, rate limits, and budgets end to end, and compares true billed cost (including ledger corrections) rather than estimates. |
| **Runner location** | Hosted job queue with stored provider/API keys | Single static Go binary run by a developer or CI | No stored usable API keys and no background job queue to operate. |

### Common ways to use this in practice

- **CI gate before prompt rollout:** Run 50–100 golden cases against `staging` whenever a prompt changes; block the rollout if any previously passing case regresses.
- **Model migration (cost vs. quality):** Run the same dataset against a frontier model and a smaller/cheaper model, then compare pass rate, latency, and real ledger cost side by side.
- **Scheduled provider drift check:** Run the same dataset weekly in CI to catch silent upstream changes in JSON formatting or tool calling.

## Build the tool

From the repository root:

```sh
cd gateway
go build -o ../tollgate-eval ./cmd/tollgate-eval
```

On Windows PowerShell:

```powershell
cd gateway
go build -o ..\tollgate-eval.exe .\cmd\tollgate-eval
```

## Write a dataset

A dataset is a JSON file that lives in your application repository. See [eval-dataset.json](../examples/eval-dataset.json) for a full example.

```json
{
  "name": "support-golden",
  "model": "chat",
  "prompt": {
    "id": "support-reply",
    "environment": "staging"
  },
  "cases": [
    {
      "id": "greeting-1",
      "messages": [{ "role": "user", "content": "Hi" }],
      "variables": { "customer": "Ada" },
      "checks": {
        "contains": ["Ada"],
        "not_contains": ["internal_error"],
        "max_latency_ms": 2000,
        "finish_reason": "stop"
      }
    }
  ]
}
```

Rules for datasets:

- `name`, `model`, and `cases` are required. Every case must have a unique, non-empty `id`.
- `prompt`, `variables`, and `tools` are optional. Set `prompt.id` to the prompt's name in the project (for example `"support-reply"`).
- When `prompt` is set, `messages` may be omitted on a case (the tool sends `"messages": []`).
- To test a new prompt version, deploy it to `staging` in the console or Admin API and set `"environment": "staging"`. There is no way to call an unpublished prompt version directly.
- `test_set_sha256` in the output is the lowercase hex SHA-256 of the exact raw dataset file bytes.

### Deterministic checks

Each case can combine any of these checks:

| Check | Passes when |
| --- | --- |
| `exact` | Assistant content matches the exact string. |
| `contains` | Every string in the list appears in the assistant content. |
| `not_contains` | None of the strings in the list appear in the assistant content. |
| `json_schema` | Assistant content is valid JSON that satisfies the given JSON Schema. |
| `tool_call` | Assistant calls a function with matching `name` and (when provided) JSON-equal `arguments`. |
| `max_latency_ms` | Request round-trip time in milliseconds is at most this limit. |
| `finish_reason` | Choice `finish_reason` equals the expected string (for example `stop` or `tool_calls`). |

## Run an evaluation

Pass the gateway API key through an environment variable (`TOLLGATE_API_KEY` by default) or a file (`--key-file`). The tool never accepts a raw key on the command line and never prints it.

```sh
export TOLLGATE_API_KEY="tg_live_..."

./tollgate-eval \
  --dataset docs/examples/eval-dataset.json \
  --gateway http://127.0.0.1:18080 \
  --repeat 3 \
  --out baseline.json
```

When `--out` is set, the result JSON is written to that file and a short summary is printed to stderr. When `--out` is omitted, the result JSON is written to stdout so it can be piped to other tools.

To inspect model answers on your terminal while debugging a failing case, pass `--show-answers`. Answers are printed only to stderr and are never written to the result JSON file.

### CLI flags

| Flag | Default | Purpose |
| --- | --- | --- |
| `--dataset <path>` | *(required)* | Path to the dataset JSON file. |
| `--gateway <url>` | *(required)* | Base URL of the Vectigal gateway (for example `http://127.0.0.1:18080`). |
| `--key-env <name>` | `TOLLGATE_API_KEY` | Environment variable holding the gateway API key. |
| `--key-file <path>` | | File containing the gateway API key (trimmed). Takes precedence over `--key-env`. |
| `--repeat <n>` | `1` | Number of times to run each case (`cases * repeat` must be at most `3000`). |
| `--out <path>` | *(stdout)* | File path to write the result JSON. |
| `--baseline <path>` | | Previous result JSON file to compare against. |
| `--upload <url>` | | Control plane endpoint to store the result JSON. |
| `--token-env <name>` | `TOLLGATE_TOKEN` | Environment variable holding the OIDC bearer token for `--upload`. |
| `--token-file <path>` | | File containing the OIDC bearer token for `--upload` (trimmed). |
| `--show-answers` | `false` | Print answers to stderr for the person running the tool. |
| `--timeout <duration>` | `30s` | Per-request timeout. |

## Compare against a baseline in CI

Save a known-good result file as your baseline, then pass `--baseline` on later runs:

```sh
./tollgate-eval \
  --dataset docs/examples/eval-dataset.json \
  --gateway http://127.0.0.1:18080 \
  --repeat 3 \
  --baseline baseline.json \
  --out candidate.json
```

- Both runs must have the same `test_set_sha256`. If the dataset file changed, `tollgate-eval` refuses before sending any request.
- If any case that was `passed` in the baseline becomes `failed` or `error`, `tollgate-eval` prints the regressed case IDs and exits with a non-zero code so CI stops.
- Technical errors (`error`) are shown separately from check failures (`failed`).

## Upload results to the control plane

Upload directly from the CLI with an OIDC bearer token (never a password):

```sh
export TOLLGATE_TOKEN="$(cat deploy/compose/.admin-token)"

./tollgate-eval \
  --dataset docs/examples/eval-dataset.json \
  --gateway http://127.0.0.1:18080 \
  --out run.json \
  --upload "http://127.0.0.1:18090/admin/v1/tenants/${TENANT_ID}/projects/${PROJECT_ID}/evaluations"
```

You can also upload `run.json` later through the **Evaluations** screen in the web console. The control plane looks up request costs from the ledger by `request_id` rather than trusting numbers from the file.

## Limits, budgets, and errors

- **Run size limits:** At most `3,000` total runs (`len(cases) * repeat`) per invocation and at most `1 MiB` (`1,048,576` bytes) for the serialized result JSON.
- **Rate limits (`429`):** `tollgate-eval` waits for the `Retry-After` duration and retries up to 5 times. If still limited, that attempt is recorded as `status: "error"` with `error_code: "rate_limited"`.
- **Budget exhausted (`429 budget_exceeded`):** `tollgate-eval` stops immediately, marks the result with `"incomplete": true` and `"stop_reason": "budget_exceeded"`, and still writes the result file.
- **Technical failures:** Timeouts, network errors, non-200 HTTP responses, and malformed responses are recorded as `status: "error"` — never as `status: "failed"`.
