# Phase 10 Review Guide

This phase is about costs that are right, and about finding out if the gateway works with real providers. The [design](../../architecture/correct-costs.md) of the first part says what was planned, and the [plan](../../plans/phase-10.md) why MCP and other features were left out.

| Part | In one sentence |
| --- | --- |
| 10a | A price has four numbers, the budget is a running total, a silent answer ends early if you want, and an error costs what the provider says it costs |
| 10b | Real calls to OpenAI and Anthropic, with their answers kept as test data |
| 10c | An article, a way to try the project in the browser, and fewer pages to read |

## Workflow

What an error costs, and whether the gateway may try again:

![An error is free if the provider says so, and then a repeat is safe. Otherwise the estimate stays, and only the setting retry_uncertain allows a repeat](../../architecture/images/phase-10a-errors.png)

## Architecture

Only the way to the monthly budget is new:

![The trigger keeps the totals, the recorder reads them, and a daily check compares](../../architecture/images/phase-10a-totals.png)

## Reading order

1. [ADR-0021](../../adr/0021-budget-totals.md), [ADR-0022](../../adr/0022-prices-with-four-numbers.md), and [ADR-0023](../../adr/0023-server-errors-follow-the-provider.md). They hold the decisions.
2. The migration [`BudgetTotals`](../../../control-plane/src/ControlPlane/Data/Migrations/20261227063730_BudgetTotals.cs): the trigger, in SQL. Then [`TotalsCheck.cs`](../../../control-plane/src/ControlPlane/Usage/TotalsCheck.cs), the daily check.
3. `Failure` in [`provider.go`](../../../gateway/internal/provider/provider.go), with the versions in [`openai.go`](../../../gateway/internal/provider/openai.go) and [`anthropic.go`](../../../gateway/internal/provider/anthropic.go). Then [`attempts.go`](../../../gateway/internal/server/attempts.go), which uses it.
4. [`cost_test.go`](../../../gateway/internal/server/cost_test.go): prices, the time limit, and what each error costs.
5. [`recording_test.go`](../../../gateway/internal/server/recording_test.go): how secrets are removed, and how the real answers run through the gateway again.
6. [`upgrade.py`](../../../tests/e2e/upgrade.py): the update from v0.1.0, and the way back.

The [Go guide](../go-for-csharp-developers.md) explains the time limit step by step, with its C# equivalents.

## Try it

With Docker running, from the root of the repository:

```sh
python tests/e2e/upgrade.py
```

The tests with real providers cost money. How to run them is at the top of [`live_test.go`](../../../gateway/internal/server/live_test.go).

## Questions to check

- A provider answers 502 with an HTML page. Is it free? Does it matter which provider it is?
- Why is the time limit a setting of the deployment, and not of the model name that clients use?
- Somebody corrects a cost from last month. Which total changes, and who changes it?
- Why does the reservation use the highest of the three input prices?
- Anthropic changes the sentence for a used-up limit. What do clients see then, and which test would notice?

## For you to decide

- **Long inputs.** Some models cost more for the whole request above a certain length, for example Claude Haiku 5.5 five times as much above 100,000 tokens. The ledger does not know this, so such requests are charged too low. The next change of the price format could add it.
- **Cache at Anthropic.** The gateway could mark the prompt so that Anthropic keeps it. That makes repeated long prompts much cheaper, but the first call costs more.

What was tested is in the [Phase 10 evidence](../../evidence/phase-10.md).
