# Phase 8d Review Guide

Evaluation lets teams run a golden test set through the gateway with a normal API key, store the scores without any questions or answers in the control plane, see live cost from the ledger, and compare runs in the console or in CI to catch regressions before rollout. The [design](../../architecture/console-and-prompts.md#8d-evaluation) and [ADR-0026](../../adr/0026-evaluation.md) describe the rules and trade-offs.

## What was built

| Area | What changed |
| --- | --- |
| CLI (Go) | [`tollgate-eval`](../../../gateway/cmd/tollgate-eval): loads and hashes a dataset JSON file, runs each case `--repeat` times against `POST /v1/chat/completions`, evaluates seven deterministic checks (`exact`, `contains`, `not_contains`, `json_schema`, `tool_call`, `max_latency_ms`, `finish_reason`), honors `Retry-After` on `429`, stops immediately on `budget_exceeded`, writes score-only JSON (max 1 MiB, max 3,000 runs), compares against `--baseline` with a non-zero exit on regressions, and uploads via `--upload` with an OIDC bearer token |
| Control plane (.NET) | Table `evaluations` with forced RLS and append-only grants (`SELECT`, `INSERT` only); upload, list, detail, and compare endpoints under `/admin/v1/tenants/{tenant}/projects/{project}/evaluations`; strict JSON deserialization rejecting unknown fields; 1 MiB / 3,000-run caps; audit event `evaluation.uploaded`; live ledger cost lookup by `request_id` scoped to `(tenant_id, project_id)` including adjustments; OpenAPI in [`admin.v1.json`](../../../contracts/openapi/admin.v1.json) |
| Console (Angular) | Project evaluation list with matching-hash compare selector and upload dialog, run detail with case/attempt breakdown and live ledger cost, and side-by-side run comparison listing worse cases first, errors apart, cost and latency deltas, and a sample-size note |
| Docs & examples | Operator guide ([`evaluation.md`](../evaluation.md)) and sample golden dataset ([`eval-dataset.json`](../../examples/eval-dataset.json)) |

## Workflow

An evaluation run, from the dataset file through the gateway and ledger to comparison:

![An evaluation run](../../architecture/images/phase-8d-evaluation.png)

## Reading order

1. [`dataset.go`](../../../gateway/cmd/tollgate-eval/dataset.go), [`checks.go`](../../../gateway/cmd/tollgate-eval/checks.go), [`result.go`](../../../gateway/cmd/tollgate-eval/result.go), and [`dataset_test.go`](../../../gateway/cmd/tollgate-eval/dataset_test.go) / [`checks_test.go`](../../../gateway/cmd/tollgate-eval/checks_test.go): strict dataset parsing (`DisallowUnknownFields`), raw-byte SHA-256 hashing, `jsonschema/v6` compilation, all seven deterministic checks (with content-free failure details), case aggregation, and the 1 MiB / 3,000-run caps.
2. [`runner.go`](../../../gateway/cmd/tollgate-eval/runner.go), [`baseline.go`](../../../gateway/cmd/tollgate-eval/baseline.go), [`upload.go`](../../../gateway/cmd/tollgate-eval/upload.go), [`main.go`](../../../gateway/cmd/tollgate-eval/main.go), and their tests ([`runner_test.go`](../../../gateway/cmd/tollgate-eval/runner_test.go), [`baseline_upload_cli_test.go`](../../../gateway/cmd/tollgate-eval/baseline_upload_cli_test.go)): gateway execution with injectable clock and sleep, `Retry-After` handling, `budget_exceeded` stop (`incomplete: true`), `"error"` vs `"failed"` separation, `--show-answers` stderr-only output, baseline regression comparison, and secret hygiene.
3. The [migration](../../../control-plane/src/ControlPlane/Data/Migrations/20261228084127_Evaluations.cs): `evaluations` table, check constraints (`ck_evaluations_counts`, `ck_evaluations_repeat`, `ck_evaluations_sha256`), composite foreign key to `projects`, forced RLS (`tenant_isolation`), and `SELECT, INSERT`-only grants for `tollgate_app`.
4. [`EvaluationModels.cs`](../../../control-plane/src/ControlPlane/Evaluations/EvaluationModels.cs) and [`EvaluationEndpoints.cs`](../../../control-plane/src/ControlPlane/Evaluations/EvaluationEndpoints.cs): `[JsonUnmappedMemberHandling(Disallow)]`, streaming 1 MiB body limit (`413`), 3,000-run validation, `evaluation.uploaded` audit event, live `LookupCostsAsync` summing `usage_entries` (including `adjustment` rows) for `(tenant_id, project_id)`, and `CompareAsync` ordering (`worse`, `better`, `errors`, `changed_cases`) with `409` on mismatched `test_set_sha256`.
5. [`EvaluationTests.cs`](../../../control-plane/tests/ControlPlane.Tests/EvaluationTests.cs), [`AccessTests.cs`](../../../control-plane/tests/ControlPlane.Tests/AccessTests.cs), and [`SessionTests.cs`](../../../control-plane/tests/ControlPlane.Tests/SessionTests.cs): upload/list/detail/compare behavior, live ledger cost with adjustments and cross-tenant/cross-project exclusion, forced RLS and append-only SQL checks, role matrix, and cookie CSRF header checks.
6. Console evaluation screens under [`console/src/app/pages`](../../../console/src/app/pages) and routes in [`app.routes.ts`](../../../console/src/app/app.routes.ts).
7. [`evaluation.md`](../evaluation.md) and [`eval-dataset.json`](../../examples/eval-dataset.json): end-user instructions and sample dataset.

## What must stay true

| Rule | How it is kept |
| --- | --- |
| No questions, variable values, or model answers stored (INV-10) | `Result` and `UploadEvaluation` have no fields for prompts, variables, or answers, and `[JsonUnmappedMemberHandling(Disallow)]` rejects extra fields. Check details hold fixed labels or counts only. `--show-answers` prints to stderr and never writes to the result JSON |
| Cost comes from the ledger, never from the upload | `UploadEvaluation` accepts no cost field. On every read (`GET` list, detail, and compare), `LookupCostsAsync` sums `usage_entries` (including adjustments) by `request_id` and reports both `cost_micro_usd` and `cost_requests_found` |
| Cross-tenant and cross-project request IDs are ignored (INV-01) | `LookupCostsAsync` filters `usage_entries` by `tenant_id == tenant && project_id == project`; foreign request IDs contribute `0` micro-USD and are not counted in `cost_requests_found` |
| Evaluations are tenant-isolated and append-only (INV-01) | `evaluations` has forced RLS (`tenant_isolation`), composite FK `(tenant_id, project_id)`, and `SELECT, INSERT`-only grants for `tollgate_app` (updates and deletes fail in PostgreSQL). Every endpoint is in `AccessTests` and `SessionTests` (INV-16) |
| Technical failures stay apart from check failures | Timeouts, network errors, non-200 HTTP replies, malformed responses, and exhausted rate limits become `status: "error"`, never `"failed"`. Both `--baseline` and `CompareAsync` list errors apart from worse/better cases |
| Only runs of the exact same test set are compared | `test_set_sha256` hashes the exact dataset file bytes. `CompareAsync` returns `409 Conflict` when hashes differ; `tollgate-eval --baseline` refuses before sending any request |
| Limits and budgets apply like normal traffic | `tollgate-eval` uses a normal API key against `/v1/chat/completions`. Rate limits (`429`) wait for `Retry-After` (up to 5 retries); `budget_exceeded` stops immediately, sets `incomplete: true` and `stop_reason: "budget_exceeded"`, and still writes the partial result |
| Run size and upload payloads stay bounded | Both the CLI and the control plane enforce at most 3,000 total runs (`cases * repeat <= 3000`) and at most 1 MiB (`1,048,576` bytes) for the JSON payload (`413` on oversized upload) |

## Try it

```sh
python deploy/compose/up.py
```

Build the tool and run the sample dataset against the running gateway, following the [evaluation guide](../evaluation.md):

1. Build `tollgate-eval` from `gateway/` (`go build -o ../tollgate-eval ./cmd/tollgate-eval`).
2. Create a tenant, budget, project, and API key as in [Using Vectigal](../using-tollgate.md), and export `TOLLGATE_API_KEY`.
3. Run `./tollgate-eval --dataset docs/examples/eval-dataset.json --gateway http://127.0.0.1:18080 --repeat 2 --out baseline.json`. Inspect `baseline.json` to confirm it contains check outcomes, latencies, and `request_id`s, with zero prompt or answer text.
4. Upload `baseline.json` either with `--upload` (using `TOLLGATE_TOKEN`) or in the web console under the project's **Evaluations** tab. Open the run to see live cost pulled from the ledger (`cost_requests_found` matching the charged requests).
5. Run a second time against a changed prompt in `staging` (or with `--baseline baseline.json`) and open **Compare** in the console to inspect worse cases first, errors apart, cost and latency deltas, and the small-sample note.

## Questions to check

- Why does the control plane recompute cost from `usage_entries` on every `GET` instead of storing a cost total at upload time?
- What happens if an uploader puts a valid `request_id` from another project in the same tenant, or from another tenant, inside an evaluation JSON file?
- A run hits `429 rate_limited` on attempt 2, then `429 budget_exceeded` on case 3. How does `tollgate-eval` handle each one, and what ends up in the result JSON?
- Why does `UploadEvaluation` use `[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]` instead of ignoring unknown properties?
- If two runs have the same `test_set_name` (`"support-golden"`) but one case wording changed in Git, why do both `--baseline` and `GET .../compare/{other}` refuse to compare them?

## Known limits

- **Uploaded scores are self-reported.** Only the cost comes from the ledger; pass/fail results are what the uploader submitted. The control plane records `uploader_issuer`, `uploader_subject`, and an `evaluation.uploaded` audit event on every run.
- **Debugging an old failure requires re-running.** Because questions and answers are never stored, the console shows which case and check failed (e.g. `json_schema` or `contains`), not the text the model produced. Run `tollgate-eval --show-answers` locally to inspect replies.
- **Small test sets show clear regressions, not subtle quality differences.** The console displays a note next to comparisons reminding readers of sample-size limits; use `--repeat` for noisy models.
- **No model-as-judge gating.** Any optional model-graded score is outside the deterministic pass/fail decision by design ([ADR-0026](../../adr/0026-evaluation.md)).
- **Evaluation runs are never deleted yet.** Like `usage_entries` and `audit_events`, retention cleanup is not built yet.

What was tested is in the [Phase 8d evidence](../../evidence/phase-8.md#phase-8d).
