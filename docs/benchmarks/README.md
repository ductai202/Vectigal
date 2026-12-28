# Benchmark Report

- Measured: 2026-12-27, from 03:27 to 07:57, on one laptop, in [two rounds](#two-rounds)
- Raw data: every run is in [`data/`](data), with its commit, its settings, and the CPU and memory of each container
- Repeat it: `python tests/load/run.py`, close to three hours

**These numbers hold for this laptop only.** The model provider is a fake that answers at once, so they show the cost of the gateway, and not how fast a model answers.

## Results against the targets

| Target | Result | Met |
| --- | --- | --- |
| NFR-01: at most 10 ms added at p99, 500 requests/s | 1.5 to 2.9 ms added, in six runs | Yes |
| NFR-02: 1,000 streams at the same time on one gateway, no error | 18,000 streams in three runs, no error | Yes |
| NFR-03: memory per slow stream stays bounded | 40 to 47 KiB of live Go objects and 23 to 32 KiB of stacks for each, about the same with 100, 300, and 600 streams. The whole container used 162 to 195 MiB with 600 | Yes |
| NFR-04: a revoked key stops within 2 s at p99 | 0.52 s at p99, 0.54 s at most, with 200 keys | Yes |
| NFR-05: gateways serve for 15 minutes without the control plane | They did, in the [incident](../incidents/2026-12-26-control-plane-away.md) of Phase 7b | Yes |
| NFR-06: one limit holds over all gateways | 619 requests passed three gateways, in each of three runs. 620 were allowed | Yes |
| NFR-07: no stream ends silently at a shutdown | None did, in the [fault tests](../evidence/phase-7.md#phase-7b) of Phase 7b | Yes |
| NFR-08: no key or prompt in telemetry | The [search for canary strings](../evidence/phase-7.md#phase-7a) of Phase 7a finds none | Yes |

One result is not good: in a sudden outage, [91 of 101 clients get an error although a healthy provider is there](#outage-in-the-middle-of-100-requests).

## How it was measured

![k6, the gateways, Redis, and the fake providers each have their own CPUs](../architecture/images/phase-7c-bench.png)

- Intel laptop with 4 cores and 8 threads. Docker has all 8 threads, called CPUs here, and 7.6 GB. Two of these CPUs can share one core, so the parts still disturb each other a little.
- The gateway has 2 CPUs, the provider 2, k6 2, Redis 1, and everything else 1. Telemetry is on, with 1 of 10 traces, and so are limits, budgets, and the ledger.
- k6 starts requests at a fixed rate, also when the gateway gets slow.
- Each test ran three times, except the provider alone in the limit test, the CPU profile, and the revocation of 200 keys. Those ran once.
- "CPU" is the mean while k6 was sending, and 100% is one CPU. Where a peak matters, it is there too.

### Two rounds

A review of the first round found mistakes in the tests, so eight of them were changed and measured again. **The first results of these eight are replaced, and not used here.**

| Tests | Commit | Remark |
| --- | --- | --- |
| Overhead, streams, size of a request, proxies | `6dda301`, with one changed file that was not committed yet | First round. The mean CPU also includes a few seconds before and after the load, so it is a little too low |
| Limit, slow clients, failing provider, outage, slow Redis, several gateways, revoked keys | `9857a96` | Second round |
| CPU profile | `e729fa9` | Second round. It only gives the script more time to read the profile |

The gateway's code is the same in both rounds, apart from the text of one log line. The first run of overhead was thrown away and repeated, because a cleanup program of Windows was running.

## Overhead

500 requests/s for 60 seconds, first to the provider alone, then through the gateway. All values are milliseconds.

| Telemetry | Run | Provider alone, p99 | Through the gateway, p99 | Added at p50 | Added at p95 | Added at p99 |
| --- | --- | --- | --- | --- | --- | --- |
| On | 1 | 0.66 | 2.17 | 0.59 | 0.89 | 1.52 |
| On | 2 | 0.58 | 2.35 | 0.59 | 1.05 | 1.77 |
| On | 3 | 0.62 | 2.32 | 0.60 | 0.99 | 1.69 |
| Off | 1 | 0.59 | 2.19 | 0.59 | 1.04 | 1.60 |
| Off | 2 | 0.62 | 3.48 | 0.60 | 1.15 | 2.86 |
| Off | 3 | 0.64 | 2.14 | 0.61 | 0.94 | 1.51 |

- The columns "Added" are the difference of two percentiles. That is not exactly the percentile of the added time, which nobody can measure for a single request.
- The slowest 1 of 1,000 requests got 4 to 12 ms slower.
- The gateway's own metric says 0.3 ms at p50 and 1.0 ms at p99. It is lower because it does not see the network between k6 and the gateway.
- Telemetry on or off makes no difference that is larger than the difference between runs.
- The gateway used 35 to 38% of one CPU.

## Limit of one gateway

The load goes up in steps of 20 seconds, until the target misses more than 1% of the requests or p99 is above one second.

![p99 with rising load, for the provider alone and through the gateway](images/limit.svg)

| | Followed until | First step it could not follow | CPU of the gateway there, mean and peak |
| --- | --- | --- | --- |
| Provider alone | 4,000/s | 5,000/s | |
| Gateway, run 1 | 3,000/s | 4,000/s | 180% and 190%, of 200% |
| Gateway, run 2 | 2,500/s | 3,000/s | 182% and 192% |
| Gateway, run 3 | 2,500/s | 3,000/s | 178% and 188% |

- **Up to 1,500 requests/s, p99 stayed below 80 ms.** At 2,000/s it was between 45 and 245 ms, and it rises fast after that.
- No request failed. Those that are missing were never sent, because all 1,000 clients of k6 were still waiting.
- **The gateway's CPU is most likely what ends first.** It was almost used up in all three runs, while Redis was at 69 to 74% of its CPU and the provider at 55% of 200%.
- These steps use up to 1,000 connections, and the overhead test at most 200. That is probably why p99 at 500 requests/s is higher here, at 3 to 14 ms.

**Where the CPU time goes,** from [this profile](data/cpu-profile.pb.gz) of 30 seconds. The gateway answered 1,000 requests/s, all of them, with [75% of one CPU, and 94% at the peak](data/profile.json).

| Part | Share |
| --- | --- |
| Connection to the provider: send, read, and wake the waiting request | 25% |
| Write the answer to the client | 16% |
| Two calls to Redis for each request | 15% |
| Log line and metrics of each request, with the library for metrics | 12% |

- The rest is mostly the HTTP server and the Go runtime. Of the whole, 29% is time in the operating system, mostly for network calls. It is spread over these parts.
- **The second call to Redis, which settles the cost, takes twice as much as the first,** 10% and 5%. We did not look for the reason. It would be the first place to look if the gateway had to get faster. No target is missed, so nothing was changed.
- The profile counts 48% of a CPU, and Docker 75%. We do not know why they differ, so use the shares and not the seconds.

## Streams

1,000 clients at the same time for 60 seconds. Each stream has 100 pieces, one every 100 ms.

| Run | Streams | Errors | First piece, p50 | First piece, p99 | CPU | Memory of the container |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 6,000 | 0 | 111 ms | 560 ms | 47% | 179 MiB |
| 2 | 6,000 | 0 | 121 ms | 228 ms | 49% | 208 MiB |
| 3 | 6,000 | 0 | 125 ms | 267 ms | 54% | 250 MiB |

The provider itself waits 100 ms before the first piece. The slow ones are probably from the start, when 1,000 clients arrive at once. The memory of the container grew from run to run. The live objects did not: 18.7 MB before run 2, and 18.3 MB before run 3. These tests start with a new gateway, so they do not say how a gateway behaves that has run for days. A test of several hours would show whether it stops growing. We did not run one.

## Slow clients

Each client asks for 20 MB and reads slowly, for one minute. The values are from three runs, one after the other on the same gateway.

| Clients | Each reads | Live Go objects for each | Stacks for each | Memory of the container, runs 1, 2, 3 | What happened |
| --- | --- | --- | --- | --- | --- |
| 100 | 200 bytes/s | 40 to 56 KiB | 24 to 33 KiB | 28, 81, 75 MiB | **The gateway ended them after 30 to 40 seconds** |
| 100 | 2,000 bytes/s | 40 KiB | 22 to 28 KiB | 43, 78, 97 MiB | All kept |
| 100 | 20,000 bytes/s | 40 KiB | 23 to 25 KiB | 51, 83, 109 MiB | All kept |
| 300 | 20,000 bytes/s | 40 to 42 KiB | 28 to 32 KiB | 106, 115, 138 MiB | All kept |
| 600 | 20,000 bytes/s | 40 to 47 KiB | 30 to 31 KiB | 195, 162, 183 MiB | All kept |

- The 56 KiB are from a gateway that had just started. All other values with 100 clients are 40 KiB.
- The container needs more than objects and stacks. In the first run, 600 clients needed about 290 KiB each. We assume that most of the rest is buffers of the operating system, and memory that Go keeps for later.
- **A client that reads, but very slowly, is cut too.** The rule is "no data accepted for 30 seconds". Our explanation, which we did not test: the operating system accepts new data only after a larger part of its buffer is free, and at 200 bytes/s that takes longer than 30 seconds. A model writes some hundred bytes in a second and a person's connection is much faster, so this should hurt nobody.
- The clients did not notice the end within the minute, because they still had old data to read. The gateway's own count of open streams fell from 100 to 0.

## A provider that fails

50 streams start every second. The first deployment fails all the time. The three runs differ by one request at most.

| Fault | Second deployment | Clients with an answer | Clients with an error | Calls to the broken one | Calls to the second one |
| --- | --- | --- | --- | --- | --- |
| 429 | No | 0 | 3,001 | 12 | |
| 429 | Yes | 3,001 | 0 | 12 | 3,001 |
| No answer | No | 0 | 7,501 | 3,012 | |
| No answer | Yes | 4,489 | 3,012 | 3,012 | 4,489 |

- With 429, the circuit opens after a few calls, and the fallback takes everything. No client notices.
- With no answer, the gateway learns nothing for 60 seconds. All 3,012 requests from that time get an error, which is not repeated because the model may have run. After that, the fallback takes everything. The first [incident](../incidents/2026-12-26-provider-silent.md) shows the same.

## Outage in the middle of 100 requests

101 requests are running when their provider begins to answer 503. A second, healthy deployment is there.

| Run | Answers | Errors | Repeated on the broken one | Moved to the healthy one |
| --- | --- | --- | --- | --- |
| 1 | 10 | 91 | 10 | 10 |
| 2 | 10 | 91 | 10 | 10 |
| 3 | 10 | 91 | 10 | 10 |

Each deployment accepts second and third attempts for at most 10% of its own requests in the last minute, and always at least 10. The healthy one had no requests of its own yet, so it accepted 10, and refused the rest. This protects it from a sudden wave, but here it had nothing else to do. [ADR-0015](../adr/0015-circuits-and-retry-budget.md) accepted this knowingly. Now there is a number for it.

It only concerns requests that are already running. Later ones go to the healthy deployment first, because the circuit of the broken one is open.

**Proposal, not done. The developer decides:** a deployment that had no failure in the last minute accepts more moves from others, for example 100 a minute. Repeats on the same deployment keep the minimum of 10. The price is a larger wave on a small second provider.

## Slow Redis

200 requests/s for 40 seconds, three runs. Redis stands still again and again, 3 seconds after it last came back.

| Redis stands still for | Answers | Refused with 503 | p50 | p99 |
| --- | --- | --- | --- | --- |
| Never | 8,001 | 0 | 1.0 to 1.1 ms | 2 to 3 ms |
| 0.1 s | 8,001 | 0 | 1.1 to 1.2 ms | 106 to 122 ms |
| 0.4 s | 8,001 | 0 | 1.1 to 1.3 ms | 403 to 424 ms |
| 1.5 s | 6,890 to 6,893 | 1,108 to 1,110 | 1.3 to 1.4 ms | 971 to 972 ms |

Short stops only cost time. After one second the gateway refuses, as designed, because it cannot check the limits.

## Several gateways

Each gateway has 1 CPU here, and the provider only 1. Three runs each.

![p99 with rising load, for 1, 2, and 3 gateways](images/several-gateways.svg)

| Gateways | Followed until, runs 1, 2, 3 | At the first step it could not follow: CPU of each gateway | CPU of Redis, mean and peak |
| --- | --- | --- | --- |
| 1 | 2,000, 1,500, 1,500/s | 98 to 102% | 41 to 47%, 53% |
| 2 | 3,000, 2,500, 2,500/s | 90 to 96% | 73 to 77%, 85% |
| 3 | 2,500, 3,000, 2,500/s | 64 to 78% | 81 to 88%, 98% |

- Two gateways do clearly more than one, about 1.6 times as much. With one and with two, the gateways' own CPU was used up.
- **Three were not better than two.** The gateways had CPU time left. **Redis is the first suspect:** it does its work on one CPU, and that was almost full. All requests here use the same few counters, but more tenants would not help, because one Redis does the work for all of them.
- This test cannot prove it. k6 and all the rest share the same 8 CPUs, and k6 used a whole one too, of its two. The proof needs several machines.
- **One limit over three gateways:** 600 requests a minute with a burst of 20, for one minute at 100 requests/s. In each of three runs, 619 passed and 5,382 were refused. At most 620 were allowed.

## Revoked keys

200 keys are revoked one after the other, with a random pause between them, while 100 other requests/s go on. The time starts when the administrator sends the request.

| | p50 | p95 | p99 | Longest |
| --- | --- | --- | --- | --- |
| The Admin API has answered | 9 ms | 25 ms | 29 ms | 55 ms |
| The gateway refuses the key | 231 ms | 491 ms | 524 ms | 539 ms |

A background worker writes the marker of a revoked key into Redis, and looks for new ones about twice a second. So a key waits between almost nothing and half a second, and the average is about the half of that.

## Size of a request

Median of p50 and p99 over three runs, in milliseconds.

| Prompt | Rate | Provider alone, p50 | Gateway, p50 | Provider alone, p99 | Gateway, p99 |
| --- | --- | --- | --- | --- | --- |
| 1 KB | 200/s | 0.45 | 1.01 | 0.72 | 1.97 |
| 100 KB | 100/s | 0.66 | 1.99 | 1.49 | 4.09 |
| 1 MB | 20/s | 2.24 | 7.87 | 5.95 | 15.03 |

A prompt of 1 MB costs about 6 ms more, because the gateway reads and checks all of it.

## Go and ASP.NET Core

Two proxies that do the same small work: check a token, change the model name, and pass the answer on. **They are not the gateway, and this does not compare the languages in general.** One developer wrote both in a short time, and neither was tuned.

![CPU use with rising load for both proxies](images/proxies.svg)

| Three runs each | Go | ASP.NET Core |
| --- | --- | --- |
| p50 at 500 requests/s | 0.51 to 0.53 ms | 0.51 to 0.53 ms |
| p99 at 500 requests/s | 1.1 to 1.4 ms | 1.4 to 1.6 ms |
| CPU at 500 requests/s | 18% | 24 to 26% |
| CPU at 2,000 requests/s | 50 to 56% | 75 to 80% |
| CPU with 500 streams | 27 to 32% | 32 to 33% |
| Most memory at 500 requests/s | 16 to 107 MiB | 58 to 106 MiB |
| Most memory in the whole test | 100 to 116 MiB | 141 to 159 MiB |
| Followed until | 4,000 to 5,000/s | 4,000 to 5,000/s |

- **For a client, both are the same at 500 requests/s.** A real model needs hundreds of milliseconds, so half a millisecond does not matter.
- The Go proxy used less CPU at medium load, about a third less at 2,000 requests/s. Near the limit, both are equal, and there k6 is a limit too.
- Speed alone would not justify Go here. The reason is in [ADR-0001](../adr/0001-control-and-data-plane.md): learning Go is a goal of this project.

## Running totals of the ledger

Measured in Phase 10, apart from the tests above: `python tests/load/totals.py`, with PostgreSQL 18.7 and nothing else of Vectigal. All entries are in one month, for 100 tenants, 1,000 projects, and 10,000 keys. Medians, with the lowest and highest value.

| | 1 million entries | 10 million entries |
| --- | --- | --- |
| Sum the whole month, as v0.1.0 does each minute | 492 ms (478 to 539) | **8.9 s** (6.8 to 12.6) |
| Read the totals | 4.6 ms (4.3 to 6.5) | **7.2 ms** (6.0 to 9.3) |
| Add a batch of 500 entries, with the trigger | 66 ms (57 to 1,778) | 208 ms (175 to 1,086) |
| The same without the trigger | 41 ms (36 to 155) | 179 ms (147 to 341) |
| Size of the ledger, and of the totals | 458 MiB, 7.3 MiB | 4.4 GiB, 6.6 MiB |

- The time for the sum grows with the ledger. The time for the totals only depends on how many keys, projects, and tenants there are.
- **The trigger costs 25 to 30 ms for each batch of 500.**
- The machine was not quiet: other tests ran during both measurements, and at the start of the one with 10 million entries. The difference between the two ways is far larger than that, but do not use the single numbers for anything else.
- Raw data: [1 million](data/totals-1000000.json), [10 million](data/totals-10000000.json).

## What these numbers cannot say

- How a server, a cloud network, or a real provider behaves.
- What happens after hours. The longest single load took three minutes.
- How the limits behave with many tenants. All requests had one or two keys, which is the worst case for one counter in Redis, and the best case for memory.
