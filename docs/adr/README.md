# Architecture Decision Records

One file per decision, named `NNNN-short-title.md`. Copy [`template.md`](template.md) to start.

Every ADR has Advantages, Trade-offs, and Implementation sections. Accepted ADRs are not rewritten: missing detail may be added, but a change of decision needs a later ADR that supersedes it.

## Records

| ADR | Decision | Status |
| --- | --- | --- |
| [0001](0001-control-and-data-plane.md) | Separate control and data planes, joined by pulled snapshots | Accepted |
| [0002](0002-revocation.md) | Revoke keys through the admission check | Accepted |
| [0003](0003-admission-and-ledger.md) | Admission in Redis, ledger in PostgreSQL | Accepted |
| [0004](0004-failover-commit-points.md) | Allow failover only before content commit | Accepted, in part changed by 0023 |
| [0005](0005-strict-compatibility.md) | Reject what cannot be honored | Accepted |
| [0006](0006-gateway-foundations.md) | Standard library gateway, and a separate fake provider | Proposed |
| [0007](0007-provider-adapters.md) | Provider adapters over plain HTTP | Proposed |
| [0008](0008-tenant-isolation.md) | Isolate tenants in the application and in PostgreSQL | Accepted |
| [0009](0009-administrator-access.md) | OIDC sign-in, with roles kept in the control plane | Accepted |
| [0010](0010-policy-versions.md) | One routing document, explicit publishing, and one version sequence | Accepted |
| [0011](0011-policy-distribution.md) | How a gateway takes over policy, and what it does with a broken part | Accepted |
| [0012](0012-token-estimation.md) | Estimate tokens from bytes, and correct afterwards | Proposed |
| [0013](0013-redis-server.md) | Redis 8, with only the commands that Valkey has too | Accepted |
| [0014](0014-routing-rules.md) | Route by fixed rules, with hard rules first | Accepted |
| [0015](0015-circuits-and-retry-budget.md) | One circuit and one retry budget per deployment, in each gateway | Accepted |
| [0016](0016-telemetry.md) | Send metrics and traces with OTLP, without a collector | Accepted |
| [0017](0017-load-tests.md) | Measure on one machine, with a steady arrival rate and a small reference in ASP.NET Core | Accepted |
| [0018](0018-helm-chart.md) | One Helm chart that takes only the names of Secrets, and always uses TLS | Accepted |
| [0019](0019-updates-and-network-rules.md) | Updates replace one pod at a time, and network rules are always on | Accepted |
| [0020](0020-releases.md) | A tag publishes signed images and a chart, without a signing key | Accepted |
| [0021](0021-budget-totals.md) | Keep the totals of the ledger with a trigger | Accepted |
| [0022](0022-prices-with-four-numbers.md) | A price has up to four numbers | Accepted |
| [0023](0023-server-errors-follow-the-provider.md) | Server errors cost what the provider says | Accepted |
| [0024](0024-console-sign-in.md) | Keep the console's session on the server, and no tokens anywhere | Accepted |
| [0025](0025-prompt-registry.md) | Let the gateway build messages from a prompt ID | Accepted |
| [0026](0026-evaluation.md) | Evaluate through the gateway with a tool, and store only scores | Accepted |
| [0027](0027-extensible-providers.md) | Extensible providers without provider SDKs | Accepted |

## Backlog

Each is written at the start of the phase that needs it.

| Topic | Current leaning | Phase |
| --- | --- | --- |
| Response caching | None in v1 | 10 |
