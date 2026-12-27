# Phase 8 Evidence

Each part is tested and recorded on its own. So far: [8a](#phase-8a) and [8b](#phase-8b).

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
