# Phase 10 Plan: Correct Costs, Real Providers, and Presentation

- Status: 10a, 10b, and 10c approved on 2026-12-27. 10d is left out
- Date: 2026-12-27
- Order: 10a, 10b, 10c, then Phase 8

## Why the content changed

The roadmap had four optional features for this phase. A review of the whole project on 2026-12-27 found more important gaps: costs that can be wrong, and no call to a real provider. New features on top would not hide them.

| Planned before | Proposal | Reason |
| --- | --- | --- |
| MCP proxy | Optional, as 10d | Useful for AI platforms, but large, with its own risks |
| Semantic cache | Leave out | It can give one user the answer to another question. Without real traffic, nobody can show that it helps |
| PII detection | Leave out | It misses cases, and is easily understood as a promise |
| SAML | Leave out | OpenID Connect is enough here. Many identity providers translate SAML |

## What must stay true

| Rule | How this phase can break it | Test |
| --- | --- | --- |
| Each attempt is charged once (INV-05) | Totals and entries are written in two places | Send every event twice, with two recorders. Totals equal the sum of the entries |
| An unknown cost is never free (INV-08) | A shorter timeout ends calls that the provider still runs | A provider that answers after the timeout. The estimate stays charged |
| No secrets or content in the repository or logs (INV-10) | Recorded answers hold account names, IDs, or keys | A scan over each recording before the commit, which fails with a planted secret |

## 10a: Correct costs (M)

The [design](../architecture/correct-costs.md) has the details. It corrects point 1, and proposes another answer for point 4.

1. **Price of cached input.** A price gets two more numbers, for reading from a cache and for writing to it. Writing can cost more than new input, so the reservation uses the highest of the three prices.
2. **Running totals.** A table holds the sum for each month and each tenant, project, and key. It changes in the same transaction as the ledger entry. The full sum runs rarely, as a check. Measure both ways with 1 and 10 million entries.
3. **Silent provider without streaming.** Today a call waits up to 10 minutes. Each model gets its own time limit, because a long answer without streaming is silent too.
4. **Errors 500, 502, and 504, and cancelled streams.** Decide again what they cost, see below.

**Failure modes:** an old gateway reads a policy with the new price field, the migration runs while events arrive, a correction changes an entry of last month.

**Done when** the tests above pass, the old and new totals agree on the same ledger, and the snapshot stays readable for a gateway of v0.1.0.

## 10b: Real providers (S)

- Run the existing live test against OpenAI and Anthropic, with the cheapest models, short harmless prompts, and a limit of 1 USD at each provider.
- Cases: an answer, a stream, a tool call, a refused key, a request that is too long, and a cancelled stream.
- Keep the answers as test data, without IDs and account names. Compare them with the answers written by hand, and list each difference.
- Compare the ledger with the usage page of each provider.

**Done when** Phase 3 can be accepted. It needs an account with credit at both providers, which only the developer can create. The live tests never run in CI.

## 10c: Presentation (S)

1. **A video of 3 to 5 minutes** with the eight steps of `deploy/kind/demo.py`.
2. **One article:** "What does an LLM call cost if nobody knows whether it ran?" It is the most unusual problem of this project.
3. **Fewer documents.** About 77,000 words is more than anybody reads. Merge the evidence of each phase into one page, and keep the review guides out of the main path.
4. **One change by the developer alone,** for example point 3 of 10a, explained in the pull request in their own words.
5. **A way to try it,** see below.

### Does it need a public demo?

No. The video and the start with one command are enough for most readers. Without a console, a public address would only show an API. With the console of Phase 8 it becomes useful.

Go and C# are not the obstacle, because hosts that run container images run both. The obstacle is that the control plane works all the time: it asks Redis and PostgreSQL twice a second. Free offers often sleep when idle, or count commands. Checked on 2026-12-27:

| Offer | Limit | Fits |
| --- | --- | --- |
| [Oracle Cloud Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) | ARM machine with 2 OCPU and 12 GB | **The whole system.** Idle machines can be taken back. Our ARM images were built, but never started |
| [GitHub Codespaces](https://docs.github.com/en/billing/concepts/product-billing/github-codespaces) | 120 core hours a month for each visitor | **The whole system,** as a private copy for each visitor. Not tried |
| [Render](https://render.com/docs/free) | 750 hours a month, sleeps after 15 minutes. PostgreSQL ends after 30 days | Only a gateway with a policy file |
| [Railway](https://docs.railway.com/reference/pricing/plans), [Fly.io](https://fly.io/docs/about/pricing/) | 5 USD of usage a month | A gateway. Probably too little for everything |
| [Neon](https://neon.com/docs/introduction/plans) | 100 CU hours a month | No. A database that never sleeps needs about 180 |
| [Upstash](https://upstash.com/pricing/redis) | 500,000 commands a month | No. Asking twice a second alone is more than 5 million |

**Recommendation:** the video first, then Codespaces. Oracle Cloud only after Phase 8. A public demo uses only the fake provider, gives each visitor a key with small limits that ends soon, allows no changes by strangers, and deletes its data each day.

## 10d: MCP proxy (L, optional)

Agents call tools through the [Model Context Protocol](https://modelcontextprotocol.io). The smallest useful part: one gateway endpoint that passes calls to registered tool servers, with a list of allowed tools for each key, time and size limits, and an audit event for each call. No tool is ever run by the gateway itself.

| Threat | First answer |
| --- | --- |
| A tool server is an address inside the network | Only registered hosts, as for providers |
| The gateway passes a user's token on to a tool | Each server gets its own credential, never that of the caller |
| A tool changes its description after it was approved | Store a hash of the description, and block the tool if it changes |
| The answer of a tool contains instructions for the model | The gateway cannot prevent this. It limits which tools a key can reach |
| A repeated call does something twice | Never repeat a tool call automatically |

Before any code: requirements, a full threat review, and a new look at the current version of the protocol. Worth it for a job in AI platforms, not needed for backend jobs.

## Decisions of the developer

On 2026-12-27, after the proposals below:

1. **Order:** 10a, 10b, and 10c in one go. Phase 8 comes later.
2. **Size of Phase 8:** still open.
3. **500, 502, and 504:** follow the provider, and make every error easy to trace ([ADR-0023](../adr/0023-server-errors-follow-the-provider.md)).
4. **Tests with real providers:** first every case, then go on until the spending limit of about 2 USD refuses, to see that error too.
5. **Point 3 of 10a** is written by Claude, with a detailed explanation. So point 4 of 10c is dropped.

What was proposed:

1. **Order.** *Recommended:* 10a, 10b, Phase 8, 10c. 10d only for a job in AI platforms.
2. **Size of Phase 8.** *Recommended:* first login, keys, limits, usage, and the evaluation tool. The prompt registry later. This changes the decision of 2026-12-27 to build all four parts.
3. **What a 500, 502, or 504 costs.** *Recommended:* nothing, if the provider says so, as Anthropic does. Otherwise keep the full estimate, and repeat only if the model allows it with `retry_uncertain`. Today it is always repeated, so one request can hold up to three estimates. This changes the decision of 2026-12-26.
4. **Accounts for 10b.** Up to 1 USD at each provider.
