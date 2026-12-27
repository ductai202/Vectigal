# 0022: A price has up to four numbers

- Status: Accepted by the developer on 2026-12-27
- Date: 2026-12-27

## Context

A price had two numbers, for input and output. Providers use four: input that they read from their cache costs a tenth or less, and input that they write to it can cost 1.25 times as much as other input. So cached input was charged too high, and written input too low. A budget could be passed without anybody noticing.

## Decision

A price can also have `cached_input_micro_usd_per_mtok` and `cache_write_micro_usd_per_mtok`. If one is missing, that input costs the normal input price. The reservation uses the highest of the three input prices, and the charge uses the provider's counts.

## Alternatives considered

- **Two numbers, as before.**
- **A factor instead of a price,** for example 0.1 for reading.
- **Prices from a public list, loaded by the gateway.**

## Advantages

- The ledger agrees with what the provider charges, and shows the cached and written tokens that explain it.
- The reservation covers the input whatever the provider has in its cache.
- Without the new numbers, every cost and every snapshot stays the same as in v0.1.0.

## Trade-offs

| Alternative | What it does better | Why we did not choose it |
| --- | --- | --- |
| Two numbers | Nothing to look up | The ledger is wrong as soon as a provider caches, and OpenAI does it without being asked |
| A factor | One number for many models | Providers publish prices, not factors. A factor also rounds a second time |
| A public list | No work for the operator | A change by strangers would change what tenants pay |

- The operator has two more numbers to look up. If the write price is missing, the charge is too low, and nothing can notice it.
- The reservation is higher than most calls cost. That holds back a budget for the seconds of a call.
- A gateway or control plane of v0.1.0 refuses the new fields. So all of them must be updated before such a price is published ([order](../architecture/correct-costs.md#updating-from-v010)).
- Some models cost more for long inputs: Claude Haiku 5.5 five times as much above 100,000 tokens, and OpenAI models up to twice as much above 272,000. That is not covered. Such a request can cost more than its reservation.

## Implementation

- `Cost` and `Most` in [policy.go](../../gateway/internal/policy/policy.go) calculate the charge and the reservation. The strategy `cost` compares `Most`. Both round up once, at the end.
- The counts come from `prompt_tokens_details`. The Anthropic adapter fills it from its own fields, so clients see it too.
- If the counts cannot be right, for example more cached tokens than input, all input costs the highest price (INV-08).
- A gateway sends the counts to the ledger only if the price has one of the two numbers. The columns `cached_input_tokens` and `cache_write_tokens` are 0 otherwise.
- The control plane leaves the fields out of a snapshot if they are not set.
