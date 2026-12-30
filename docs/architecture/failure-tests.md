# Failure Tests

Which automated test covers each [invariant](#invariants) and each [failure scenario](invariants-and-failures.md#failure-scenarios). The links were made by reading the test code. The evidence of [Phase 7b](../evidence/phase-7.md#phase-7b), and of [Phase 9b](../evidence/phase-9.md#phase-9b) for Kubernetes, says which of them were run.

**Full** means the tests check the expected behavior. **Partial** means a part of it is not checked.

Where the tests are:

- Go tests: under `gateway/`, named here as `package.Test`. `server`, `sse`, `admission`, `api`, `policy`, `provider`, and `distribution` are in `gateway/internal/`, and `tollgate-eval` is in `gateway/cmd/tollgate-eval/`.
- .NET tests: [`control-plane/tests/ControlPlane.Tests`](../../control-plane/tests/ControlPlane.Tests), named as `Class.Method`.
- End to end: [`policy.py`](../../tests/e2e/policy.py), [`telemetry.py`](../../tests/e2e/telemetry.py), [`faults.py`](../../tests/e2e/faults.py), [`upgrade.py`](../../tests/e2e/upgrade.py), and, in Kubernetes, [`updates.py`](../../tests/e2e/updates.py).
- Recorded by hand: the [incidents](../incidents/README.md).
- Alert rules: [`alerts_test.yml`](../../deploy/observability/alerts_test.yml), named by the case.

## Invariants

The main tests for each [invariant](invariants-and-failures.md#invariants), not all of them.

| ID | Tests |
| --- | --- |
| INV-01 | `AccessTests.Another_tenant_looks_like_nothing`, `DatabaseTests.A_query_without_a_filter_sees_only_its_tenant`, `DatabaseTests.A_row_cannot_be_written_into_another_tenant`, `PromptTests.Prompt_tables_have_forced_rls_tenant_isolation_and_compiler_read`, `EvaluationTests.Evaluations_table_has_forced_rls_and_is_append_only_for_app_role`, `EvaluationTests.Live_ledger_cost_includes_adjustments_and_excludes_other_tenants_and_projects`, `server.TestPromptNotFoundIdenticalAcrossIsolationCases` |
| INV-02 | `policy.TestNoDecisionBreaksAHardRule` |
| INV-03 | `policy.TestAuthenticate`, `server.TestAcceptance06InvalidKeysLookTheSame`, `admission.TestAMarkerRevokesAtEveryScope`, `PromptTests.Compiled_snapshot_omits_prompts_when_unused_and_keeps_key_revocation_on_rollback`. The time is in the [benchmarks](../benchmarks/README.md) |
| INV-04 | `admission.TestGatewaysTogetherNeverPassALimit`, `server.TestGatewaysShareOneConcurrencyLimit`, `updates.py` (`one_limit`) |
| INV-05 | `BudgetTotalTests`, `admission.TestClosingChargesOnceAndWritesOneEvent`, `UsageTests.Every_attempt_is_charged_once_however_often_and_in_whatever_order_events_arrive` |
| INV-06 | `server.TestAcceptance03InterruptedStreamIsNeverComplete`, `server.TestConformanceCutAtEveryEventBoundary` |
| INV-07 | `server.TestOutputOfTwoAttemptsNeverMixes` |
| INV-08 | `server.TestChargesWhatWasReallyUsed`, the tests in `server/cost_test.go`, `admission.TestSweepChargesWhatNobodyClosed`, `updates.py` (`killed`) |
| INV-09 | `distribution.TestFreshnessDuringAnOutage`, `distribution.TestTheExactLimits` |
| INV-10 | `server.TestAcceptance09TelemetryHoldsNoSecretsOrContent`, `server.TestPromptINV10CanaryAndTelemetry`, `AuditTests.Secrets_and_tokens_never_reach_logs_or_audit`, `PromptTests.Audit_events_have_hashes_and_zero_template_text`, `tollgate-eval.TestRunnerHappyPathAndPrivacy`, `tollgate-eval.TestCLIEndToEndOutUploadBaselineAndSecretHygiene`, `telemetry.py` |
| INV-11 | `api.TestEveryOpenAIFieldIsHonoredOrRejected`, `provider.TestAnthropicHonorsOrRefusesEveryField` |
| INV-12 | `server.TestEveryAttemptHasItsOwnReservation`, `server.TestPromptReservationCoversBuiltMessages`, `policy.py` |
| INV-13 | `server.TestEveryRequestRecordsPolicyVersion`, `server.TestOneRequestUsesOneSnapshot` |
| INV-14 | `server.TestOutputOfTwoAttemptsNeverMixes`, which includes tool calls. The gateway has no code that runs a tool |
| INV-15 | `server.TestRetryAndFallbackKeepPromptVersionAndMessages`, `server.TestSnapshotSwapMidRequestKeepsStartingPromptVersion` |
| INV-16 | `SessionTests` (cookie without console header and cross-origin checks, including `A_signed_in_administrator_can_upload_and_read_evaluations_only_with_the_header`) |
| INV-17 | `PromptTests.Published_prompt_versions_and_rollouts_cannot_be_changed_or_deleted_by_app_role` |

## Provider and stream

| ID | Tests | Coverage | Remark |
| --- | --- | --- | --- |
| FS-01 | `sse.TestReaderIsIndependentOfReadBoundaries`, `server.TestAcceptance02ByteByByteStream` | Full | |
| FS-02 | `server.TestAcceptance03InterruptedStreamIsNeverComplete`, `server.TestConformanceCutAtEveryEventBoundary`, `server.TestChargesWhatWasReallyUsed` ("cut after output") | Full | |
| FS-03 | `server.TestProviderFailuresBeforeAnyOutput` ("silent stream"), `server.TestAStreamThatGoesWrongEndsTheProviderCall` ("silent after some output"), `server.TestASilentProviderOpensTheCircuit`, [incident](../incidents/2026-12-26-provider-silent.md) | Full | Without streaming: `server.TestASilentAnswerEndsAtItsLimit`, if the deployment has a limit |
| FS-04 | `server.TestKeepAliveDuringSilence`, `server.TestASlowStreamIsNotMistakenForASilentProvider` | Full | |
| FS-05 | `server.TestEveryFormOfRetryAfterIsHonored`, `server.TestOnlyTheSameDeploymentIsWaitedFor`, `server.TestRetriesStopWhenTheirBudgetIsUsedUp`, `server.TestWhatCountsAsAFailure` | Full | The retry budget is tested with 503, not 429 |
| FS-06 | `server.TestWhatCountsAsAFailure` (no funds: at once), `server.TestEachFailureIsRepeatedOnlyWhereItMay` ("no funds"), `server.TestAnAccountWithoutFundsOpensForEveryProvider` | Full | |
| FS-07 | `server.TestOneProbeAtATimeUntilThreeSucceed`, `server.TestAnOpenCircuitWaitsLongerEachTime` | Full | Tested on the circuit itself, not with traffic through the gateway |
| FS-08 | `server.TestChargesWhatWasReallyUsed` ("answer without usage", "stream without usage") | Full | |
| FS-09 | `sse.TestReaderRejectsOversizedEvents`, `server.TestOversizedProviderOutputIsRefused`, `server.TestAcceptance03InterruptedStreamIsNeverComplete` ("malformed_after"), `server.TestAStreamThatGoesWrongEndsTheProviderCall` ("event that is too large") | Full | |

## Client

| ID | Tests | Coverage | Remark |
| --- | --- | --- | --- |
| FS-10 | `server.TestAcceptance04ClientDisconnectCancelsProvider`, `server.TestAClientThatLeavesIsStillSettled`, `admission.TestClosingReturnsTheLeaseAndTheUnusedTokens` | Full | Lease release is tested apart from the disconnect |
| FS-11 | `server.TestAcceptance05StalledClientIsBoundedAndDisconnected` | Full | |
| FS-12 | `server.TestDeadlineDuringStream`, `server.TestProviderFailuresBeforeAnyOutput` ("slow non-streaming reply"), `server.TestALongWaitIsLeftToTheClient`, `server.TestAcceptance04ClientDisconnectCancelsProvider` | Partial | HTTP has no deadline of the client. When its time is up, it leaves, and the call is cancelled. The gateway's own deadline is checked before the wait for a retry, not before a first attempt |

## Platform

| ID | Tests | Coverage | Remark |
| --- | --- | --- | --- |
| FS-13 | `admission.TestSweepChargesWhatNobodyClosed`, `tests/e2e/policy.py` (`failures`: kills the gateway), and in Kubernetes `tests/e2e/updates.py` (`killed`) | Full | |
| FS-14 | `server.TestARefusedAdmissionNeverReachesTheProvider`, `admission.TestWithoutRedis`, `server.TestSettlementIsTriedAgain`, `server.TestShutdownMakesOneLastAttemptAndSaysWhatIsLeft`, `tests/e2e/policy.py` (`failures`: stops Redis), `tests/e2e/faults.py` (`slow`: a stream ends while Redis is silent, and is charged later) | Full | |
| FS-15 | `admission.TestNobodyIsAdmittedUntilCountersAreRebuilt`, `BudgetCounterTests.After_a_loss_the_counters_are_rebuilt_at_every_scope_and_then_marked`, `BudgetCounterTests.When_redis_is_emptied_under_traffic_the_counters_are_right_again`, `BudgetCounterTests.After_a_loss_nobody_is_admitted_before_the_markers_of_the_last_day_are_back`, `tests/e2e/policy.py` (`failures`) | Full | |
| FS-16 | `tests/e2e/faults.py` (`failover`: a copy that is behind takes over during traffic), `BudgetCounterTests.A_wrong_counter_is_repaired_and_reported_without_its_name`, [incident](../incidents/2026-12-26-redis-failover.md) | Full | Only charges that were not yet in the ledger are lost, so those of about the last second |
| FS-17 | `distribution.TestFreshnessDuringAnOutage`, `distribution.TestTheExactLimits`, `server.TestServesOnlyWithCurrentPolicy`, `tests/e2e/policy.py` (`scenario`: stops the control plane until `stale`), [incident](../incidents/2026-12-26-control-plane-away.md) | Full | The 20 minutes in real time are a recorded run, not a test in CI |
| FS-18 | `distribution.TestKeepsThePolicyInForceWhenAnUpdateIsRefused`, `distribution.TestRefusedUpdatesLetThePolicyExpire`, alert case "one of two gateways has an old policy: fires" | Full | The alert comes when the policy is 5 minutes old, not at once. The log has an error at once |
| FS-19 | `admission.TestTooManyWaitingEventsStopAdmission`, `BudgetCounterTests.Too_many_waiting_events_are_reported_also_without_postgresql`, `TelemetryTests.Waiting_events_and_their_age_are_known_while_the_ledger_is_away`, alert cases "more than 10,000 events: fires" and "oldest event more than 5 minutes: fires" | Full | The cap is tested with a small value, not 100,000 |
| FS-20 | `admission.TestALateCloseCorrectsTheSweep`, `BudgetCounterTests.Events_that_wait_count_once` | Full | |
| FS-21 | `server.TestAcceptance08ShutdownDrainsActiveStreams`, `server.TestAcceptance08ShutdownEndsLongStreamsExplicitly`, `tests/e2e/faults.py` (`rolling`: two gateways are replaced under streaming load), and in Kubernetes `tests/e2e/updates.py` (`rolling`) | Full | |
| FS-22 | `UsageTests.While_postgresql_is_away_events_wait_and_none_is_lost`, `StartupTests.Without_a_database_the_api_answers_503`, `tests/e2e/policy.py` (`failures`: pauses PostgreSQL, and tries a change) | Full | A change can wait 60 seconds for its 503 |

## Slow Redis

Not one of the 22 scenarios. The [Phase 7 design](observability-and-load.md#7b-faults) lists it as open.

| Case | Tests | Coverage | Remark |
| --- | --- | --- | --- |
| Redis is slow | `tests/e2e/faults.py` (`slow`), `server.TestASilentRedisIsNotWaitedForLong`, `admission.TestASilentRedisLeavesTheOutcomeOpen`, `admission.TestALostAnswerIsNotAskedAgain` | Full | Pauses of 0.4 s only cost time. During one of 4 s, requests are refused after 1 s |

## Prompts (Phase 8c)

Covers every row of the [Phase 8c failure table](console-and-prompts.md#8c-prompts).

| Case | Tests | Coverage | Remark |
| --- | --- | --- | --- |
| Retry or fallback during a rollout keeps one version and identical messages | `server.TestRetryAndFallbackKeepPromptVersionAndMessages` | Full | Tested at 50% without `rollout_key` across fallback and retry |
| New snapshot arrives during a request | `server.TestSnapshotSwapMidRequestKeepsStartingPromptVersion` | Full | Swaps snapshot between attempt 1 and attempt 2 |
| 1 MiB variable referenced 1,000 times refuses with 413 before allocating | `policy.TestRenderSizeOverflowRefusedBeforeAllocating`, `server.TestPromptVariableErrorsAndBuiltSizeLimit` | Full | Checks `runtime.MemStats` stays under 64 KiB |
| Variable containing `{{other}}` stays literal | `policy.TestRenderVariableSubstitutionAndErrors`, `policy.TestTemplatesContract`, `PromptTests.Shared_valid_templates_parse_and_render_as_specified` | Full | Single-pass substitution on both sides |
| Go and .NET disagree or a snapshot contains a broken prompt | `policy.TestTemplatesContract`, `PromptTests.Shared_valid_templates_parse_and_render_as_specified`, `PromptTests.Shared_invalid_templates_are_refused`, `policy.TestBrokenPromptIsIsolatedFromRestOfSnapshot`, `server.TestBrokenPromptReturns503WhileValidPromptSucceeds` | Full | Broken prompt returns `503 prompt_unavailable` alone; valid prompts and `/readyz` stay up |
| Upgrade from `0.1.0`, use a prompt, drain, and downgrade back to `0.1.0` | `tests/e2e/upgrade.py` | Full | Verifies `usage_rejects == 0`, ledger matches `budget_totals`, and no policy problem |
| Concurrent rollout changes | `PromptTests.Rollouts_concurrency_idempotency_rollback_and_history` | Full | Enforces `If-Match` sequence (`412` on stale ETag) |
| Rollback after 10% and 50%, after promotion, and repeated rollbacks | `PromptTests.Rollouts_concurrency_idempotency_rollback_and_history` | Full | Always writes the full target state; identical state is idempotent |
| Tenant 1 MiB and global 16 MiB snapshot size caps | `PromptTests.Size_limits_1mib_tenant_16mib_global_dedup_disabled_and_shrink_always_allowed`, `PromptTests.Snapshot_bytes_matches_serialized_snapshot_version_for_utf8_emoji_and_markup` | Full | Dedupes shared versions per prompt; shrinking is always allowed |
| Prompt text tries to override instructions | Documented limit | N/A | Variables stay inside their message and cannot add a role |

## Evaluation (Phase 8d)

Covers every row of the [Phase 8d failure table](console-and-prompts.md#8d-evaluation) and the upload/comparison guards.

| Case | Tests | Coverage | Remark |
| --- | --- | --- | --- |
| Rate limit (`429`) honors `Retry-After` and records `"error"` after exhaustion | `tollgate-eval.TestRunnerRateLimit429RetriesWithRetryAfterAndExhaustion`, `tollgate-eval.TestParseRetryAfterHeaderAndMedianLatencyAndCaseStatus` | Full | Retries up to 5 times using numeric or HTTP-date `Retry-After` (capped at 60 s); exhausted attempt gets `status: "error"`, `error_code: "rate_limited"` |
| Budget exhausted (`429 budget_exceeded`) stops immediately and marks run incomplete | `tollgate-eval.TestRunnerBudgetExceededStopsImmediately` | Full | Stops remaining cases/attempts, sets `incomplete: true` and `stop_reason: "budget_exceeded"`, and still writes the result |
| Technical failure recorded as `"error"`, never `"failed"`, and shown apart in comparison | `tollgate-eval.TestRunnerTechnicalFailuresAreErrorsNotFailures`, `EvaluationTests.Compare_orders_worse_then_better_then_errors_apart_with_cost_and_latency_deltas` | Full | Covers timeout, network error, non-200 HTTP, and malformed JSON; comparison puts `errors` apart from `worse` and `better` |
| Cross-tenant or cross-project `request_id` yields `$0` cost | `EvaluationTests.Live_ledger_cost_includes_adjustments_and_excludes_other_tenants_and_projects` | Full | `LookupCostsAsync` filters `usage_entries` by `(tenant_id, project_id)` and sums adjustments |
| Cross-tenant/cross-project evaluation access, forced RLS, and append-only grants | `AccessTests`, `EvaluationTests.Evaluations_table_has_forced_rls_and_is_append_only_for_app_role` | Full | `tollgate_app` has `SELECT` and `INSERT` only; updates and deletes fail in PostgreSQL |
| Mismatched dataset hash (`test_set_sha256`) refused | `EvaluationTests.Compare_orders_worse_then_better_then_errors_apart_with_cost_and_latency_deltas`, `tollgate-eval.TestCompareBaseline`, `tollgate-eval.TestCLIEndToEndOutUploadBaselineAndSecretHygiene` | Full | Control plane returns `409 Conflict`; CLI `--baseline` refuses before sending any request |
| 1 MiB payload cap and 3,000-answer cap | `tollgate-eval.TestMarshalResultEnforcesOneMiBLimit`, `tollgate-eval.TestRunnerRefusesOver3000TotalRunsBeforeSendingAnyRequest`, `EvaluationTests.Upload_validation_rejects_unknown_fields_oversized_body_and_over_3000_runs` | Full | Oversized upload returns `413`; `cases * repeat > 3000` is refused before any gateway call and rejected with `400` on upload |
| Unknown JSON fields rejected in datasets and uploads | `tollgate-eval.TestParseDatasetValidationErrors`, `EvaluationTests.Upload_validation_rejects_unknown_fields_oversized_body_and_over_3000_runs` | Full | Enforces no questions, answers, or arbitrary fields can be smuggled into stored results |
| Somebody uploads false scores | Documented limit | N/A | `uploader_issuer`, `uploader_subject`, and an `evaluation.uploaded` audit event are recorded; only cost comes from the ledger |

## Extensible providers (Phase 11)

Shared catalog and validation vectors live in [`contracts/providers/providers.json`](../../contracts/providers/providers.json), tested by both the Go gateway and the .NET control plane.

| Case | Expected behavior |
| --- | --- |
| SSRF path traversal (`..` segments) in `base_url` | Rejected by both control plane and gateway validation |
| Percent-encoded path separator (`%2f`) in `base_url` | Rejected by both control plane and gateway validation |
| Plain `http://` without `TOLLGATE_ALLOW_INSECURE_LOCAL=true` (or on cloud providers `openrouter`, `gemini`, `openai`, `anthropic`) | Rejected; only `openai_compatible` with explicit opt-in and host in `TOLLGATE_PROVIDER_HOSTS` allows plain HTTP |
| `402 OutOfFunds` response from provider | Circuit opens immediately and request fails over to the next eligible deployment before output commits; attempt is recorded as `charged: nothing`, `reason: refused` |
| Free model (`price = 0`) with closed budget (`monthly_budget_micro_usd = 0`) | Request is still refused by the closed budget gate rather than silently bypassing admission |
| Redis health/RPM/TPM telemetry TTL expiry or slow/unavailable Redis | Passive keys expire after 60 s automatically; publish is non-blocking so request latency and availability are unaffected |
| CRLF injection or forbidden headers (`Authorization`, `Cookie`, `Host`) in deployment `headers` | Rejected by both control plane and gateway against the per-provider allowlist (`HTTP-Referer`, `X-Title`) |
| Concurrent `provider_accounts` / `policy_versions` rotation with stale ETag | Returns `412 Precondition Failed` without overwriting concurrent edits |
