# Phase 10 Evidence

- Date: 2026-12-27
- Code: the commit that adds this file
- Environment: Windows 11 laptop with 8 CPUs. Go 1.27.5, .NET 10, PostgreSQL 18, and Redis 8 in Docker 24.0.6

## Results

| Check | Command | Result |
| --- | --- | --- |
| Gateway tests | `go test ./...` in `gateway/` | Pass |
| Control-plane tests, with real PostgreSQL and Redis | `dotnet test` in `control-plane/` | 410 of 410 pass |
| Whole system, routing and limits | `python tests/e2e/policy.py` | Pass |
| Whole system with Prometheus, Jaeger, and Grafana | `python tests/e2e/telemetry.py` | Pass |
| Update from v0.1.0, new fields, and back | `python tests/e2e/upgrade.py` | Pass |
| Deliberate breakage of the changed code, 19 entries | `python tests/mutation/run.py <names>` | All caught |
| Real providers | `TestLive`, `TestLiveErrors`, `TestLiveEstimate`, `TestLiveUntilRefused` | See [10b](#10b-real-providers) |

The race detector, the linter, the scans, the Kubernetes tests, and the full list of breakages run in CI.

## 10a: Correct costs

| Criterion | Where |
| --- | --- |
| Each attempt is charged once, also in the totals | `BudgetTotalTests`, and `upgrade.py` with entries that v0.1.0 wrote |
| An unknown cost is never free | `TestServerErrorsFollowTheProvider`, `TestASilentAnswerEndsAtItsLimit` |
| Old and new totals agree on the same ledger | `upgrade.py` compares them after the migration, after the update, and after the way back |
| A gateway of v0.1.0 can read the policy | `upgrade.py`: yes, until the new fields are published. Then it keeps its last policy and reports a problem |
| Every error can be traced | `TestEveryErrorCanBeTraced`, `TestTheReasonOfEveryCharge` |

With 10 million entries, the monthly budget is read in 7 ms instead of 8.9 seconds ([measurement](../benchmarks/README.md#running-totals-of-the-ledger)).

## 10b: Real providers

One day of calls through the gateway, with short harmless prompts. The gateway counted **2.2 USD at each provider**.

| Case | OpenAI, `gpt-6-luna` | Anthropic, `claude-haiku-5-5` |
| --- | --- | --- |
| Answer, stream, tool call, tool call in a stream, answer to a tool result | Pass | Pass |
| Answer cut at its token limit | Pass | Pass |
| Client leaves during a stream | The full estimate is charged | The full estimate is charged |
| Input written to the cache, then read | 2,241 tokens each, at their own prices | The same with 3,567 tokens, but only because the test added the mark that Anthropic needs |
| Refused key, unknown model, invalid tool, too long input | Free, and named in the log | Free, and named in the log |
| Used-up spending limit | **Not seen**, see below | Refused after about 2.2 USD. The gateway took it for a mistake of the client, which is corrected |

- The recordings are [test data](../../gateway/internal/server/testdata/README.md#recorded-answers) now. `TestRecordedAnswers` runs them through the gateway in CI, and `TestARecordedStreamThatIsCutIsNeverComplete` cuts the real streams after each event.
- What differed from the answers written by hand is in the [API contract](../architecture/api-contract.md#seen-in-real-answers), and how good the estimate is in [ADR-0012](../adr/0012-token-estimation.md#measured).

**OpenAI did not stop at the limit of 2 USD.** After 2.2 USD by the gateway's count, and some minutes later, it still answered. OpenAI says that its limits work with a delay, and that a limit only stops calls if "enforce a hard limit" is on. We stopped there, to not spend more. So the refusal of a used-up OpenAI account is still only tested with an error written from the documentation.

## 10c: Presentation

| Part | State |
| --- | --- |
| [Article](../articles/unknown-cost.md) | Written |
| [Codespace](https://codespaces.new/ductai202/tollgate-ai) | Configured, **not tried**. It needs a GitHub account with free hours |
| One page of evidence for each phase | Done |
| [Video of the demo](../demo.mp4), 4 minutes | Made from the real output of one run of `demo.py` on this machine, with its real waiting times. Pauses for reading are added. No sound |

## Found along the way

- **A used-up limit at Anthropic was handled as a bad request,** so no fallback started. Only the real call showed it.
- Some OpenAI models refuse tools unless the request sets `reasoning_effort` to `none`. The gateway passes the refusal on, but clients only see that the provider refused.
- Eleven older breakages no longer matched the code after 10a, and would have tested nothing. CI refuses that. They are repaired.
- **The demo could kill the wrong gateway:** one of the step before that was still ending. Then no stream broke, although the text says so. It now kills one that is in use: 3 streams were cut, 3 requests refused, and 21 went on.
- **The independent review found nine things,** none of them critical, and all are corrected. The most important: an error whose body never ends was sometimes taken as complete, so it was free and repeated. Closing a body can look like its normal end.
- The first version of the update test published the same routing twice, and the control plane refused it. That was a mistake in the test.

## Limits of this evidence

- The count of the gateway was **not compared with the usage pages** of the providers, because that needs the sign-in of the developer.
- One model of each provider for all cases, on one day. Two more served single tests: `gpt-4o-mini` and `claude-haiku-4-5` for an input that is too long, `gpt-6.2-sol` and `claude-opus-5-6` to use up the limit.
- That a failed call is free at Anthropic is only what its help page says.
- The recordings show the answers of that day. Nothing notices by itself if a provider changes them.
