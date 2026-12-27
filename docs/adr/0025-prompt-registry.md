# 0025: Let the gateway build messages from a prompt ID

- Status: Accepted by the developer on 2026-12-27, with the [Phase 8 design](../architecture/console-and-prompts.md)
- Date: 2026-12-27

## Context

Prompts are in the code of applications. Changing one needs a release, nobody can test it on a part of the traffic, and the ledger does not know which version caused a cost. The developer decided that applications send an ID and variables.

## Decision

- Prompts belong to a project. Versions never change.
- The versions in use travel in the policy snapshot, and the gateway inserts the variables.
- Each environment has a stable version, and during a rollout a new one with a percentage.
- A hash of the request's `rollout_key` chooses the version, once for each request.
- Templates only insert text. They have no logic.

## Alternatives considered

- **The application fetches the prompt from the control plane.**
- **The gateway fetches a prompt when it needs one, and caches it.**
- **A template language with conditions and loops.**
- **Prompts in Git, sent with each release.**

## Advantages

- A rollout or rollback needs no release of the application, and reaches gateways in seconds.
- The gateway still needs no other service during a request ([ADR-0001](0001-control-and-data-plane.md)).
- The ledger shows cost by version without any work in the application.
- With a `rollout_key`, a conversation keeps its version while the share rises.
- Nobody can write a template that never ends or reads something else.

## Trade-offs

| Alternative | What it does better | Why we did not choose it |
| --- | --- | --- |
| Application fetches it | The API stays that of OpenAI | Every application needs code for caching and for outages, and could report a wrong version |
| Fetch when needed | Small snapshots, and no limit for the number of prompts | The first request waits, and fails if the control plane is down |
| Template language | Fewer versions for small differences | Go and .NET would have to agree on every detail, and logic in a prompt cannot be tested here |
| Git only | Reviews and history that developers know | No rollout by percentage, and still a release for each change |

Costs that we accept:

- `prompt` is not a field of OpenAI chat completions. Its SDKs send it as an extra field.
- Prompt text is in PostgreSQL and in the memory of each gateway. Until now, neither held any.
- The snapshot grows, so versions in use are limited: 1 MiB for a tenant, and 16 MiB in total.
- All gateways and control planes must be updated before the first prompt is used. Before going back, all prompts must be taken out of use, or costs are missing from the ledger.

## Implementation

Designed, not built. It is part 8c of the [design](../architecture/console-and-prompts.md#8c-prompts).

## Consequences

- INV-15: one request uses one prompt version.
- The snapshot, the usage event, and the ledger get new optional fields.
