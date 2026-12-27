# Phase 5 Evidence

Each part was tested and recorded on its own: [5a](#phase-5a), [5b](#phase-5b), [5c](#phase-5c). A later part can close a gap that an earlier one names.

## Phase 5a

- Date: 2026-12-26
- Code: the commit that adds this file
- Environment: Windows 11 laptop. .NET SDK 10.0.405, Go 1.27.5, PostgreSQL 18 and Redis 8 in Docker 24.0.6

These are local runs with the scripted fake provider. No real provider was called.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Control-plane tests, with a real PostgreSQL and Redis | `dotnet test` in `control-plane/` | 270 of 270 pass |
| Gateway tests, Windows, with a real Redis | `go test ./...` in `gateway/` | Pass |
| Gateway tests, Linux container, with the race detector | `go test -race ./...` | Pass. After the last fixes, only the three changed packages ran again |
| Go lint | `golangci-lint run`, v2.16.0 | 0 issues |
| Whole system in containers | `python tests/e2e/policy.py` | Pass |
| Deliberate breakage of the gateway, new or changed cases | `python tests/mutation/run.py <names>` | All caught |
| Deliberate breakage of the control plane, 16 cases by hand | One change at a time, then `dotnet test` | All caught |

The full list of gateway breakages runs in CI.

### Acceptance criteria

| Criterion | Tests |
| --- | --- |
| Several gateways never pass a limit together (INV-04) | `TestGatewaysTogetherNeverPassALimit`, `TestGatewaysShareOneConcurrencyLimit` |
| A refused request uses up nothing | `TestARefusedRequestConsumesNothing` |
| Closing twice closes once | `TestClosingReturnsTheLeaseAndTheUnusedTokens` |
| Without Redis, no new requests (FS-14) | `TestWithoutRedis`, and the whole-system run stops Redis |
| A tenant administrator cannot pass the tenant's limits | `LimitTests`, and the script checks all three scopes |
| A revoked key stops within 2 s | The whole-system run |

In the whole-system run, three revoked keys stopped after 0.3, 0.5, and 0.3 s, and a disabled tenant after 0.3 s. The time includes the poll interval of the test. These are single runs on a laptop, not a measured bound.

### Found along the way

An independent review of the finished code found one critical and two important defects. All are fixed, and each has a test and a deliberate breakage.

- **One tenant could stop policy for everyone.** The control plane accepted `rpm: 0` with a burst, but the gateway refused the whole snapshot because of it.
- **A lowered token limit did not hold at first.** Each request that had started under the old limit filled the new, smaller bucket again.
- **In an outage of Redis, failed admissions took the places** of finished requests that waited to be closed.

It also found that an admission could arrive after its own close, and that a very slow Redis could cost the relay its lock. Both are fixed. The second fix has no test.

### Limits of this evidence

- The connection to Redis with TLS was not tested.
- Valkey was not tested.
- Nobody measured how much delay admission adds.
- An emptied Redis is not handled yet. That is Phase 5c.

## Phase 5b

- Date: 2026-12-26
- Code: the commit that adds this file
- Environment: Windows 11 laptop. .NET SDK 10.0.405, Go 1.27.5, PostgreSQL 18 and Redis 8 in Docker 24.0.6

These are local runs with the scripted fake provider, except the token measurement below.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Control-plane tests, with a real PostgreSQL and Redis | `dotnet test` in `control-plane/` | 315 of 315 pass |
| Gateway tests, Windows, with a real Redis | `go test ./...` in `gateway/` | Pass |
| Gateway tests, Linux container, with the race detector | `go test -race ./...` | Pass |
| Go lint | `golangci-lint run`, v2.16.0 | 0 issues |
| Whole system in containers | `python tests/e2e/policy.py` | Pass |
| Deliberate breakage of the control plane, 32 cases by hand | One change at a time, then `dotnet test` | All caught |

The full list of gateway breakages runs in CI.

### Acceptance criteria

| Criterion | Tests |
| --- | --- |
| Several gateways never pass a budget together (INV-01) | `TestGatewaysTogetherNeverPassALimit` |
| One attempt is charged once (INV-05) | `TestClosingChargesOnceAndWritesOneEvent`, `Every_attempt_is_charged_once_however_often_and_in_whatever_order_events_arrive` |
| An event leaves Redis only after its row is committed | `An_event_stays_in_redis_until_its_row_is_committed`, `A_crash_after_the_commit…` |
| An unknown outcome is charged at the estimate (INV-08) | `TestChargesWhatWasReallyUsed` |
| A broken event stops nothing | `A_broken_event_is_kept_apart_and_blocks_nothing` |
| Every call to the provider is in the ledger (INV-12) | The whole-system run |

In the whole-system run, a key with a budget of 600 micro-USD spent 451 in 41 requests, from 8 clients at once, and was then refused. The number of ledger entries was the number of calls that the provider logged, also after the control plane had been stopped for some requests.

### Found along the way

An independent review of the finished code found three important defects. All are fixed, and each has a test and a deliberate breakage.

- **One request could use up the month of a whole tenant.** A client could ask for an output of any size and leave, and the estimate stayed charged. More than the context window of the model is now refused.
- **A stream that never reached the provider was charged in some cases,** in 8 of 20 runs.
- **Incomplete numbers from a provider were believed,** so an answer could be free.

It also found that a rotated key starts with a fresh budget, and that the order of an upgrade matters. Both are now [documented](../architecture/limits-and-ledger.md#known-limits).

One gateway test was unstable on a busy machine. Its counters expired while it ran. The test was wrong, not the gateway.

### Token estimates against a real model

The estimate decides how much a request reserves. It was compared with the token counts of one free model through OpenRouter, with one request for each kind of text. The result is estimate divided by real count, so below 1 is too low.

| Text | Ratio |
| --- | --- |
| Digits | 0.91 |
| Chinese | 1.09 |
| Symbols | 1.37 |
| JSON | 1.63 |
| Vietnamese | 1.66 |
| Code | 1.68 |
| English | 1.95 |
| One word | 3.25 |

Other models count differently. [ADR-0012](../adr/0012-token-estimation.md) explains what a low estimate can cost.

### Limits of this evidence

- No call was made to OpenAI or Anthropic, and no invoice was compared.
- Throughput and added delay were not measured.
- An emptied Redis, or a gateway that is killed, is not handled yet. That is Phase 5c.

## Phase 5c

- Date: 2026-12-26
- Code: the commit that adds this file
- Environment: Windows 11 laptop. .NET SDK 10.0.405, Go 1.27.5, PostgreSQL 18 and Redis 8 in Docker 24.0.6

These are local runs with the scripted fake provider.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Control-plane tests, with a real PostgreSQL and Redis | `dotnet test` in `control-plane/` | 363 of 363 pass |
| Gateway tests, Windows, with a real Redis | `go test ./...` in `gateway/` | Pass |
| Gateway tests, Linux container, with the race detector | `go test -race ./...` | Pass |
| Go lint | `golangci-lint run`, v2.16.0 | 0 issues |
| Whole system in containers, with failures | `python tests/e2e/policy.py` | Pass |
| Deliberate breakage of the control plane, by hand | One change at a time, then the tests of that part | 41 of 41 caught, four of them only after a test was made stricter |

The full list of gateway breakages runs in CI.

### Acceptance criteria

| Criterion | Tests |
| --- | --- |
| The attempts of a killed gateway are charged, and its leases return (FS-13) | `TestSweepChargesWhatNobodyClosed`, and the whole-system run |
| A close after the sweep corrects the charge (FS-20) | `TestALateCloseCorrectsTheSweep` |
| An emptied Redis admits nobody until the budgets are back (FS-15) | `TestNobodyIsAdmittedUntilCountersAreRebuilt`, `BudgetCounterTests`, and the whole-system run |
| Wrong counters are repaired from the ledger (FS-16) | `BudgetCounterTests` |
| Too many waiting events stop admission (FS-19) | `TestTooManyWaitingEventsStopAdmission` |
| Only a platform administrator can correct a cost, with a reason | `CorrectionTests`, `AccessTests` |

In the whole-system run:

- PostgreSQL was paused during three requests. All three were in the ledger afterwards.
- A gateway was killed during a request. The next one charged the estimate. The test moves the end of the reservation, instead of waiting for 11 minutes.
- Redis was stopped and started again without its data. A budget that was used up was still used up, a revoked key was still refused, and the counter was the sum of the ledger. Until the control plane was back, nobody was admitted.

### Time of the comparison

Measured once, on the same laptop with other containers running. PostgreSQL kept its files in memory, so a real disk is slower.

| Step | Data | Time |
| --- | --- | --- |
| Sum the ledger | 1,000,000 entries in the month, 5,000 keys | 0.5 to 0.7 s |
| Write the counters | 10,000 counters | About 50 ms, in which Redis serves nobody else |
| Write the counters | 10,000 counters and 2,000 waiting events | About 65 ms |

### Found along the way

The first version passed its tests. Then an independent review found four important defects, and its fixes led to a fifth. All are fixed.

- **A gateway with a policy file stopped for good after 100,000 requests.** Nobody read its usage events, and too many waiting events stop admission. It now writes none.
- **Each finished request left a mark in Redis for a day instead of an hour.** At 100 requests per second that would be about 1 GB, by calculation. Only swept attempts need the day.
- **No test noticed when the gateway did not wait for `hydrated`.** One now does. The whole-system run also keeps the control plane stopped after Redis is emptied, and checks that 20 requests in a row are refused.
- **A revoked key worked again for a moment.** If Redis was emptied while the control plane was away, gateways had an old snapshot, and admission opened about a second before the revocations were back. The stricter whole-system run found this, not the review. Both now return in one step.
- **Summing a large ledger could time out each time, so admission would stay closed.** The limit is now 5 minutes instead of 30 seconds. No test covers this, and the largest ledger that still works is unknown. It is a [known limit](../architecture/limits-and-ledger.md#known-limits).

The review also led to smaller fixes: one unreadable reservation no longer hides others, and an administrator can confirm an estimate.

### Limits of this evidence

- No call was made to OpenAI or Anthropic.
- One Redis and one PostgreSQL, without replicas. A failover of either was not tested.
- The time from the loss of a large Redis until requests pass again was not measured.
- Load was not tested. That is Phase 7.
