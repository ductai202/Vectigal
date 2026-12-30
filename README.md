# Vectigal

**One gateway between your applications and the LLM providers.** It decides who may call which model, reserves the money for each call before it starts, moves to another provider when one fails, and records every cost.

[![gateway](https://github.com/ductai202/tollgate-ai/actions/workflows/gateway.yml/badge.svg?branch=main)](https://github.com/ductai202/tollgate-ai/actions/workflows/gateway.yml)
[![control plane](https://github.com/ductai202/tollgate-ai/actions/workflows/control-plane.yml/badge.svg?branch=main)](https://github.com/ductai202/tollgate-ai/actions/workflows/control-plane.yml)
[![kubernetes](https://github.com/ductai202/tollgate-ai/actions/workflows/kubernetes.yml/badge.svg?branch=main)](https://github.com/ductai202/tollgate-ai/actions/workflows/kubernetes.yml)
[![release](https://img.shields.io/github/v/release/ductai202/tollgate-ai)](https://github.com/ductai202/tollgate-ai/releases)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

[Quick start](#quick-start) · [How to use it](#how-to-use-it) · [Results](#results) · [Known limitations](#known-limitations) · [Documentation](#documentation) · [Roadmap](#roadmap)

![Applications call the Vectigal gateways. The gateways route across OpenAI, Anthropic, OpenRouter, Gemini, and OpenAI-compatible providers, check limits and report live health in Redis, and fetch policy from the control plane, which stores policy, ledger, provider accounts, credits, and audit logs in PostgreSQL](docs/architecture/images/overview.svg)

> [!NOTE]
> This is a portfolio project, not a product. It works and is tested, but it has only run on one laptop and in CI, and nobody has tested its security from outside. The web console covers most daily administration. A few tasks, and everything for scripts, use the Admin API.
>
> *Vectigal* (Latin for customs toll / public ledger) was formerly named *Tollgate AI*. The repository slug, container image names, Helm chart name, database roles, headers, and `TOLLGATE_*` environment variables keep their original names so upgrades from `v0.1.0` remain compatible.

## What it does

| | |
| --- | --- |
| **One API for several providers** | Applications use the chat completions of OpenAI, with streaming and tool calls. A model name can route to OpenAI, Anthropic, OpenRouter, Gemini, or any OpenAI-compatible endpoint (DeepSeek, Groq, vLLM, Ollama), and change without a new version of the application |
| **Budgets that hold** | Money is reserved before each call and corrected after it. Limits for requests, tokens, and parallel calls are shared by all gateways |
| **Fallback without mixed answers** | Another provider takes over only before the first word reaches the client. A provider that keeps failing is left alone for a while |
| **No silent failure** | A stream that failed ends with an error. Without `[DONE]`, an answer is never complete, even if a gateway was killed |
| **Tenants that stay apart** | Separate projects, keys, roles, and data rules, checked in the application and again in PostgreSQL |
| **Quick revocation** | A stolen key normally stops on all gateways in about half a second |
| **A ledger, not a guess** | Each charged attempt is one entry that nobody can change. It says if the cost was estimated or reported by the provider |
| **Ready to operate** | Metrics, traces, a dashboard, alert rules, and a runbook for each alert. Prompts and keys never reach them |

## Use cases

| Situation | What Vectigal does |
| --- | --- |
| Several teams share one provider account, and nobody knows who spends what | Each team gets a project, keys, and a budget. The report shows the cost by project, key, model, or day |
| A program with an error calls a model all night | Its key has a limit for requests and money. It stops there, and the others go on |
| The provider is down | The same model name continues with another provider, if that one supports everything in the request |
| A model should be replaced | An administrator publishes a new version of the routing, and can go back to the old one |
| Data of a customer must stay in the EU, or must not be stored | The tenant only gets deployments with that region and that rule for storage |
| A key was published by mistake | It is revoked in one call, or rotated without a gap |

## Quick start

You need Docker. This starts one gateway with a fake provider, so it costs nothing and needs no account:

```sh
git clone https://github.com/ductai202/tollgate-ai.git
cd tollgate-ai
docker compose -f deploy/compose/compose.yaml up --build --detach
```

Then use it like OpenAI, here with `pip install openai`. The key is public on purpose and only works with the fake provider:

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:8080/v1", api_key="tgw_k_dev_" + "de" * 32)

for chunk in client.chat.completions.create(
    model="chat-default",
    messages=[{"role": "user", "content": "Hello"}],
    stream=True,
):
    if chunk.choices:
        print(chunk.choices[0].delta.content or "", end="")
```

To stop it: `docker compose -f deploy/compose/compose.yaml down`.

| To see more | Command | Guide |
| --- | --- | --- |
| The whole system in your browser, with nothing to install | [Open a Codespace](https://codespaces.new/ductai202/tollgate-ai) with 4 cores. This is new and **was not tried yet**. It uses the free hours of your GitHub account | [First steps](docs/guides/using-tollgate.md) |
| Failures on purpose | A message that starts with `fake:` | [Gateway](gateway/README.md#trigger-failures) |
| The whole system with a dashboard and traces | `python tests/e2e/telemetry.py --keep` | [Telemetry](deploy/README.md#telemetry) |
| Three gateways in Kubernetes, as a video | [Watch 4 minutes](docs/demo.mp4), without sound | |
| The same on your machine | `python deploy/kind/up.py`, then `python deploy/kind/demo.py` | [Kubernetes on your machine](deploy/README.md#kubernetes-on-your-machine) |
| The published, signed chart in your own cluster | `helm install` | [Kubernetes in a company](deploy/README.md#kubernetes-in-a-company) |

## How to use it

**[Using Vectigal, step by step](docs/guides/using-tollgate.md)** goes from an empty system to a key that calls a model, stays within its budget, and is revoked. Every command was run. It starts with:

```sh
python deploy/compose/up.py
```

| Step | Who | Call |
| --- | --- | --- |
| Create a tenant with its regions and models | Platform administrator | `POST /admin/v1/tenants` |
| Set its budget and limits | Platform administrator | `PUT /admin/v1/tenants/{tenant}/limits` |
| Create a project and a key | Tenant administrator | `POST .../projects`, `POST .../keys` |
| **Call a model** | Application | `POST /v1/chat/completions` |
| See the cost | Everyone in the tenant | `GET .../usage?group_by=project` |
| Rotate or revoke a key | Tenant administrator | `POST .../rotate`, `POST .../revoke` |
| Change which provider answers | Platform administrator | `PUT /admin/v1/routing/draft`, then `publish` |

Most of these also work in the [web console](console/README.md). The [Admin API](contracts/openapi/admin.v1.json) can do everything. To connect a real provider, see [the end of the guide](docs/guides/using-tollgate.md#use-a-real-provider).

## Results

Measured on one laptop, with a fake provider that answers at once. The [benchmark report](docs/benchmarks/README.md) has the method, the raw data, and the weak places.

| Question | Target | Measured |
| --- | --- | --- |
| Time added by the gateway, p99 at 500 requests/s | 10 ms | 1.5 to 2.9 ms |
| Streams at the same time on one gateway | 1,000 without an error | 1,000, no error in three runs |
| Time until a revoked key stops, p99 | 2 s | 0.52 s |
| One limit over three gateways | Never passed | 619 requests passed, 620 were allowed |
| Update of all gateways in Kubernetes, with open streams | No silent end | 104 streams, none cut |
| One gateway killed without a warning | Every provider call in the ledger | 79 of 79 |

**Outages were played through on the running system.** Here a provider goes silent for eight minutes. After about 65 seconds of errors its circuit opens, and the fallback answers until it is back. The first try found a real defect, and the [incident report](docs/incidents/2026-12-26-provider-silent.md) shows both runs.

![Grafana during the outage: calls move from the first provider to the second and back, and the circuit of the first one is open or probing](docs/incidents/images/provider-after-circuit.png)

## How it is built

| Part | Technology | Job |
| --- | --- | --- |
| [`gateway/`](gateway) | Go 1.27 | Handles each request: key, limits, choice of the model, streaming, fallback |
| [`control-plane/`](control-plane) | C#, .NET 10 | Tenants, keys, roles, routing versions, budgets, ledger, audit |
| [`contracts/`](contracts) | OpenAPI, JSON Schema | What both sides agree on. Go and .NET test the same files |
| [`deploy/`](deploy) | Docker Compose, Helm | Local setups, the Kubernetes chart, dashboard, and alert rules |
| [`tests/`](tests) | Python, k6 | Whole system, faults, Kubernetes, load, and tests of the tests |
| [`console/`](console) | Angular 22 | Web console, in English and Vietnamese (projects, keys, limits, usage, providers, routing, prompts, evaluations). The control plane serves it |

Three ideas carry the design:

1. **The gateway never waits for the control plane.** It works with a checked copy of the policy, and goes on for 15 minutes if the control plane is away ([ADR-0001](docs/adr/0001-control-and-data-plane.md)).
2. **Check and reserve in one step.** One script in Redis checks all limits and reserves the money, so gateways cannot pass a limit together ([ADR-0003](docs/adr/0003-admission-and-ledger.md)).
3. **An unknown cost is never free.** If nobody knows whether a provider did the work, the full estimate is charged until somebody corrects it.

All 27 decisions, with their advantages and trade-offs, are in the [ADRs](docs/adr/README.md).

## Known limitations

- **Only one model of each provider was tried in every case,** `gpt-6-luna` and `claude-haiku-5-5`, on one day ([evidence](docs/evidence/phase-10.md#10b-real-providers)). Their answers are now test data, but nothing checks regularly if the providers change them.
- **Nothing is cached at Anthropic,** because that needs a mark in the request which the gateway does not send yet.
- **Everything was measured on one laptop.** It is not known if three gateways do more than two.
- **OpenAI requests with `temperature` or `top_p` cannot continue at Anthropic,** because the gateway refuses a field that a provider does not support instead of dropping it.
- **A cost can be wrong in two ways.** An estimate can be too low, so a budget can be passed by that error. And cached input is charged correctly only if its price is in the routing document. Higher prices for very long inputs are not known to the ledger.
- **A failed or cancelled call can cost its full estimate,** if nobody knows whether the provider did the work. A platform administrator can correct it.
- **In a sudden outage, some clients get an error** although a healthy provider is there: [91 of 101 in a test](docs/benchmarks/README.md#outage-in-the-middle-of-100-requests).
- **A provider that goes silent is noticed late:** after 60 seconds in a stream. Without streaming only at the deadline of 10 minutes, unless the model has its own limit.
- **Both services share one Redis account with all rights,** because the gateway cannot use a named account yet. See T-13 in the [threat model](docs/security/threat-model.md#state-of-the-controls).
- **Thinking blocks of Anthropic are lost** between two calls of a conversation with tools, because the format of OpenAI has no place for them ([ADR-0005](docs/adr/0005-strict-compatibility.md)).
- **The autoscaler was never seen reacting to load,** and network rules were only tested in CI.
- **Alerts call nobody.** They are shown in Prometheus and Grafana.

The design documents list more: [limits and ledger](docs/architecture/limits-and-ledger.md#known-limits), [routing](docs/architecture/routing-and-resilience.md#known-limits), [telemetry and load](docs/architecture/observability-and-load.md#known-limits), and [Kubernetes](docs/architecture/kubernetes.md#known-limits).

## Documentation

| If you want to | Read |
| --- | --- |
| Understand the system | [Requirements](docs/PRD.md), [architecture](docs/architecture/README.md), [data model](docs/architecture/data-model.md), [decisions](docs/adr/README.md) |
| Use it | [Step by step](docs/guides/using-tollgate.md), [configuring providers](docs/guides/providers.md) |
| Call the gateway | [API contract](docs/architecture/api-contract.md), [OpenAPI](contracts/openapi/gateway.v1.yaml) |
| Install and operate it | [Deployment](deploy/README.md), [runbooks](docs/runbooks/README.md), [incident reports](docs/incidents/README.md) |
| Judge if it is safe and correct | [Threat model](docs/security/threat-model.md), [invariants](docs/architecture/invariants-and-failures.md), [the test of each failure](docs/architecture/failure-tests.md) |
| Read about its hardest problem | [What does an LLM call cost if nobody knows whether it ran?](docs/articles/unknown-cost.md) |
| Learn Go, coming from C# | [Reading the gateway code as a C# developer](docs/guides/go-for-csharp-developers.md) |

<details>
<summary><b>Design, review guide, and evidence of each phase</b></summary>

The evidence says what was run, with which result, and what it does not show.

| Phase | Design | Review guides, with diagrams | Evidence |
| --- | --- | --- | --- |
| 2 | [Architecture](docs/architecture/README.md) | | [2](docs/evidence/phase-2.md) |
| 3 | [API contract](docs/architecture/api-contract.md) | [3](docs/guides/review/phase-3.md) | [3](docs/evidence/phase-3.md) |
| 4 | [Control plane](docs/architecture/control-plane.md) | [4a](docs/guides/review/phase-4a.md), [4b](docs/guides/review/phase-4b.md), [4c](docs/guides/review/phase-4c.md) | [4a](docs/evidence/phase-4.md#phase-4a), [4b](docs/evidence/phase-4.md#phase-4b), [4c](docs/evidence/phase-4.md#phase-4c) |
| 5 | [Limits and ledger](docs/architecture/limits-and-ledger.md) | [5a](docs/guides/review/phase-5a.md), [5b](docs/guides/review/phase-5b.md), [5c](docs/guides/review/phase-5c.md) | [5a](docs/evidence/phase-5.md#phase-5a), [5b](docs/evidence/phase-5.md#phase-5b), [5c](docs/evidence/phase-5.md#phase-5c) |
| 6 | [Routing and resilience](docs/architecture/routing-and-resilience.md) | [6a](docs/guides/review/phase-6a.md), [6b](docs/guides/review/phase-6b.md), [6c](docs/guides/review/phase-6c.md) | [6a](docs/evidence/phase-6.md#phase-6a), [6b](docs/evidence/phase-6.md#phase-6b), [6c](docs/evidence/phase-6.md#phase-6c) |
| 7 | [Observability and load](docs/architecture/observability-and-load.md) | [7a](docs/guides/review/phase-7a.md), [7b](docs/guides/review/phase-7b.md), [7c](docs/guides/review/phase-7c.md) | [7a](docs/evidence/phase-7.md#phase-7a), [7b](docs/evidence/phase-7.md#phase-7b), [7c](docs/evidence/phase-7.md#phase-7c) |
| 9 | [Kubernetes](docs/architecture/kubernetes.md) | [9a](docs/guides/review/phase-9a.md), [9b](docs/guides/review/phase-9b.md), [9c](docs/guides/review/phase-9c.md) | [9a](docs/evidence/phase-9.md#phase-9a), [9b](docs/evidence/phase-9.md#phase-9b), [9c](docs/evidence/phase-9.md#phase-9c) |
| 10 | [Correct costs](docs/architecture/correct-costs.md) | [10](docs/guides/review/phase-10.md) | [10](docs/evidence/phase-10.md) |
| 8 | [Console and prompts](docs/architecture/console-and-prompts.md), [drawings](docs/design/console/README.md) | [8a](docs/guides/review/phase-8a.md), [8b](docs/guides/review/phase-8b.md), [8c](docs/guides/review/phase-8c.md), [8d](docs/guides/review/phase-8d.md) | [8a](docs/evidence/phase-8.md#phase-8a), [8b](docs/evidence/phase-8.md#phase-8b), [8c](docs/evidence/phase-8.md#phase-8c), [8d](docs/evidence/phase-8.md#phase-8d) |
| 11 | [Extensible providers](docs/adr/0027-extensible-providers.md), [guide](docs/guides/providers.md) | | [11](docs/evidence/phase-11.md) |

</details>

## Roadmap

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Requirements, architecture, threat model | Done |
| 2 | First gateway with a fake provider | Done |
| 3 | OpenAI and Anthropic adapters, streaming | Done |
| 4 | Control plane, tenants, and keys | Done |
| 5 | Limits, budgets, and ledger | Done |
| 6 | Routing, retries, fallback, and circuits | Done |
| 7 | Telemetry, fault tests, and load tests | Done |
| 9 | Kubernetes, signed releases, and a demo | Done, released as [v0.1.0](https://github.com/ductai202/tollgate-ai/releases/tag/v0.1.0) |
| 8 | Web console, prompt registry, and evaluation | Done, released as [v0.2.0](https://github.com/ductai202/tollgate-ai/releases/tag/v0.2.0) |
| 10 | Correct costs, tests with real providers, article and demo | Done, released in [v0.2.0](https://github.com/ductai202/tollgate-ai/releases/tag/v0.2.0) |
| 11 | Multi-provider engine (OpenRouter, Groq, DeepSeek, Gemini, Ollama/vLLM) & Providers console | Done, released as [v0.4.0](https://github.com/ductai202/Vectigal/releases/tag/v0.4.0) |

Phase 9 came before Phase 8 [on purpose](docs/ROADMAP.md#changes-proposed-to-the-original-plan). What is still open in each phase is in the [progress table](docs/ROADMAP.md#progress).

## Tests

```sh
cd gateway && go test ./...        # needs Go
cd control-plane && dotnet test    # needs the .NET SDK and Docker
```

The [test overview](tests/README.md) has all others, and which of them run in CI.

## License

Copyright 2026 ductai202. Licensed under the [Apache License 2.0](LICENSE).
