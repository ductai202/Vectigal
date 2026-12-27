# Tollgate AI

An enterprise, multi-tenant AI gateway that gives applications and AI agents one secure, observable, cost-governed interface to multiple LLM providers.

> **Status: Phase 9 done.** Phase 9 comes before Phase 8, as the [roadmap](docs/ROADMAP.md) explains. The Go gateway has adapters for OpenAI and Anthropic, tested with prepared responses. It has not been run against either real API yet. The control plane manages tenants, API keys, and versioned model routing, and running gateways pick up each change within seconds. Request, token, and concurrency limits hold across gateways, and a revoked key stops in about a second. Monthly budgets block before they are exceeded, apart from small estimation errors, and every charged attempt is in a ledger. Limits and the ledger recover from a killed gateway, an emptied Redis, and a stopped PostgreSQL. A model name can lead to several deployments, chosen by priority, cost, or latency, and a failed call is repeated or moves to the next one. A deployment that keeps failing is left alone for a while. Both services send metrics and traces, with a dashboard, tested alert rules, and runbooks. Three outages were played through and written up. Load tests on one laptop met the targets, see the [benchmark report](docs/benchmarks/README.md). The first release, [v0.1.0](https://github.com/ductai202/tollgate-ai/releases/tag/v0.1.0), has signed images and a Helm chart. The admin console, the prompt registry, and the evaluation are not built. Nobody has tested the security from outside, and it has only run in a Kubernetes cluster on one laptop and in CI, not on a real server, so the project is not ready for real use. See the [known limitations](#known-limitations).
>
> What has been tested, and how: [Phase 2](docs/evidence/phase-2.md), [Phase 3](docs/evidence/phase-3.md), and Phase [4a](docs/evidence/phase-4a.md), [4b](docs/evidence/phase-4b.md), [4c](docs/evidence/phase-4c.md), [5a](docs/evidence/phase-5a.md), [5b](docs/evidence/phase-5b.md), [5c](docs/evidence/phase-5c.md), [6a](docs/evidence/phase-6a.md), [6b](docs/evidence/phase-6b.md), [6c](docs/evidence/phase-6c.md), [7a](docs/evidence/phase-7a.md), [7b](docs/evidence/phase-7b.md), [7c](docs/evidence/phase-7c.md), [9a](docs/evidence/phase-9a.md), [9b](docs/evidence/phase-9b.md), and [9c](docs/evidence/phase-9c.md) evidence.

## Try it

With Docker running, from the repository root:

```sh
docker compose -f deploy/compose/compose.yaml up --build --detach
sh tests/e2e/smoke.sh
```

The [gateway README](gateway/README.md) shows how to send requests and trigger failures.

To run the whole system in a local Kubernetes cluster, with a demo in eight steps, follow [Kubernetes on your machine](deploy/README.md#kubernetes-on-your-machine). The published chart is described [below that](deploy/README.md#kubernetes-in-a-company).

To see everything together with a dashboard, traces, and alerts, follow [Telemetry](deploy/README.md#telemetry).

The [admin console design](docs/design/console/README.md) shows mockups of the planned console.

## Components

| Component | Stack | Responsibility |
| --- | --- | --- |
| [`gateway/`](gateway) | Go | Data plane: request handling, streaming, provider adapters, routing, admission control, failover |
| [`control-plane/`](control-plane) | C# / .NET | Tenants, API keys, policies, budgets, usage ledger, audit |
| [`console/`](console) | Angular | Administrative UI. **Not built yet**, planned for Phase 8 |
| [`contracts/`](contracts) | OpenAPI / JSON Schema | Public API and the policy-snapshot contract between the two planes |

Supporting infrastructure: PostgreSQL (authoritative state) and Redis (distributed admission control). Other infrastructure is added only when a workload justifies it.

The data plane never calls the control plane synchronously per LLM request. It serves traffic from versioned, validated policy snapshots.

## Known limitations

- **No call to the real OpenAI or Anthropic API was ever made.** The adapters are tested with answers written by hand from the documentation, and with one free model through OpenRouter.
- **Everything was measured on one laptop.** It is not known if three gateways do more than two.
- **In a sudden outage, some clients get an error** although a healthy provider is there: [91 of 101 in a test](docs/benchmarks/README.md#outage-in-the-middle-of-100-requests).
- **A provider that goes silent is noticed late:** after 60 seconds in a stream, and only at the deadline of 10 minutes without streaming.
- **Both services share one Redis account.** Separate rights for each are not possible yet, see T-13 in the [threat model](docs/security/threat-model.md#state-of-the-controls).
- **The autoscaler was never seen reacting to load,** and network rules were only tested in CI.
- **Alerts call nobody.** They are shown in Prometheus and Grafana.

Each design document lists more: [limits and ledger](docs/architecture/limits-and-ledger.md#known-limits), [routing](docs/architecture/routing-and-resilience.md#known-limits), [telemetry and load](docs/architecture/observability-and-load.md#known-limits), and [Kubernetes](docs/architecture/kubernetes.md#known-limits).

## Design documents

- [Product requirements](docs/PRD.md)
- [Architecture](docs/architecture/README.md), [API contract](docs/architecture/api-contract.md), and [data model](docs/architecture/data-model.md)
- [Invariants and failure scenarios](docs/architecture/invariants-and-failures.md)
- [Threat model](docs/security/threat-model.md)
- [Architecture decisions](docs/adr/README.md)
- [Roadmap, progress, and acceptance tests](docs/ROADMAP.md)
- Plans of [Phase 9](docs/plans/phase-9.md) and [Phase 8](docs/plans/phase-8.md)
- [Reading the gateway code as a C# developer](docs/guides/go-for-csharp-developers.md)
- [Phase 3 review guide, with diagrams](docs/guides/phase-3-review.md)
- [Phase 4 design](docs/architecture/control-plane.md) with diagrams in the review guides for [4a](docs/guides/phase-4a-review.md), [4b](docs/guides/phase-4b-review.md), and [4c](docs/guides/phase-4c-review.md)
- [Phase 5 design](docs/architecture/limits-and-ledger.md), with diagrams in the review guides for [5a](docs/guides/phase-5a-review.md), [5b](docs/guides/phase-5b-review.md), and [5c](docs/guides/phase-5c-review.md)
- [Phase 6 design](docs/architecture/routing-and-resilience.md), with diagrams in the review guides for [6a](docs/guides/phase-6a-review.md), [6b](docs/guides/phase-6b-review.md), and [6c](docs/guides/phase-6c-review.md)
- [Phase 7 design](docs/architecture/observability-and-load.md), with diagrams in the review guides for [7a](docs/guides/phase-7a-review.md), [7b](docs/guides/phase-7b-review.md), and [7c](docs/guides/phase-7c-review.md)
- [Phase 9 design](docs/architecture/kubernetes.md), with diagrams in the review guides for [9a](docs/guides/phase-9a-review.md), [9b](docs/guides/phase-9b-review.md), and [9c](docs/guides/phase-9c-review.md), and [how to install it in Kubernetes](deploy/README.md#kubernetes-on-your-machine)
- [Benchmark report](docs/benchmarks/README.md)
- [Runbooks](docs/runbooks/README.md), [incident reports](docs/incidents/README.md), and [the test of each failure](docs/architecture/failure-tests.md)

## Repository layout

```text
gateway/          Go data plane
control-plane/    .NET control plane
console/          Angular admin console, not built yet
contracts/        API and cross-service contracts
deploy/           Docker Compose, Helm chart, dashboard, and alert rules
tests/            End-to-end, Kubernetes, load, and mutation tests
docs/             Requirements, architecture, ADRs, runbooks, evidence
```

Unit and integration tests live next to the code they cover.

## Roadmap

| Phase | Scope | Status |
| --- | --- | --- |
| 0 | Repository and environment investigation | Done |
| 1 | PRD, architecture, ADRs, threat model, acceptance criteria | Done |
| 2 | Minimal Go gateway, fake provider, API contract | Done |
| 3 | Real provider adapters and streaming correctness | Merged. Test against the real APIs still open |
| 4 | .NET control plane, tenant and API-key management | Done |
| 5 | Distributed quotas, budgets, usage ledger | Done: limits (5a), budgets and ledger (5b), failures (5c) |
| 6 | Routing, retries, failover, circuit breakers | Done |
| 7 | Observability, fault injection, load testing | Done |
| 8 | Admin console, prompt registry, evaluation hooks | Not started |
| 9 | Kubernetes, Helm, CI/CD, documentation, demo | Done: chart (9a), updates (9b), release v0.1.0 (9c) |
| 10 | Optional: MCP, semantic cache, advanced governance | Not started |

## License

Copyright 2026 ductai202. Licensed under the [Apache License 2.0](LICENSE).
