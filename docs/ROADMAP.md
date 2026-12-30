# Roadmap and Acceptance

- Status: Approved on 2026-12-24
- Date: 2026-12-23

A phase is done when its acceptance tests pass in CI, its documentation is current, and its evidence is recorded. A phase starts only after the previous one is accepted. The developer allowed exceptions: Phase 4 and later were built while the live tests of Phase 3 were open.

## Progress

As of 2026-12-30. Phases 2–10 are merged and released. Phase 11 (multi-provider engine & Providers console, `v0.4.0`) is in progress.

| Phase | State | Evidence | Still open |
| --- | --- | --- | --- |
| 2 | Merged | [2](evidence/phase-2.md) | |
| 3 | Merged. The live tests passed in Phase 10b, so it can be accepted | [3](evidence/phase-3.md) | |
| 4 | Merged | [4a](evidence/phase-4.md#phase-4a), [4b](evidence/phase-4.md#phase-4b), [4c](evidence/phase-4.md#phase-4c) | |
| 5 | Merged | [5a](evidence/phase-5.md#phase-5a), [5b](evidence/phase-5.md#phase-5b), [5c](evidence/phase-5.md#phase-5c) | The estimate is too low for tools and Vietnamese at Anthropic ([numbers](adr/0012-token-estimation.md#measured)) |
| 6 | Merged | [6a](evidence/phase-6.md#phase-6a), [6b](evidence/phase-6.md#phase-6b), [6c](evidence/phase-6.md#phase-6c) | |
| 7 | Merged, waits for the developer's review | [7a](evidence/phase-7.md#phase-7a), [7b](evidence/phase-7.md#phase-7b), [7c](evidence/phase-7.md#phase-7c), [benchmarks](benchmarks/README.md) | [Decisions](#decisions-for-the-developer) |
| 9 | Merged and released as v0.1.0, waits for the developer's review | [9a](evidence/phase-9.md#phase-9a), [9b](evidence/phase-9.md#phase-9b), [9c](evidence/phase-9.md#phase-9c) | The autoscaler under real load |
| 8 | Merged (8a, 8b, 8c, and 8d) and released as v0.2.0 | [8a](evidence/phase-8.md#phase-8a), [8b](evidence/phase-8.md#phase-8b), [8c](evidence/phase-8.md#phase-8c), [8d](evidence/phase-8.md#phase-8d) | |
| 10 | Merged and released in v0.2.0 | [10](evidence/phase-10.md) | The Codespace was not tried, and the ledger was not compared with the usage pages of the providers |
| 11 | In progress (`v0.4.0`) | | Multi-provider engine (`openai_compatible`, `openrouter`, native `gemini`), `provider_accounts`, `provider-sync`, and `/providers` console screen |

### Decisions for the developer

1. How long to wait for a silent stream. Today it is 60 seconds ([incident](incidents/2026-12-26-provider-silent.md#still-open)).
2. ~~Requests without streaming, which notice a silent provider only after 10 minutes.~~ Solved in Phase 10a with a time limit for each model.
3. The numbers of the circuit, the retry budget, and the alerts. They are first values, and the [benchmark report](benchmarks/README.md) proposes one change.
4. ADRs [0006](adr/0006-gateway-foundations.md), [0007](adr/0007-provider-adapters.md), and [0012](adr/0012-token-estimation.md) are built and merged, but still have the status "Proposed". Some details in ADRs [0010](adr/0010-policy-versions.md) and [0011](adr/0011-policy-distribution.md), in [limits and ledger](architecture/limits-and-ledger.md), and in [Kubernetes](architecture/kubernetes.md) also wait for a review.

### Follow-ups after v0.2.0

1. **Redis ACLs and telemetry test stability:** Separate Redis accounts with least-privilege ACLs for the gateway and control plane (closing T-13 in the [threat model](security/threat-model.md#state-of-the-controls)), and widen or increase samples in `TelemetryTests.Only_a_part_of_the_requests_is_traced` so random sampling variance does not flake CI.
2. **Anthropic caching, token estimation, and long-context pricing:** Send Anthropic `cache_control` markers, improve input token estimation for Vietnamese text and tool calls ([ADR-0012](adr/0012-token-estimation.md#measured)), and support higher pricing tiers for long-context inputs.
3. **Data retention and partitioning:** Add retention and table partitioning policies for append-only tables (`usage_entries`, `audit_events`, and `evaluations`).
4. **Verify GitHub Codespaces:** Run a real Codespaces session end to end and remove the *"was not tried yet"* note from [`README.md`](../README.md).

## Changes proposed to the original plan

1. **Kubernetes before the console.** Phase 9 runs before Phase 8. Multi-replica behavior is core evidence. The console is not.
2. **CI and basic tracing start in Phase 2**, not Phases 9 and 7. Adding them late means early phases have no evidence.
3. **Administrators sign in with OIDC from Phase 4.** Building local passwords first would be throwaway security code. Per-tenant enterprise SSO stays P1.
4. **No message broker in v1.** See [ADR-0003](adr/0003-admission-and-ledger.md).
5. **No `organizations` table in v1.** See the [data model](architecture/data-model.md#why-there-is-no-organizations-table).

**Portfolio-complete** means Phases 2–7 and 9. Phases 8 and 10 are extensions, and the project is presentable without them.

## Phases

### Phase 2: Minimal gateway

The first vertical slice. See [below](#first-vertical-slice).

### Phase 3: Real providers and streaming correctness

- **Deliver:** OpenAI and Anthropic adapters, tool calls, conformance suite, provider difference notes.
- **Accept:**
  - The fake provider and both adapters pass the same conformance suite, using recorded and scrubbed fixtures.
  - A disconnect at every event boundary yields an explicit error (INV-06).
  - Every field in the OpenAI request schema is either honored or rejected (INV-11).
  - The official OpenAI Python and TypeScript SDKs complete, stream, call tools, and surface mid-stream errors through the gateway.
  - A manual, spend-capped live test is recorded for each provider.

### Phase 4: Control plane

- **Deliver:** tenants, projects, keys, RBAC, audit, snapshot compiler and distribution.
- **Accept:**
  - Cross-tenant tests cover every admin endpoint and the database layer (INV-01).
  - Go and .NET pass contract tests on shared snapshot fixtures.
  - An invalid snapshot is refused, and a rollback takes effect (FS-18).
  - Outage tests match the freshness table (INV-09).
  - Every privileged change has an audit event.

### Phase 5: Limits, budgets, and ledger

- **Deliver:** admission and settlement scripts, usage stream, ledger, sweeper, counter rebuild, fast revocation.
- **Accept:**
  - Concurrent load on several replicas never exceeds a counted limit (INV-04).
  - Killing a gateway at each step leaves a correct ledger (INV-08, FS-13).
  - Duplicate and reordered events charge once (INV-05).
  - An emptied Redis blocks admission until counters are rebuilt (FS-15).
  - Estimation error is measured and published, along with the resulting overspend bound.

### Phase 6: Routing and resilience

- **Deliver:** routing strategies, retries, fallback, circuit breakers, decision trace.
- **Accept:**
  - Property tests never find a hard-constraint violation (INV-02).
  - The same snapshot and health view always give the same decision.
  - Fault tests never mix output from two attempts (INV-07).
  - Under a provider outage, total attempts stay within the retry budget (FS-05).

### Phase 7: Observability, faults, and load

- **Deliver:** dashboards, alerts, runbooks, fault suite, k6 scripts, benchmark report.
- **Accept:**
  - Every failure scenario is automated, or has a recorded manual run.
  - Results for each quality target are published with raw data, **including those that miss**.
  - Three incident simulations are written up from actual runs.
  - The telemetry scan finds no canary string (INV-10).

### Phase 9: Kubernetes and delivery

- **Deliver:** Helm chart, probes, autoscaling, disruption budget, network policies, image scanning, demo script.
- **Accept:**
  - A clean local cluster installs from documented commands and passes smoke tests.
  - A rolling update under streaming load ends no stream silently (FS-21).
  - Limits hold across at least three gateway pods.
  - Rollback of the application, with its database, is demonstrated.

### Phase 8: Console, prompts, and evaluation

- **Deliver:** administrative workflows, prompt registry, evaluation runs with stated limitations.
- **Accept:** a tenant administrator can create a project, issue and revoke a key, set a budget, and see usage without using the API. A prompt version can be rolled out by percentage and rolled back.

### Phase 10: Correct costs, real providers, presentation

The [plan](plans/phase-10.md) replaced the first idea, which was an MCP proxy, semantic cache, PII detection, and SAML. It says why.

- **Deliver:** prices for cached input, running totals, a time limit for silent answers, clear costs of server errors, tests with real providers, a demo, and an article.
- **Accept:** the tests named in the plan pass, both providers were called for real, and somebody new can try the project without installing anything.

### Phase 11: Multi-provider engine and Providers console (`v0.4.0`)

- **Deliver:** shared provider catalog ([`contracts/providers/providers.json`](../contracts/providers/providers.json)), parameterized `openai_compatible` and `openrouter` adapters plus native `gemini` adapter without vendor SDKs, safe `base_url` prefixes, `TOLLGATE_ALLOW_INSECURE_LOCAL`, zero-secret `provider_accounts` and append-only `provider_account_credits` tables, passive 60s-TTL Redis telemetry, `provider-sync` CLI, atomic rotation, and the `/providers` console screen. See [ADR-0027](adr/0027-extensible-providers.md) and the [providers guide](guides/providers.md).

## First vertical slice

One request travels the full path through a real network, with no database, no Redis, and no .NET.

**In scope**

- Go gateway with `POST /v1/chat/completions` (streaming and not), `GET /v1/models`, and probes.
- A fake provider as a **separate process**. Scripts choose its latency, chunking, errors, and disconnect point.
- A policy snapshot loaded from a file, in the proposed schema, with one development key stored as a hash.
- Strict field validation, structured errors, request IDs, deadlines, and cancellation.
- OpenTelemetry traces and structured logs without content.
- OpenAPI document and snapshot JSON Schema in `contracts/`.
- CI: formatting, linting, race-enabled tests, vulnerability scan, and image build.

**Out of scope:** real providers, retries, routing choices, limits, key management.

**Acceptance tests**

| # | Test | Covers |
| --- | --- | --- |
| 1 | Streaming and non-streaming requests give the same content for the same script | FR-01, FR-02 |
| 2 | Events split at every byte position are parsed identically | FS-01 |
| 3 | A disconnect at each event boundary gives an error and no `[DONE]` | INV-06, FS-02 |
| 4 | A client disconnect cancels the provider request within 1 s and leaves no goroutine behind | FS-10 |
| 5 | A client that stops reading does not grow memory beyond the bound, and is disconnected | FS-11 |
| 6 | Missing, unknown, malformed, and expired keys return the same 401 | INV-03 |
| 7 | Unknown and unsupported fields are rejected by name | INV-11 |
| 8 | `SIGTERM` with active streams drains them, or ends them explicitly | FS-21 |
| 9 | Canary strings in prompts and keys do not appear in logs or traces | INV-10 |
| 10 | A snapshot file with an unlisted provider host is refused at startup | T-05 |

All run with the Go race detector.

## Scope risks

| Risk | Response |
| --- | --- |
| The plan is large for one developer | The portfolio-complete line above. Later phases are cut first |
| Two backends slow every feature | The snapshot contract keeps the gateway testable without the control plane |
| Provider APIs change | Adapters are tested against recorded fixtures, with a periodic live check. Capabilities are data, not code |
| Benchmarks on a laptop are noisy | Record the environment, repeat runs, publish spread, and avoid general claims |
| Go is new to the developer | Start with one small slice. Review concurrency and shutdown code explicitly |
| Real-provider costs | Hard spend caps on test accounts. The fake provider for everything else |

## Deferred, and what would change that

| Item | Revisit when |
| --- | --- |
| Kafka or RabbitMQ | Several independent consumers, or real job workloads |
| Service mesh, Kubernetes operators | Not planned |
| Semantic or response caching | A benchmark shows value, and the privacy design is approved |
| LLM-based routing | It beats deterministic policy in a measured evaluation |
| Multi-region operation | A single region is proven first |
| More providers | Two real adapters have passed conformance unchanged |
| OpenAI Responses API | The chat-completions subset is stable |

## Environment gaps

Checked on the development machine on 2026-12-23.

| Tool | Found | Needed | By |
| --- | --- | --- | --- |
| Go | 1.25.0 | 1.27 | Phase 2 |
| Docker | 24.0.6, daemon not running | Running, current version | Phase 2 |
| `golangci-lint` | Missing | Installed | Phase 2 |
| .NET SDK | 8.0.203 and a 10.0.400 preview | 10.0 stable | Phase 4 |
| k6 | 0.46.0 | Current version. 2.4.0 runs in Docker | Phase 7 |
| kubectl | 1.27.2 | Within one minor version of the cluster. 1.37.4 is installed | Phase 9 |
| Helm, kind | Missing | Helm 4.3.3 and kind 0.33.0 are installed | Phase 9 |
