# What does an LLM call cost if nobody knows whether it ran?

You send a request to a language model. It is long, and the answer may cost ten cents. After 40 seconds the connection breaks, and you have nothing.

What did that cost? The provider may never have seen the request. It may have failed at once. Or it wrote the whole answer, billed it, and lost only the way back to you. From your side, all three look the same.

For one call, nobody cares. For a gateway that gives each team a budget, this is the hardest question in the system. This article shows how Tollgate answers it, and what changed when we asked the real providers.

## Two easy answers, both wrong

**"No answer, no cost."** Then a budget is not a limit any more. An application with a timeout that is a little too short sends its request again and again. Each time the provider works and bills, and each time the gateway writes zero. The team sees an empty bill, and the company gets a full one.

**"Then ask the provider."** There is nothing to ask. The response with the token counts is exactly the part that got lost. The usage pages of the providers show sums, not single calls, and they are late.

## Reserve first, settle later

A hotel blocks an amount on your card before you get the room. It does not know yet what you will take from the minibar. Tollgate does the same:

1. **Before** the call, it estimates the most that this request can cost: the input, plus the longest answer that the request allows. It reserves that amount in the budget. If it does not fit, the request is refused, and no provider is called.
2. **After** the call, it replaces the reservation with the real cost, from the token counts of the provider.

So there is already a number when the connection breaks. The rule is one sentence:

> An unknown cost is never free. The reservation stays charged until somebody proves that it is wrong.

Every entry in the ledger says what it is, and how its number was found:

| Entry | Basis | Meaning |
| --- | --- | --- |
| `settlement` | `provider_reported` | The provider sent the token counts |
| `settlement` | `estimated` | The call ended, but its counts are missing |
| `uncertain_hold` | `estimated` | Nobody knows what the call cost. The full reservation stays |
| `adjustment` | `reconciled` | A person corrected it later. The old entry stays |

A report can therefore say "12 dollars, of which 40 cents are uncertain". That is less elegant than one exact number, but it is true.

## The part that makes it hard: trying again

After an error, a gateway wants to help. It sends the request again, perhaps to another provider. Each attempt can cost money, so **the attempt is charged, not the request**.

An earlier version repeated a call after any server error, and kept the full estimate of each attempt. That looks careful. But one request with three attempts then blocks three times its price, and a provider with a bad hour can empty a budget without giving a single answer.

So we read what the providers promise:

- **Anthropic** says that failed requests are not charged.
- **OpenAI** does not say it, at least we did not find it.

The rule now follows them. An error in Anthropic's own format is free, and the gateway may try again. An error 500 from OpenAI keeps its estimate, and the gateway gives up, unless the owner of the model has allowed a second attempt that may cost twice. An error page of a proxy in between proves nothing, whichever provider is behind it.

The status code alone could never decide this. The same `500` is free at one provider and unknown at the other.

## What real calls taught us

At first, we tested only with answers that we had written from the documentation. Then we spent a little more than two dollars at each provider, on purpose, to see how a used-up limit looks. Anthropic refused, and OpenAI went on.

**A used-up account looked like a mistake of the client.** At its limit, Anthropic answered with status 400 and the type `invalid_request_error`. That is the same status and type as for a request with a typo. The gateway told the client "the provider refused the request", and did not try the second provider, which would have worked. Only the text of the message shows the difference, so now the gateway reads the beginning of it. Nobody likes to depend on a sentence, but the alternative was an outage that blames the customer.

**Cancelling is expensive.** We asked for a long text and hung up after a few words. The provider does not tell a client that has left what it charged. So the full estimate stays: 1,014 millionths of a dollar for 2,000 possible tokens, although we read only a few. It may be too much. A person can correct it, but the system must not guess in its own favor.

**The estimate itself can be too low.** With one small tool in the request, Anthropic counted 361 input tokens where we had estimated 152, because it adds instructions of its own. The final charge is right, as the provider reports it. But for a moment, a budget can be passed by that difference.

## What if the gateway itself dies?

Then nobody is left to settle. So the reservation is stored in Redis, not in the memory of the gateway, and it has a time limit. A small job looks for reservations that nobody settled, and books them with the full estimate. In a test, we killed one of three gateways in the middle of running streams. In the end, 79 of 79 calls to the provider were in the ledger.

## What to take away

1. **Decide who pays for "unknown" before it happens.** If you do not, the answer is "nobody", and the budget is only decoration.
2. **Write down how you know a number,** not only the number.
3. **Charge attempts, not requests.** Trying again is not free just because the first try failed.
4. **Read what your provider promises about failures,** and do not trust the status code alone.
5. **Spend a little real money on tests.** A few dollars found a bug that hundreds of tests did not.

---

The code that reads errors is in [`provider`](../../gateway/internal/provider), the rules are in [ADR-0003](../adr/0003-admission-and-ledger.md) and [ADR-0023](../adr/0023-server-errors-follow-the-provider.md), and the tests are in the [evidence](../evidence/phase-10.md). It is a portfolio project: no company runs it, and all numbers come from one laptop.
