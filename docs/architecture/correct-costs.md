# Correct Costs (Phase 10a Design)

- Status: Accepted by the developer on 2026-12-27, see the [decisions](#decisions-of-the-developer)
- Date: 2026-12-27
- Scope: part 10a of the [Phase 10 plan](../plans/phase-10.md)

The gateway promises that the ledger shows what was spent. In four places this is not true, or costs too much to check.

| # | Problem today | Effect |
| --- | --- | --- |
| 1 | A price has two numbers, but providers have four | Cached input is charged too high. Input that is written to a cache is charged **too low** |
| 2 | Each minute, the recorder sums the whole month | Events wait longer as the ledger grows |
| 3 | A provider that is silent without streaming holds a request for 10 minutes | The client waits, and the circuit does not open |
| 4 | Every other 5xx is charged in full and repeated | One request can hold three estimates |

## What the providers say

Read on 2026-12-27. Part 10b then tried it with real accounts: both providers reported cached and written tokens as described. What a failed call costs could not be tried.

| Fact | Source |
| --- | --- |
| OpenAI: for GPT-5.6 and later, writing to the cache costs 1.25 times the input price. Reading costs a tenth or less. Caching is on by default, from 1,024 tokens | [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) |
| OpenAI: a token costs the normal, the cached, or the write price, never two of them | Same page |
| OpenAI: some models have higher prices for the whole request above 272,000 input tokens | [Pricing](https://developers.openai.com/api/docs/pricing) |
| Anthropic: Claude Haiku 5.5 costs five times as much for the whole request above 100,000 input tokens | [Claude Haiku 5.5](https://platform.claude.com/docs/en/models/haiku-5-5/overview) |
| Anthropic: only successful calls are billed, and failed requests are not charged. A request is still charged if the **client** disconnects or times out | [Billing help](https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage) |
| OpenAI: no statement found about the cost of a 5xx | [Error codes](https://developers.openai.com/api/docs/guides/error-codes) |

**This corrects the plan.** It said that a reservation at the full input price is always enough. With a write price of 1.25 times the input price, it is not, and a tenant could pass its budget.

## Rules that must stay true

| Rule | Meaning here |
| --- | --- |
| INV-05: charged once | Totals change only for entries that were really added |
| INV-08: an unknown cost is never free | Only an error that the provider itself calls free costs nothing |
| INV-12: no call without a reservation | The reservation covers the highest price that can apply to the input |
| Same result as today | Without the new settings, every cost and every snapshot stays the same |

## 1. Prices for cached input

A price gets two optional numbers, in micro-USD per million tokens:

| Field | Without it |
| --- | --- |
| `cached_input_micro_usd_per_mtok` | Tokens read from the cache cost the input price |
| `cache_write_micro_usd_per_mtok` | Tokens written to the cache cost the input price |

- **Charge:** `new input + cached + written + output`, each at its price, rounded up once at the end. New input is the total minus the other two.
- **Reservation:** all input at the highest of the three input prices, because nobody knows before the call what is cached. The routing strategy `cost` compares deployments with the same number.
- **Where the counts come from:** OpenAI sends them inside `prompt_tokens_details`. The Anthropic adapter already reads both counts, but only adds them up. It will also pass them on to the client in `prompt_tokens_details`.
- **Counts that cannot be right,** for example more cached tokens than input: all input costs the highest input price.
- **Ledger:** two new columns, `cached_input_tokens` and `cache_write_tokens`, so that a cost can be explained later. Both default to 0.

**Trade-off.** Two more numbers for the operator to look up. If the write price is missing, the cost is too low, as today, and nothing can notice it. The usage guide will show both fields in its example.

**Not included:** the higher prices for long inputs, above 100,000 or 272,000 tokens. Such a request is charged too low. Routing cannot avoid it, because it compares `context_tokens` only with the output. A limit of tokens per minute below that number does refuse such a request, but also limits all others. It becomes a known limit, until somebody needs requests of that length.

## 2. Running totals

![The trigger keeps the totals, the recorder reads them, and a daily check compares](images/phase-10a-totals.png)

A new table `budget_totals` has one row for each month and scope, for example `202612`, `project:prj_1`, and its sum.

| Way to keep it | For | Against |
| --- | --- | --- |
| **Trigger in PostgreSQL** *(chosen, [ADR-0021](../adr/0021-budget-totals.md))* | Every entry counts, whoever adds it: the recorder, a correction, or a control plane of v0.1.0 during an update | Logic outside the C# code |
| Code in the recorder and in corrections | Visible in C# | Wrong as soon as an old version runs next to a new one, or somebody forgets it |
| Materialized view | Little code | A refresh reads everything again, which is the problem |

- The trigger runs once per statement, and sees only the rows that were really added. An event that arrives twice adds nothing.
- It locks its rows in a fixed order. In a rare case, a correction can still meet a batch with a broken event in the wrong order. PostgreSQL then ends one of the two. The recorder repeats its batch, and a correction answers 409, as it does today for two at once.
- **Migration:** it creates the trigger first, which blocks new entries, and then fills the table. Both commit together, so no entry is missed. Events wait in Redis meanwhile.
- **Daily check,** apart from the recorder: it sums the current and the last month in full and compares. It adds the *difference* instead of writing the sum, so entries that arrive meanwhile are not lost. A difference is an error in the log, a metric, and an alert, because it should never happen.
- The usage report keeps reading the ledger. It needs more than the cost.

**Measurement.** One script compares the full sum with the totals, for 1 and 10 million entries, and the time of a batch of 500 with and without the trigger. Ten million entries may need several GB. Drive D has 21 GB free, so the script first measures 1 million, and continues only if ten times that size fits.

## 3. Time limit without streaming

A deployment gets an optional `answer_timeout_seconds`, from 1 to 600. Without it, everything stays as today.

- It covers one attempt of a request **without** streaming, from sending it to the last byte of the answer. Streams already have their limit of 60 silent seconds.
- When it ends, the outcome is unknown, exactly as for a lost connection: the estimate stays charged, only `retry_uncertain` allows a repeat, and the circuit counts a failure.

**Why on the deployment and not on the alias?** The circuit belongs to the deployment. If two aliases shared one, an alias with a limit of 5 seconds would open the circuit for the other.

**Trade-off.** A limit that is too short ends good answers, and they are still paid for. So there is no default, and the guide advises a value well above the slowest normal answer.

## 4. Errors 500, 502, and 504

![Whether a failed attempt is charged, and whether it may be repeated](images/phase-10a-errors.png)

| Option | For | Against |
| --- | --- | --- |
| A. As today: full estimate, and repeat | Fewest errors for clients | Up to three estimates for one request. In an outage, the budget fills with money that was perhaps never spent |
| B. The plan: full estimate, repeat only with `retry_uncertain` | At most one estimate, unless the operator allows more | Still charges Anthropic errors that are free. More clients see an error |
| **C. Follow the provider** *(chosen)* | Free where the provider says so, and then a repeat is safe. Rule B for everything else | One rule for each adapter. It relies on a help page that can change |

With C, the attempt is free only if the body is an error in Anthropic's own format, whatever its status. A 502 from a proxy on the way has another body, and stays charged. An error in the middle of a stream also stays charged, because output was already made.

**For clients of OpenAI models this is a visible change:** a single 500 reaches them, with `x-should-retry: false`, unless the alias has `retry_uncertain`.

**Every failed attempt can be traced.** The log line of a request, and the span of each provider call, say for each attempt: the status, the kind of error that the provider named, its request ID, whether the attempt was charged, and why. The provider's own message is left out, because it can repeat the prompt. The kind and the ID are cut to a safe form first, and are never a label of a metric.

**Cancelled streams stay as they are.** Anthropic says that they are charged, but not how much. The estimate stays until a platform administrator corrects it.

## Updating from v0.1.0

A gateway of v0.1.0 refuses a snapshot with a field that it does not know. It keeps its last policy, and stops serving after 15 minutes. A control plane of v0.1.0 refuses a usage event with a new field, and stores it as rejected.

1. The new fields are left out of the snapshot when they are not set. The snapshot is then the same as in v0.1.0.
2. A gateway sends the new token counts only if the price has one of the new numbers. Only a new control plane can publish such a price.
3. So the order is: replace **all** gateways and control planes, and only then publish the new fields.
4. **Going back** needs one step first: publish a routing document without the new fields. The migration only adds, so v0.1.0 works with the new tables.

## What can go wrong

| Failure | Defence | Test |
| --- | --- | --- |
| An event arrives twice, or two recorders run | The trigger sees only added rows | Every event twice, with two recorders. Totals equal the sum of the ledger |
| Entries arrive during the migration | The trigger locks the table before the first sum | Add entries all the time while it runs, then compare |
| A correction changes last month | The trigger uses the month of the entry | Correct an entry of last month. Only that month changes |
| The daily check runs while entries arrive | It adds the difference | Break one total, check while entries arrive, then compare |
| A control plane of v0.1.0 adds entries | The trigger is in the database | Add entries with the SQL of v0.1.0 |
| Budget passed because of the write price | Reserve at the highest price | Budget for exactly one request, all input written to the cache. The second is refused, and the cost fits |
| Impossible cache counts | Highest input price | Negative, too large, and missing counts |
| An answer arrives after the time limit | The outcome is unknown | A slow provider. One charge, with the full estimate |
| A proxy error is taken for a free one | Only the provider's own format is free | 502 with HTML, with other JSON, and with a body that never ends |
| Old gateway, new control plane | Fields are left out | The published v0.1.0 image reads a snapshot without the new fields |

Each test is written first and must fail first. The mutation tests of Go and the reviews before each merge stay as they were.

## Parts

The three parts were planned as three pull requests. The developer then asked for the whole phase in one go, so they are separate commits in one.

| Part | Contents | Size |
| --- | --- | --- |
| 10a-1 | Running totals, daily check, measurement | M |
| 10a-2 | Prices for cached input, and errors 5xx | M |
| 10a-3 | Time limit without streaming | S |

New ADRs: running totals by a trigger, and prices with four numbers. Point 4 changes a decision of [ADR-0004](../adr/0004-failover-commit-points.md), so it has [its own](../adr/0023-server-errors-follow-the-provider.md). Each states advantages, trade-offs, and implementation. The Go guide, the review guide, the evidence, and the known limits are updated with each part.

**Done when** the tests above pass, totals and ledger agree, the measurement is published, and the update and the way back were tried with the images of v0.1.0.

## Decisions of the developer

On 2026-12-27:

1. **5xx errors:** option C, and every failed attempt must be easy to trace. This changes the decision of 2026-12-26 to always repeat and keep the full amount.
2. **Totals:** the trigger. It was recommended, and the developer did not object.
3. **10a-3** is written by Claude, like the rest.
