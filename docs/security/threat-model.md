# Threat Model

- Status: Approved on 2026-12-24
- Date: 2026-12-23

Method: STRIDE per trust boundary, cross-checked against the OWASP API Security Top 10 (2023) and the OWASP Top 10 for LLM Applications (2025). This is a design review by the project itself. Nobody has tested the system from outside. What is built is in [State of the controls](#state-of-the-controls).

## Assets

1. Provider credentials: direct financial loss if leaked.
2. Prompt and response content: may contain confidential data.
3. Tenant API keys.
4. Policy, budgets, and residency rules.
5. Usage ledger and audit trail.

## Trust boundaries

1. Client to gateway: untrusted input.
2. Gateway to provider: responses are untrusted too.
3. Administrator to control plane.
4. Gateway to control plane and Redis: internal, but authenticated.
5. Control plane to PostgreSQL.

## Threats and controls

| ID | Threat | Category | Control | Phase |
| --- | --- | --- | --- | --- |
| T-01 | Stolen or guessed API key | Spoofing | 256-bit secrets, expiry, rotation, scopes, revocation, limits per key | 2, 4, 5 |
| T-02 | Key database leak | Information disclosure | Only SHA-256 hashes are stored. A fast hash is suitable because secrets are random, not chosen by people | 4 |
| T-03 | Access to another tenant's objects by ID (API1) | Elevation of privilege | Tenant-scoped authorization, composite keys, row-level security | 4 |
| T-04 | Tenant administrator gains platform rights (API5) | Elevation of privilege | Separate role sets, deny by default, tests for every endpoint | 4 |
| T-05 | Gateway made to call an internal address (API7, SSRF) | Tampering | Tenants cannot supply URLs. Hosts must be on a gateway-local allowlist. Redirects are disabled. HTTPS only, except the fake provider in development | 2, 3 |
| T-06 | Forged or altered policy snapshot | Tampering | Authenticated TLS channel, validation, and the local host allowlist, which a snapshot cannot extend | 4 |
| T-07 | Runaway usage (API4, LLM10) | Denial of service | Size limits, enforced output limits, rate and concurrency limits, budgets, deadlines | 2, 5 |
| T-08 | Slow or oversized streams exhaust memory | Denial of service | Bounded buffers, write timeouts, header and body timeouts | 2 |
| T-09 | Secrets or prompts leak into telemetry (LLM02) | Information disclosure | Field allowlist for logs, bounded labels for metrics, canary scan over logs, traces, and metrics in CI | 2, 7 |
| T-10 | Provider error text reveals account details | Information disclosure | Errors are mapped. The raw text is not logged | 3 |
| T-11 | Data sent to a disallowed region or retention class | Information disclosure | Hard routing filter. Property tests | 6 |
| T-12 | Administrator denies making a change | Repudiation | Audit event in the same transaction. The application role cannot update or delete it | 4 |
| T-13 | Direct write to Redis changes budgets or revocations | Tampering | Network policy, Redis ACLs per service, TLS, reconciliation against the ledger | 5, 9 |
| T-14 | Model output triggers harmful actions (LLM05, LLM06) | Elevation of privilege | The gateway never executes tools. Clients must validate tool calls, and the documentation says so | 3 |
| T-15 | Compromised dependency or image | Tampering | Pinned versions and actions, dependency and image scanning, minimal non-root images | 2, 9 |
| T-16 | Key probing through differing errors or timing | Information disclosure | One identical 401. Constant-time hash comparison | 2 |

## State of the controls

Checked against the code on 2026-12-27. "Built" means that the control exists and that the named tests cover it.

| ID | State | Where it is tested |
| --- | --- | --- |
| T-01 | Built | `KeyTests`, `RevocationTests`, `LimitTests`, `TestAuthenticate`. Scopes are the models that a key may use |
| T-02 | Built | `The_secret_is_shown_once_and_only_its_hash_is_stored` |
| T-03 | Built | `Another_tenant_looks_like_nothing`, `DatabaseTests` |
| T-04 | Built | `Each_role_can_do_what_the_design_says`. `Every_endpoint_has_a_case` fails for a new endpoint without a case |
| T-05 | Built | `TestParseBlocksOnlyTheDeploymentThatThisGatewayMayNotCall`, `TestRedirectsAreNotFollowed`. In Kubernetes, network rules also block the address of cloud metadata, but that was only checked in the rendered chart |
| T-06 | Built | `SnapshotEndpointTests`, `TestParseRejectsUnsafeSnapshots`, `TestNewRefusesUnsafeAddresses` |
| T-07 | Built | `admission_test.go`, `TestRequestBodyLimit`, `TestAClientCannotReserveMoreThanTheModelCanProduce` |
| T-08 | Built | `TestAcceptance05StalledClientIsBoundedAndDisconnected`, `TestSlowRequestBodyTimesOut`, and the [benchmarks](../benchmarks/README.md) |
| T-09 | Built | `TestAcceptance09TelemetryHoldsNoSecretsOrContent`, `Secrets_and_tokens_never_reach_logs_or_audit`, and the search in `tests/e2e/telemetry.py` |
| T-10 | Built | `TestConformanceErrorAfterEveryEvent`, `TestConformanceRefusedCalls` |
| T-11 | Built | `TestNoDecisionBreaksAHardRule` |
| T-12 | Built | `If_the_event_cannot_be_written_the_change_is_undone`, `History_and_ownership_cannot_be_changed` |
| T-13 | **Partly** | TLS, network rules, and the comparison with the ledger exist. **Redis accounts for each service do not:** the gateway can only send a password and no user name, so in every setup here both services use the default account, which has all rights. Whoever has the password can change every counter, remove a revocation until the next snapshot, and **add false usage events, which then stay in the ledger**. The comparison repairs budget counters that differ from the ledger, but no false entry, and no counter of a rate or of parallel calls |
| T-14 | Built | The gateway has no code that runs a tool. The [API contract](../architecture/api-contract.md#provider-differences) tells clients to check tool calls |
| T-15 | **Partly** | Both services, images, and packages are scanned in CI, and images are minimal and not root. Only the release workflow pins its actions to a commit. The other workflows use version tags, and so do the base images |
| T-16 | Built | `TestAcceptance06InvalidKeysLookTheSame`. The comparison takes constant time in the code, but the timing was not measured |

## Accepted risks in v1

- **Prompt injection (LLM01) is not detected.** The gateway limits the damage through scopes, budgets, and not executing tools.
- **A revoked key's active streams are not cut off.** They end within the 10-minute request deadline.
- **A compromised gateway** can read the provider credentials mounted into it and the traffic it handles.
- **Administrators can see usage metadata**, including times, models, and token counts.
- **No PII detection.** If added in Phase 10, it will not be described as complete.

Residency control means choosing where a request is sent, based on the provider's documented regional endpoints. The gateway cannot verify what a provider does internally.
