# Phase 8c Review Guide

The prompt registry lets teams store versioned prompt templates per project, roll out a new version to a percentage of traffic by environment, roll back without redeploying applications, and see cost by prompt and version in the ledger. The [design](../../architecture/console-and-prompts.md#8c-prompts) and [ADR-0025](../../adr/0025-prompt-registry.md) describe the rules and trade-offs.

## What was built

| Area | What changed |
| --- | --- |
| Contracts | Shared template examples ([`templates.json`](../../../contracts/prompts/templates.json)), optional `prompts` in [`snapshot.schema.json`](../../../contracts/snapshot/snapshot.schema.json), optional `prompt_id`/`prompt_version` in [`usage-event.schema.json`](../../../contracts/usage/usage-event.schema.json), and `prompt` on chat completions in [`gateway.v1.yaml`](../../../contracts/openapi/gateway.v1.yaml) |
| Gateway (Go) | Per-prompt isolated decoding, single-pass `{{name}}` template parsing at snapshot load, pre-checked size rendering, SHA-256 rollout bucketing, `X-Tollgate-Prompt-Version`, and prompt fields in logs, traces, and reservations |
| Control plane (.NET) | Tables `prompts`, `prompt_versions`, `prompt_rollouts` with forced RLS and append-only grants; `policy_counter.prompt_bytes`; `usage_entries.prompt_id` and `prompt_version`; prompt/version/rollout endpoints with `If-Match` and 1 MiB / 16 MiB caps; snapshot compilation; `group_by=prompt` and `prompt_version` |
| Console (Angular) | Prompt list and create, prompt detail with three environments and rollout history, new version editor with variable detection and role-order warning, version comparison, rollout/rollback with `412` conflict handling, plus prompt usage grouping and request lookup |
| End-to-end upgrade | [`upgrade.py`](../../../tests/e2e/upgrade.py) upgrades from `0.1.0`, serves a prompt, takes it out of use, drains usage events, and downgrades back to `0.1.0` |

## Workflow

A request with a prompt ID, from the gateway to the ledger:

![A request with a prompt, from the ID to the ledger](../../architecture/images/phase-8c-prompt.png)

## Reading order

1. [`templates.json`](../../../contracts/prompts/templates.json), [`snapshot.schema.json`](../../../contracts/snapshot/snapshot.schema.json), [`usage-event.schema.json`](../../../contracts/usage/usage-event.schema.json), and [`gateway.v1.yaml`](../../../contracts/openapi/gateway.v1.yaml): the contract shared by Go and .NET.
2. [`prompt.go`](../../../gateway/internal/policy/prompt.go) and [`prompt_test.go`](../../../gateway/internal/policy/prompt_test.go): per-prompt `jsontext.Value` decoding, template parsing, checked byte sizing before rendering, and SHA-256 bucketing.
3. [`request.go`](../../../gateway/internal/api/request.go), [`chat.go`](../../../gateway/internal/server/chat.go), [`admission.go`](../../../gateway/internal/admission/admission.go), and [`prompt_test.go`](../../../gateway/internal/server/prompt_test.go): strict `prompt` request validation, resolving and prepending once before routing/admission, `X-Tollgate-Prompt-Version`, and INV-10/INV-15 checks.
4. [`PromptTemplates.cs`](../../../control-plane/src/ControlPlane/Prompts/PromptTemplates.cs) and [`PromptEndpoints.cs`](../../../control-plane/src/ControlPlane/Prompts/PromptEndpoints.cs): version limits, `FOR UPDATE` locking on `policy_counter`, `If-Match` rollout sequences, idempotent rollouts, and 1 MiB / 16 MiB byte caps.
5. The [migration](../../../control-plane/src/ControlPlane/Data/Migrations/20261228021507_Prompts.cs): `prompts`, `prompt_versions`, `prompt_rollouts`, forced RLS (`tenant_isolation` and `compiler_read`), insert/select-only grants for versions and rollouts, `policy_counter.prompt_bytes`, and `usage_entries` prompt columns.
6. [`SnapshotCompiler.cs`](../../../control-plane/src/ControlPlane/Snapshots/SnapshotCompiler.cs), [`UsageEvent.cs`](../../../control-plane/src/ControlPlane/Usage/UsageEvent.cs), [`UsageEndpoints.cs`](../../../control-plane/src/ControlPlane/Usage/UsageEndpoints.cs), and [`RequestEndpoints.cs`](../../../control-plane/src/ControlPlane/Usage/RequestEndpoints.cs): omitting `prompts` when none are active, preserving non-ASCII letters in snapshot JSON, and grouping usage by prompt or prompt version.
7. [`PromptTests.cs`](../../../control-plane/tests/ControlPlane.Tests/PromptTests.cs) and [`AccessTests.cs`](../../../control-plane/tests/ControlPlane.Tests/AccessTests.cs): shared template contract, direct SQL immutability and RLS checks, concurrency, size caps, and role checks.
8. Console prompt screens under [`console/src/app/pages`](../../../console/src/app/pages), routes in [`app.routes.ts`](../../../console/src/app/app.routes.ts), and prompt display in [`usage.ts`](../../../console/src/app/pages/usage.ts) and [`request.ts`](../../../console/src/app/pages/request.ts).
9. [`upgrade.py`](../../../tests/e2e/upgrade.py): upgrade from `0.1.0`, prompt traffic, draining before downgrade, and returning to `0.1.0`.

## What must stay true

| Rule | How it is kept |
| --- | --- |
| One request uses one prompt version (INV-15) | `applyPrompt` picks the version and renders messages once before `choose` and `admit`. Retries, fallbacks, and mid-request snapshot swaps reuse the same built messages and version |
| A saved prompt version never changes (INV-17) | `tollgate_app` has `SELECT` and `INSERT` only on `prompt_versions` and `prompt_rollouts`; updates and deletes fail in PostgreSQL |
| No access to another tenant or project (INV-01) | All three prompt tables have forced RLS; every prompt endpoint joins `AccessTests`; the gateway returns the exact same `404 prompt_not_found` for foreign tenants, foreign projects, unknown prompts, and unused environments |
| No prompt text, variable values, or `rollout_key` in telemetry or audit (INV-10) | Audit logs store version numbers and `content_sha256` only; gateway errors name variable keys, never values; logs and traces carry `prompt_id` and `prompt_version` only, and metrics never use them as labels |
| Reservations cover built messages (INV-12) | `applyPrompt` builds the final messages before `choose` and `EstimateInput`, so routing, capability checks, and admission see the full prompt text |
| One broken prompt does not break the snapshot | Each entry of `prompts` is decoded alone from `jsontext.Value`; a broken prompt is blocked with `503 prompt_unavailable` and listed in `/policy`, while valid prompts and keys keep working |
| Snapshot growth stays bounded | `SetRolloutAsync` locks `policy_counter` first and enforces 1 MiB per tenant and 16 MiB across all tenants using serialized snapshot bytes. Shrinking or keeping the same size is always allowed |
| Compatibility with v0.1.0 | Without active prompts, snapshots omit `prompts` and usage events omit `prompt_id`/`prompt_version`, so v0.1.0 reads them unchanged |

## Try it

```sh
python deploy/compose/up.py
```

Open `http://localhost:18090` and sign in as in the [guide](../using-tollgate.md#the-same-in-a-browser), or follow the [prompt steps](../using-tollgate.md#use-a-stored-prompt) with `curl`.

1. Inside a project, open **Prompts** and create a prompt named `support-reply`.
2. Create version 1 with a system message containing `{{customer}}`. Notice the detected variable list.
3. Roll out version 1 to `production` (stable version 1), wait 6 seconds for the gateway to poll, and send a chat completion with `prompt.id: "support-reply"` and `variables: {"customer": "Kim"}` using `curl -i`. Check the response header `x-tollgate-prompt-version: 1`.
4. Create version 2, roll it out to 20% in `production`, and call the gateway with a fixed `rollout_key` to see sticky selection, then roll back to version 1.
5. Open **Usage** and group by prompt or prompt version, and open **Request lookup** with `x-request-id` to see the prompt ID and version recorded on the request.

## Questions to check

- Why does `SetRolloutAsync` lock `policy_counter` before checking the tenant's own 1 MiB limit and the global 16 MiB limit?
- A snapshot contains one valid prompt and one prompt with an invalid template. What happens to `/readyz`, `/policy`, calls to the broken prompt, and calls to the valid prompt?
- A rollout moves from 10% to 50% for the same `new_version`. Can a conversation with a fixed `rollout_key` move from the new version back to the stable version? What if `new_version` changes from 2 to 3?
- A template uses `{{big}}` 1,000 times and a client sends a 1 MiB value for `big`. Why does the gateway return `413` without allocating 1 GiB?
- Why must all usage events drain into the ledger before downgrading the control plane to `0.1.0`?

## Known limits

- **Prompt injection through variable values is not prevented.** Values are inserted literally in a single pass and cannot add a new message role, but user-supplied text can still try to override instructions.
- **Prompts belong to one project** and cannot be shared across projects.
- **Versions and rollouts are never deleted yet.** Taking a prompt out of use in all environments frees its snapshot bytes, while its history stays in PostgreSQL.
- **Rollout changes propagate on the snapshot poll interval** (about 5 seconds), so two gateways can briefly serve different percentages right after a change.
- **Without a `rollout_key`, each request draws independently.** A multi-turn conversation needs a stable `rollout_key` to stay on one version during a rollout.

What was tested is in the [Phase 8c evidence](../../evidence/phase-8.md#phase-8c).
