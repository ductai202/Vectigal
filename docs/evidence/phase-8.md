# Phase 8 Evidence

Each part is tested and recorded on its own. So far: [8a](#phase-8a), [8b](#phase-8b), [8c](#phase-8c), and [8d](#phase-8d).

## Phase 8a

- Date: 2026-12-27
- Code: the commit that adds this file
- Environment: Windows 11 laptop with 8 CPUs, Docker 24.0.6. Node.js 24.24.0, Angular 22.3, Playwright 1.66.1 with the installed Chrome. PostgreSQL 18, Redis 8, Dex 2.46.1. For Kubernetes: kind 0.33.0 with Kubernetes 1.37.0

The model provider is the scripted fake, and Dex is the identity provider. No real company account was used.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Control-plane tests, with real PostgreSQL and Redis | `dotnet test` in `control-plane/`, in parts | 467 of 467 pass |
| Functions and components of the console | `npm test` in `console/` | 40 of 40 pass |
| The whole system, used in Chrome | `python tests/console/run.py` | 10 of 10 pass, in 2 minutes with the images already built |
| Rendered chart, and the lint of Helm | `python tests/helm/chart.py` | 9 of 9 pass |
| New cluster, then the smoke test with a sign-in to the console | `python deploy/kind/up.py`, `python tests/e2e/cluster.py` | Installed in 299 seconds, 11 of 11 checks pass. This ran before the last fixes to the console, which changed no server code |
| The start for a person | `python deploy/compose/up.py` | The console answers, and `--down` removes its password file |

### Acceptance criteria

| Criterion of 8a | Where |
| --- | --- |
| Sign in, create a project, issue a key, call a model with it, revoke it, and see the call refused | First test in [`console.spec.ts`](../../tests/console/console.spec.ts), in one browser |

| Rule or failure | What was seen |
| --- | --- |
| INV-01, no access to another tenant | A link to a project of another tenant shows nothing of it. The application's role reads no foreign session with direct SQL |
| INV-10, no key in a log or in the browser | After the dialog, the key is not in the page, its address, or the storage of the browser. The logs of all services have no key, password, client secret, token, or sign-in code |
| INV-16, another website cannot act | The cookie without the header gives 401. The server gives no other origin a permission to send the header |
| Two control planes | In Kubernetes, a sign-in went through both, and the session worked on both |
| The session ends while a form is open | The form keeps its text, and goes on after signing in in a new tab |
| The answer with a new key is lost | The console says so, does not try again, and the list shows the key |
| Everybody can use it | axe finds nothing against WCAG 2.2 AA on four screens, in both languages and looks, at 1280 and 360 pixels, nor on the pages and dialogs of signing in and of a new key. The issue form can be reached and left with the keyboard |

![The projects of a tenant in the running console](images/phase-8a-projects.png)

### Found along the way

- **The table for the framework's keys had no row-level security.** A test that looks at every table found it.
- **Chrome closes a dialog after a few presses of Escape, also if the page refuses.** So a new key could disappear before it was copied. An independent review found it by trying. The browser test now presses it five times.
- **Cancel did not cancel.** During a request, it closed the form, but the server still issued the key, and nobody heard of it. The same review found this, and one more case where the list was old after a lost answer. Each has a test that failed first.
- **A gate looked open although the tenant was closed.** The state of the tenant now counts too.
- **Dex wants to write a file when it starts,** and the container may not write. It now starts without that step.

### Limits of this evidence

- Only Chrome. Safari refuses secure cookies on `http://localhost`, so there it needs HTTPS also for a trial.
- axe finds only a part of all accessibility problems. No person with a screen reader has tried it.
- Signing out ends the session here, and not at the identity provider.
- The Vietnamese texts were not checked by a second person.

## Phase 8b

- Date: 2026-12-27
- Code: the commit that adds this section
- Environment: the same laptop and versions as in [8a](#phase-8a)

The model provider is the scripted fake, and Dex is the identity provider.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Control-plane tests, with real PostgreSQL and Redis | `dotnet test` in `control-plane/`, in two disjoint parts (`--filter-not-class` and `--filter-class` for `BudgetCounterTests`, `UsageTests`, `TelemetryTests`) | 475 of 475 pass (423 + 52) |
| Control-plane formatting | `dotnet format --no-restore --verify-no-changes --exclude src/ControlPlane/Data/Migrations` in `control-plane/` | 0 issues |
| Functions and components of the console | `npx prettier --check . && npx ng build && npx ng test --watch=false` in `console/` | 108 of 108 pass |
| The whole system, used in Chrome | `python -u tests/console/run.py` | 16 of 16 pass (15.4 minutes on the local laptop), no secret in any service log |

### Acceptance criteria

| Criterion of 8b | Where |
| --- | --- |
| Two browsers edit one limit, and the second sees the conflict | [`console.spec.ts`](../../tests/console/console.spec.ts) (`two people change the same limits, and the second one decides`) and [`limits.spec.ts`](../../console/src/app/pages/limits.spec.ts) |
| Routing is published and rolled back, and `chat` still works afterwards | [`console.spec.ts`](../../tests/console/console.spec.ts) (`the platform publishes the routing, and rolls it back`) and [`routing.spec.ts`](../../console/src/app/pages/routing.spec.ts) |
| Viewer sees no button the server refuses; members and audit log; request lookup; new tenant to limits | [`console.spec.ts`](../../tests/console/console.spec.ts), 16 browser tests against the real stack |
| Every screen can be read in light and dark looks, English and Vietnamese, at 1280 and 360 pixels, with axe WCAG 2.2 AA and zero horizontal overflow | [`console.spec.ts`](../../tests/console/console.spec.ts) (`every screen can be read...`, 23 screens × 2 languages × 2 looks × 2 widths) |

| Rule | What was seen |
| --- | --- |
| INV-01, no access to another tenant | The new endpoint is in the access table. A request of another tenant and an unknown one get the same `404` body (verified in [`UsageReportTests.cs`](../../control-plane/tests/ControlPlane.Tests/UsageReportTests.cs)) |
| The lookup shows the real cost | A corrected attempt has its corrected cost, a held one says that it is uncertain, and an unsampled or broken `trace_parent` keeps `trace_id` null |
| No silent overwrite on `412` | Two browsers on limits, plus component tests for `EditProject`, `EditKey`, `TenantForm`, `MembersPage`, `DraftPage`, and `LimitsPage`, show both versions and never resend by themselves |
| No stale cross-tenant mutation | Route changes while requests are in flight ignore late replies and close open dialogs |

![The limits screen with the budget gate](images/phase-8b-limits.png)

![The usage of one month](images/phase-8b-usage.png)

### Limits of this evidence

- Only Chrome. Safari refuses secure cookies on `http://localhost`, so there it needs HTTPS also for a trial.
- axe finds only a part of all accessibility problems. No person with a screen reader has tried it.
- The Vietnamese texts were not checked by a second person.

## Phase 8c

- Date: 2026-12-28
- Code: the commit that adds this section
- Environment: the same laptop and versions as in [8a](#phase-8a), plus Go 1.27 and `golangci-lint` v2.16.0

The model provider is the scripted fake, and Dex is the identity provider.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Gateway tests with race detector | `go test -race ./...` in `gateway/` | 8 of 8 packages pass |
| Gateway linter | `golangci-lint run` in `gateway/` | 0 issues |
| Control-plane tests, with real PostgreSQL and Redis | `dotnet test` in `control-plane/` | 541 of 541 pass (46 of 46 in `PromptTests` re-verified after review fixes) |
| Control-plane formatting | `dotnet format --no-restore --verify-no-changes --exclude src/ControlPlane/Data/Migrations` in `control-plane/` | 0 issues |
| Functions and components of the console | `npx prettier --check . && npx ng build && npx ng test --watch=false` in `console/` | 164 of 164 pass |
| The whole system, used in Chrome | `python -u tests/console/run.py` | 17 of 17 pass (27 screens × 2 languages × 2 looks × 2 widths, axe WCAG 2.2 AA and zero horizontal overflow), no secret in any service log |
| Rolling upgrade and downgrade (`0.1.0` → new → `0.1.0`) | `python -u tests/e2e/upgrade.py` | All checks pass: `0.1.0` gateway refuses new fields, upgraded gateway serves prompt v1 and records `prompt_id`/`prompt_version` in ledger, downgrade to `0.1.0` preserves totals (286 micro-USD) |

![A prompt with its rollout lane, versions, and history](images/phase-8c-prompt.png)

### Acceptance criteria

| Criterion of 8c | Where |
| --- | --- |
| Shared template contract parses and renders identically in Go and .NET | [`policy/prompt_test.go`](../../gateway/internal/policy/prompt_test.go) (`TestTemplatesContract`) and [`PromptTests.cs`](../../control-plane/tests/ControlPlane.Tests/PromptTests.cs) (`Shared_valid_templates_parse_and_render_as_specified`, `Shared_invalid_templates_are_refused`) |
| 20% rollout, sticky `rollout_key` monotonicity, fallback keeps one version (INV-15), and rollback reaches a running gateway | [`policy/prompt_test.go`](../../gateway/internal/policy/prompt_test.go) (`TestPickVersionBucketingMonotonicityAndFormula`), [`server/prompt_test.go`](../../gateway/internal/server/prompt_test.go) (`TestRetryAndFallbackKeepPromptVersionAndMessages`, `TestSnapshotSwapMidRequestKeepsStartingPromptVersion`), [`PromptTests.cs`](../../control-plane/tests/ControlPlane.Tests/PromptTests.cs), and [`tests/e2e/upgrade.py`](../../tests/e2e/upgrade.py) |
| Saved prompt versions and rollouts never change (INV-17), forced RLS isolates tenants (INV-01), and every new endpoint enforces roles | [`PromptTests.cs`](../../control-plane/tests/ControlPlane.Tests/PromptTests.cs) (`Published_prompt_versions_and_rollouts_cannot_be_changed_or_deleted_by_app_role`, `Prompt_tables_have_forced_rls_tenant_isolation_and_compiler_read`) and [`AccessTests.cs`](../../control-plane/tests/ControlPlane.Tests/AccessTests.cs) |
| Template text, variable values, and `rollout_key` never reach logs, traces, metrics, errors, or audit (INV-10) | [`server/prompt_test.go`](../../gateway/internal/server/prompt_test.go) (`TestPromptINV10CanaryAndTelemetry`) and [`PromptTests.cs`](../../control-plane/tests/ControlPlane.Tests/PromptTests.cs) (`Audit_events_have_hashes_and_zero_template_text`) |
| Size limits (32 KiB version, 1 MiB/tenant, 16 MiB global, `MaxRequestBytes` built messages) and isolated broken-prompt handling | [`policy/prompt_test.go`](../../gateway/internal/policy/prompt_test.go), [`server/prompt_test.go`](../../gateway/internal/server/prompt_test.go), and [`PromptTests.cs`](../../control-plane/tests/ControlPlane.Tests/PromptTests.cs) |

### Limits of this evidence

- Only Chrome for console browser checks. Safari refuses secure cookies on `http://localhost`.
- Prompt injection through variable values is not prevented; variables stay inside their message and cannot add a role.
- The Vietnamese prompt UI texts were not checked by a second person.

## Phase 8d

- Date: 2026-12-28
- Code: the commit that adds this section
- Environment: the same laptop and versions as in [8c](#phase-8c)

The model provider is the scripted fake, and Dex is the identity provider.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Evaluation CLI tests (Go, with race detector & linter) | `go test -race -count=1 ./cmd/tollgate-eval/...` and `golangci-lint run ./cmd/tollgate-eval/...` in `gateway/` | 16 of 16 test functions pass (`dataset_test.go`, `checks_test.go`, `runner_test.go`, `baseline_upload_cli_test.go`), `0 issues` in `golangci-lint` |
| Control-plane evaluation, access, session, migration, database, and contract tests | `dotnet test` in `control-plane/` (`EvaluationTests`, `AccessTests`, `SessionTests`, `MigrationTests`, `DatabaseTests`, `StartupTests`) + `dotnet format --no-restore --verify-no-changes --exclude src/ControlPlane/Data/Migrations` | 252 of 252 pass (6 of 6 in `EvaluationTests` re-verified after review fixes), 0 formatting issues |
| Functions and components of the console | `npx prettier --check . && npx ng build && npx ng test --watch=false` in `console/` | 182 of 182 pass (26 test files) |
| The whole system, used in Chrome | `python -u tests/console/run.py` | 18 of 18 pass (6.7 minutes; 30 screens × 2 languages × 2 looks × 2 widths, axe WCAG 2.2 AA and zero horizontal overflow), no secret in any service log |

![Comparing two evaluation runs with worse cases first, technical errors apart, and live ledger cost](images/phase-8d-compare.png)

### Acceptance criteria

| Criterion of 8d | Where |
| --- | --- |
| Golden dataset parsing, exact raw-byte `test_set_sha256`, all seven deterministic checks, and sample dataset validity | [`dataset_test.go`](../../gateway/cmd/tollgate-eval/dataset_test.go), [`checks_test.go`](../../gateway/cmd/tollgate-eval/checks_test.go), and [`runner_test.go`](../../gateway/cmd/tollgate-eval/runner_test.go) (`TestExampleDatasetIsValid`) |
| A worse prompt/run is found by comparison, and `--baseline` ends with a non-zero exit code; mismatched dataset hashes are refused | [`baseline_upload_cli_test.go`](../../gateway/cmd/tollgate-eval/baseline_upload_cli_test.go) (`TestCompareBaseline`, `TestCLIEndToEndOutUploadBaselineAndSecretHygiene`) and [`EvaluationTests.cs`](../../control-plane/tests/ControlPlane.Tests/EvaluationTests.cs) (`Compare_orders_worse_then_better_then_errors_apart_with_cost_and_latency_deltas`) |
| Questions, variable values, answers, and secrets never enter result JSON or uploads (INV-10); unknown JSON fields are rejected | [`runner_test.go`](../../gateway/cmd/tollgate-eval/runner_test.go) (`TestRunnerHappyPathAndPrivacy`), [`baseline_upload_cli_test.go`](../../gateway/cmd/tollgate-eval/baseline_upload_cli_test.go), and [`EvaluationTests.cs`](../../control-plane/tests/ControlPlane.Tests/EvaluationTests.cs) (`Upload_validation_rejects_unknown_fields_oversized_body_and_over_3000_runs`) |
| Live ledger cost includes adjustments and ignores cross-tenant and cross-project `request_id`s (INV-01); `evaluations` has forced RLS and `SELECT, INSERT`-only grants | [`EvaluationTests.cs`](../../control-plane/tests/ControlPlane.Tests/EvaluationTests.cs) (`Live_ledger_cost_includes_adjustments_and_excludes_other_tenants_and_projects`, `Evaluations_table_has_forced_rls_and_is_append_only_for_app_role`), [`AccessTests.cs`](../../control-plane/tests/ControlPlane.Tests/AccessTests.cs), and [`SessionTests.cs`](../../control-plane/tests/ControlPlane.Tests/SessionTests.cs) |
| Rate-limit `Retry-After`, `budget_exceeded` stop (`incomplete: true`), technical `"error"` separation, and 1 MiB / 3,000-run caps | [`runner_test.go`](../../gateway/cmd/tollgate-eval/runner_test.go) and [`EvaluationTests.cs`](../../control-plane/tests/ControlPlane.Tests/EvaluationTests.cs) |

### Limits of this evidence

- Uploaded pass/fail scores are self-reported by the uploader; only cost is sourced from the ledger, and uploader identity is recorded on the run and in the audit log.
- Small test sets detect clear regressions, not subtle quality differences; the console shows a sample-size note next to comparisons.
- Because questions and answers are not stored, diagnosing why an old case failed requires re-running `tollgate-eval --show-answers` locally.
