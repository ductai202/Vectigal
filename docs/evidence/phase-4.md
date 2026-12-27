# Phase 4 Evidence

Each part was tested and recorded on its own: [4a](#phase-4a), [4b](#phase-4b), [4c](#phase-4c). A later part can close a gap that an earlier one names.

## Phase 4a

- Date: 2026-12-25
- Code: the commit that adds this file
- Environment: Windows 11 laptop. .NET SDK 10.0.405, Go 1.27.5, PostgreSQL 18 in Docker 24.0.6

**These are local runs. CI has not run on this code.** Part 4a covers identity only. Nothing here shows that the gateway accepts a key from the control plane in a running system.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Control-plane tests, with a real PostgreSQL | `dotnet test` in `control-plane/` | 139 of 139 pass |
| Gateway tests, Windows | `go test ./...` in `gateway/` | Pass |
| Known vulnerabilities in packages | `dotnet restore --locked-mode`, warnings are errors | None |
| Go lint of the changed package | `golangci-lint run`, v2.16.0 | 0 issues |
| Workflow files | `actionlint` | No problems |
| Deliberate breakage | One-time script, not in the repository | 46 of 46 caught |
| Real process with PostgreSQL | Manual, see below | Pass |

### Acceptance criteria

| Criterion | Tests |
| --- | --- |
| No access to another tenant through any endpoint (INV-01) | `Another_tenant_looks_like_nothing`, `Each_role_can_do_what_the_design_says`. `Every_endpoint_has_a_case` fails for a new endpoint without a case |
| No access to another tenant in the database (INV-01) | `DatabaseTests`, with direct SQL as the application's role |
| Every change has an audit event, in the same transaction (T-12) | `Every_change_is_recorded_newest_first`, `If_the_event_cannot_be_written_the_change_is_undone` |
| Secrets are shown once, and only the hash is stored (T-02, T-09) | `The_secret_is_shown_once_and_only_its_hash_is_stored`, `Secrets_and_tokens_never_reach_logs_or_audit` |
| Go and .NET hash a key in the same way | `Go_and_dotnet_hash_a_key_the_same_way`, `TestSharedKeyExample` |

### Manual run

The steps of the [control-plane README](../../control-plane/README.md), with the connection strings in environment variables in place of user secrets: migrate, create a token with `dotnet user-jwts`, create a tenant, a project, and a key. Then PostgreSQL was stopped: the API and `/readyz` gave 503, `/livez` gave 200, and both recovered when it started again. The log held no key and no password. A body of 70 kB gave 413.

### Found along the way

- A package that two others depend on, `Microsoft.Bcl.Cryptography` 10.0.2, has a known high-severity vulnerability. It is pinned to 10.0.16.
- PostgreSQL stores microseconds and .NET has more digits, so the first answer differed from later ones.
- A review found ten problems, and tests now cover nine. The most important: a key could be issued while its project was being disabled, a member's role could not be changed because the ETag was not visible, and a removed administrator could finish a request.
- The breakage runs showed four gaps in the tests, for example none that rotated a key while it was being revoked. All four are closed.

### Limits of this evidence

- **No real identity provider was used.** Tokens were signed locally with HS256. For production, only the settings are tested, not a login.
- If the identity provider is down when the control plane starts, valid tokens get 401. This is the tenth review finding, documented and not changed.
- The cost of row-level security and of one transaction per request was not measured.
- Without a database, the automated test uses a closed port. Stopping a running database was tried by hand only.
- The Linux race detector was not run again. The only change in Go is one test.

## Phase 4b

- Date: 2026-12-25
- Code: the commit that adds this file
- Environment: Windows 11 laptop. .NET SDK 10.0.405, Go 1.27.5, PostgreSQL 18 in Docker 24.0.6

These are local runs. Part 4b covers routing, versions, and the snapshot compiler. The gateway does not fetch snapshots yet, so nothing here shows a running gateway that uses one.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Control-plane tests, with a real PostgreSQL | `dotnet test` in `control-plane/` | 202 of 202 pass |
| Gateway policy tests, Windows | `go test ./internal/policy` in `gateway/` | Pass |
| Go lint of the changed package | `golangci-lint run`, v2.16.0 | 0 issues |
| Deliberate breakage | One-time script, not in the repository | 32 of 32 caught |

### Acceptance criteria

| Criterion | Tests |
| --- | --- |
| Go accepts what .NET compiles | `The_shared_compiled_example_is_current` writes and checks the file, `TestAcceptsWhatTheControlPlaneCompiles` parses it |
| Go and .NET refuse the same routing | `The_shared_invalid_routing_is_refused`, `TestRefusesTheSharedInvalidRouting` |
| Go and .NET agree on what providers can do | `Go_and_dotnet_agree_on_capabilities`, `TestSharedCapabilities` |
| Rollback works, and revives no key (INV-03) | `A_rollback_restores_routing_but_no_key_and_no_tenant_rule` |
| A version belongs to exactly one content (INV-13) | `Every_change_of_content_raises_the_version`, `A_change_during_the_read_belongs_to_the_next_version`, `A_version_number_always_belongs_to_its_content` |
| Routing is hidden from tenants (INV-01) | `Each_role_can_do_what_the_design_says`, `Routing_and_other_tenants_stay_hidden_from_a_tenant` |
| The migration works on a database in use | `Data_from_phase_4a_survives_and_old_keys_can_use_no_model` |

### Found along the way

- A review found eight problems, none critical. All are fixed. The most important: the migration could not be undone once routing was used and failed with an unclear error, and two tests that the design promised were missing or depended on luck.
- A draft that was valid when it was saved could be published after the rules became stricter. The gateway would then have refused every later snapshot, including revocations. It is now checked again when it is published.
- The first breakage run showed that no test noticed when a publisher read the current version before it waited for the lock. A test now covers it.

### Limits of this evidence

- The limit of 1 MiB for the routing document is set but has no automated test, because the test server does not enforce body limits.
- The speed of the compiler with many keys was not measured.

## Phase 4c

- Date: 2026-12-25
- Code: the commit that adds this file
- Environment: Windows 11 laptop. .NET SDK 10.0.405, Go 1.27.5, PostgreSQL 18 in Docker 24.0.6

These are local runs with the scripted fake provider. No real provider was called.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Control-plane tests, with a real PostgreSQL | `dotnet test` in `control-plane/` | 212 of 212 pass |
| Gateway tests, Windows, without the race detector | `go test ./...` in `gateway/` | Pass |
| Gateway tests, Linux container, with the race detector | `go test -race ./...` | Pass, after one fix below |
| Go lint | `golangci-lint run`, v2.16.0 | 0 issues |
| Whole system in containers | `python tests/e2e/policy.py` | Pass |
| Deliberate breakage, new or changed cases only | `python tests/mutation/run.py <names>` | All caught |

The full list of breakages runs in CI.

### Acceptance criteria

| Criterion | Tests |
| --- | --- |
| Outage follows the freshness table (INV-09) | `TestFreshnessDuringAnOutage`, `TestTheExactLimits`, `TestServesOnlyWithCurrentPolicy`. The whole-system run stops the control plane until policy is stale |
| An invalid snapshot is refused (FS-18) | `TestKeepsThePolicyInForceWhenAnUpdateIsRefused`, `TestRefusedUpdatesLetThePolicyExpire` |
| A rollback takes effect | The whole-system run |
| One request uses one version (INV-13) | `TestOneRequestUsesOneSnapshot` |
| One broken model does not stop the rest | `TestOneBrokenModelIsSwitchedOffAlone`, and the whole-system run |

In the whole-system run, a new key worked after 3.1 s and a revoked key stopped after 3.1 s. These are single runs on a laptop, not a measured bound.

### Found along the way

- A review found no critical problem, but two important defects. With HTTP/2, one silent connection could block every poll until the policy expired. Time while a machine sleeps did not count towards the age of the policy. Both are fixed.
- The review also showed five safeguards that no test protected. Each now has a test and a deliberate breakage, except the sleeping machine.
- The first CI run failed: the race detector found that a test changed its fake control plane while the poller read it. Only the test was wrong. It now uses a lock.

### Limits of this evidence

- The 15-minute limit is tested with a fake clock, not in the whole-system run.
- Nobody put a real machine to sleep. The second clock is covered by reasoning only.
- The connection to providers also uses HTTP/2 without a health check. It may have the first defect too. This was not tested.
