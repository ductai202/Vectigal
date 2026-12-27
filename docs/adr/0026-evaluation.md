# 0026: Evaluate through the gateway with a tool, and store only scores

- Status: Accepted by the developer on 2026-12-27, with the [Phase 8 design](../architecture/console-and-prompts.md)
- Date: 2026-12-27

## Context

A new prompt or model should be compared before all users get it. The brief asks for golden data sets, regression checks, and comparison of cost and latency, and warns against trusting scores from a model.

## Decision

- A command-line tool sends a test set through the gateway with a normal API key.
- Checks have a clear result. A score from a model is optional and never decides.
- The control plane stores results without questions and answers, and takes the cost from the ledger.
- Two runs are compared only if they used the same test set.

## Alternatives considered

- **Evaluation jobs in the control plane, with a queue.**
- **Storing test sets and answers in the control plane.**
- **An existing evaluation product.**

## Advantages

- Limits, budgets, routing, and the ledger apply to evaluations like to any request.
- No service has to keep an API key, and there is no queue to run.
- Test sets stay in the application's repository, with its reviews and access rights.
- A program can stop a release, because the tool ends with an error.

## Trade-offs

| Alternative | What it does better | Why we did not choose it |
| --- | --- | --- |
| Jobs in the control plane | A button in the console, and schedules | It would have to store usable API keys, and needs a queue for a few runs a day |
| Store questions and answers | Somebody can read why a case failed, weeks later | Test sets often hold real customer text, and this project stores none |
| Existing product | Far more kinds of checks, and better reports | Test data goes to another service, and it does not know our ledger |

Costs that we accept:

- Somebody has to run the tool.
- Why an old case failed can only be seen by running it again.
- Results are what the uploader says. Only the cost comes from the ledger.

## Implementation

Designed, not built. It is part 8d of the [design](../architecture/console-and-prompts.md#8d-evaluation).

## Consequences

- A version is tested by putting it into the `staging` environment.
- Small test sets show clear mistakes, not small differences. The console says so next to each comparison.
