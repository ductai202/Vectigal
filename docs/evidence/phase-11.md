# Phase 11 Evidence: Extensible Providers & Operations Console

- Date: 2026-12-30
- Code: branch `phase-11-providers` (released as `v0.4.0`)
- Environment: Windows 11 laptop, Docker Engine, Go 1.27.5 (`golangci-lint` v2.16.0), .NET 10, Node.js 24.24.0, Angular 22.3, Playwright with installed Chrome, PostgreSQL 18, Redis 8, Dex 2.46.1

The model provider in E2E runs is the scripted fake, and Dex is the identity provider. No paid API keys or real company accounts were used.

## Results

| Check | Command | Result |
| --- | --- | --- |
| Gateway tests with race detector | `go test -race -count=1 ./...` in `gateway/` | 10 of 10 packages pass |
| Gateway linter | `golangci-lint run` in `gateway/` | 0 issues |
| Control-plane formatting | `dotnet format --no-restore --verify-no-changes --exclude src/ControlPlane/Data/Migrations` | 0 issues |
| Control-plane provider & routing tests | `dotnet test` (`ProviderAccountTests`, `ProviderCatalogTests`, `RoutingTests`) | 81 of 81 pass (re-verified after review fixes; full Phase 11 targeted suite 339+ pass) |
| Console unit & component tests | `npx prettier --check . && npx ng build && npx ng test --watch=false` in `console/` | 194 of 194 pass (28 test files) |
| Rolling upgrade & downgrade (`0.1.0` -> new -> `0.1.0`) | `python -u tests/e2e/upgrade.py` | All checks pass; totals match ledger across upgrade and downgrade |
| Full system in Chrome (Playwright + axe) | `python -u tests/console/run.py` | 19 of 19 pass (6.0 minutes; 32 screens × 2 languages × 2 looks × 2 widths, axe WCAG 2.2 AA and zero horizontal overflow), no secret in any service log |
| Documentation & link checker | `node check.mjs` | 0 broken links, tables, mermaid, or JSON blocks |

## Screenshots

![Providers and models overview showing live gateway health, remaining credits, and alias failover chain](images/phase-11-providers.png)

![Provider account detail showing the credit toll-gate lane and append-only top-up history](images/phase-11-provider-detail.png)

## Acceptance criteria

| Criterion | Where |
| --- | --- |
| Shared provider catalog (`fake`, `openai`, `anthropic`, `openai_compatible`, `openrouter`, `gemini`) validated identically in Go and .NET | [`provider_catalog_test.go`](../../gateway/internal/policy/provider_catalog_test.go), [`ProviderCatalogTests.cs`](../../control-plane/tests/ControlPlane.Tests/ProviderCatalogTests.cs) |
| Safe `base_url` path prefix validation (`..`, `.`, `%`, `?`, `#`, trailing `/`, >8 segments rejected) and `TOLLGATE_ALLOW_INSECURE_LOCAL` gating plain `http://` | [`policy.go`](../../gateway/internal/policy/policy.go), [`RoutingRules.cs`](../../control-plane/src/ControlPlane/Routing/RoutingRules.cs) |
| Free model (`price = 0`) passes with positive budget, blocks with `budget = 0`, and fails over on `402`/`429` without mixed output (INV-07) | [`conformance_test.go`](../../gateway/internal/server/conformance_test.go) (`TestConformanceFreeModelBudgetAndOpenRouterFailover`) |
| Native Gemini streaming requires `finishReason` before `[DONE]` (ADR-0007), surfaces mid-stream errors, and groups parallel `functionResponse` parts in one `user` turn | [`gemini_test.go`](../../gateway/internal/provider/gemini_test.go) |
| Non-blocking Redis health & rate-limit reporting (`last_seen_unix`, `"usable"`, 60s TTL) consumed by Control Plane `gateways_reporting` | [`health_report_test.go`](../../gateway/internal/server/health_report_test.go), [`ProviderAccountTests.cs`](../../control-plane/tests/ControlPlane.Tests/ProviderAccountTests.cs) |
| Zero raw API keys in PostgreSQL (INV-10), append-only `provider_account_credits` (`SELECT, INSERT` only), Platform-Admin RBAC, `412` conflict handling, and atomic `/rotate` | [`ProviderAccountTests.cs`](../../control-plane/tests/ControlPlane.Tests/ProviderAccountTests.cs), [`AccessTests.cs`](../../control-plane/tests/ControlPlane.Tests/AccessTests.cs), [`SessionTests.cs`](../../control-plane/tests/ControlPlane.Tests/SessionTests.cs) |
| `provider-sync` rejects unlimited OpenRouter keys (`limit_remaining: null`) and non-USD DeepSeek balances, blocks redirects, escapes `accountID` | [`main_test.go`](../../gateway/cmd/provider-sync/main_test.go) |

## Limits of this evidence

- Live external API calls to OpenRouter, Groq, DeepSeek, Gemini, and Ollama were not executed in CI (no real API keys are used); behavior is verified against unit, contract, and scripted-fake conformance tests.
- `helm` CLI is not installed on the local Windows laptop; Helm chart template changes (`gateway.allowInsecureLocal`) are verified by GitHub Actions `kubernetes` workflow.
- Only Chrome was tested in Playwright; Vietnamese copy in `/providers` was not reviewed by a second person.
