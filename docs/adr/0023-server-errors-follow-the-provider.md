# 0023: Server errors cost what the provider says

- Status: Accepted by the developer on 2026-12-27
- Date: 2026-12-27
- Changes: the rule for 5xx in [ADR-0004](0004-failover-commit-points.md)

## Context

After an error 500, 502, or 504, nobody knows from the status alone if the provider did the work and charges for it. The gateway kept the full estimate and always repeated the call, so one request could hold three estimates. In an outage, budgets filled with money that was perhaps never spent.

Anthropic says that it does [not charge failed requests](https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage). OpenAI says nothing about it.

## Decision

Follow the provider. An error in Anthropic's own format costs nothing, and may be repeated. Every other 500, 502, or 504 has an unknown outcome, like a lost connection: the estimate stays charged, and only `retry_uncertain` on the alias allows another attempt. 503 and 529 stay free, because the provider did not start.

Every failed attempt can be traced in the log and in its span.

## Alternatives considered

- **Keep it:** the full estimate, and always repeat.
- **One rule for all providers:** the full estimate, and repeat only with `retry_uncertain`.
- **All 5xx are free.**

## Advantages

- A request holds more than one estimate only if an operator has allowed it.
- An outage at Anthropic does not use up budgets, and a repeat there is safe.
- The log says for each attempt what the provider answered, its request ID, what was charged, and why. That is what its support asks for.

## Trade-offs

| Alternative | What it does better | Why we did not choose it |
| --- | --- | --- |
| Keep it | Fewest errors for clients | Up to three estimates for one request |
| One rule for all | No difference between providers | Charges errors that are free, and does not repeat them |
| All free | Simple | An unknown cost would be free, which INV-08 forbids |

- **Clients of OpenAI models see more errors.** A single 500 now reaches them, with `x-should-retry: false`, unless the alias has `retry_uncertain`.
- The rule relies on a help page that can change. Then one adapter has to change.
- A proxy between the gateway and Anthropic could send an error in the same format after the work was done. That would be free by mistake.
- The gateway now reads the body of every error, for at most one second and 64 KiB.

## Implementation

- `Failure` of each [adapter](../../gateway/internal/provider/provider.go) reads the error. It returns the provider's name for it, and if it is free or about a spending limit.
- `refusal` in [chat.go](../../gateway/internal/server/chat.go) decides. A body that is cut off, never ends, or has another form is not free.
- An error in the middle of a stream stays charged, because output was already made.
- `charge` in [reserve.go](../../gateway/internal/server/reserve.go) gives the reason for the log and the trace. Names and IDs are kept only if they look like names and IDs, and the message never is, because it can repeat the prompt (INV-10). None of them is a label of a metric.
