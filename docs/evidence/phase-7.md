# Phase 7 Evidence

Each part was tested and recorded on its own: [7a](#phase-7a), [7b](#phase-7b), [7c](#phase-7c). A later part can close a gap that an earlier one names.

## Phase 7a

- Date: 2026-12-26
- Code: the commit that adds this file
- Environment: Windows 11 laptop. Go 1.27.5, .NET 10, PostgreSQL 18, and Redis 8 in Docker 24.0.6. Prometheus 3.17.0, Jaeger 2.23.0, Grafana 13.4.1

These are local runs with the scripted fake provider.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Gateway tests, Windows, with a real Redis | the tests of `internal/server`, 150 of them | Pass |
| Gateway tests, Linux container, with the race detector | `go test -race ./...` | Pass |
| Go lint | `golangci-lint run`, v2.16.0 | 0 issues |
| Control-plane tests, with real PostgreSQL and Redis | `dotnet run --project tests/ControlPlane.Tests` | 386 of 386 pass |
| Alert rules | `promtool test rules alerts_test.yml` | Pass |
| Whole system with Prometheus, Jaeger, and Grafana | `python tests/e2e/telemetry.py` | Pass |
| Whole system, routing and limits | `python tests/e2e/policy.py` | Pass |
| Deliberate breakage of the new code | the entries of `tests/mutation/run.py` for it, against the related tests only | 27 of 27 caught |

In the whole-system run there were 293 series of the project. While Prometheus and Jaeger were stopped, every request was answered, and the slowest took 30 ms.

CI also runs the full list of 239 gateway breakages, and the whole-system test with Prometheus, Jaeger, and Grafana.

### Acceptance criteria

| Criterion | Tests |
| --- | --- |
| One trace shows a request up to its entry in the ledger | `telemetry.py`: the trace is read back from Jaeger. `TestATraceShowsEachStep`, `TestTheReservationCarriesTheTrace`, `An_entry_follows_the_decision_of_the_gateway` |
| No secret, no prompt, and no text of a client in telemetry (INV-10) | `telemetry.py` searches all logs, all traces, and all labels that were stored. `With_an_endpoint_metrics_and_traces_arrive_without_secrets` |
| A client cannot create series | `telemetry.py`: 100 invented model names added none. `TestAClientCannotAddSeries` |
| The overhead is only our own time | `TestOverheadIsOnlyOurOwnTime`, `TestAFailedOrSilentProviderIsNotOverhead`, `TestAProviderThatHangsUpIsNotOverhead`, `TestAPauseBeforeARetryIsNotOverhead` |
| A charge is counted once, and only when it is saved | `TestAChargeIsCountedOnce`, and the tests of a failed commit in `TelemetryTests` |
| Telemetry that is away stops nothing | `telemetry.py` stops Prometheus and Jaeger during traffic. `A_collector_that_is_away_stops_nothing` |
| Every alert fires, and stays quiet close to its limit | `alerts_test.yml` |

### Found along the way

The tests of the metrics found an old defect. When a client left during the first admission, the log blamed Redis. It says `client_cancelled` now.

An independent review found no critical defect, but five important ones. All are fixed, with tests that failed first:

- **An alert for a circuit that nobody uses.** One short burst of failures was enough, because a circuit without traffic stays in the state "probing". Calls must still fail now.
- **Alerts went on for 5 minutes after a restart that solved the problem.** Prometheus shows pushed values that long.
- **The loss of all data in Redis raised no alert.** Only a partial loss did. There is a metric and an alert for it now.
- **A client with a newer trace header lost the last span,** and the gateway wrote a usage event that broke our own contract. The charge was right.
- **Weak tests of the overhead and the charges.** Seven broken versions of the code passed. Six are caught now, see below for the seventh.

Smaller ones: text of a client in `tracestate` and the user agent reached the traces, anybody could have every request to the control plane traced, reading the metrics could close a circuit, a hanging Jaeger cost the last metrics at shutdown, one log line could be 1 MB, and the metrics of Npgsql showed the address and user of the database.

### Limits of this evidence

- If the gateway counted the time of writing the first bytes to the client as overhead, no test would notice. Today it does not.
- The first version of the gateway metrics was written before its tests. The deliberate breakages make up for that.
- The limits of the alerts are first values. The load tests of 7c give them a basis.
- The alerts name runbooks that come with 7b.
- After Prometheus itself loses its data, an old repair looks new once, and raises an alert.
- The path of a request to the control plane is in its trace, with IDs of tenants and keys.

## Phase 7b

- Date: 2026-12-26
- Code: the commit that adds this file
- Environment: Windows 11 laptop with 8 CPUs. Go 1.27.5, .NET 10, PostgreSQL 18, and Redis 8 in Docker 24.0.6. Prometheus 3.17.0, Grafana 13.4.1

These are local runs with the scripted fake provider.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Gateway tests, Windows, with a real Redis | `go test ./...`, 156 of them in `internal/server` | Pass |
| Gateway tests, Linux container, with the race detector | `go test -race ./...` | Pass |
| Go lint | `golangci-lint run`, v2.16.0 | 0 issues |
| Control-plane tests, with real PostgreSQL and Redis | `dotnet run --project tests/ControlPlane.Tests` | 386 of 386 pass |
| Alert rules | `promtool test rules alerts_test.yml` | Pass |
| Whole system, routing and limits | `python tests/e2e/policy.py` | Pass |
| Whole system with Prometheus, Jaeger, and Grafana | `python tests/e2e/telemetry.py` | Pass |
| Whole system with faults | `python tests/e2e/faults.py` | Pass |
| Deliberate breakage of the new and changed code | the entries of `tests/mutation/run.py` for it, against the related tests only | All caught |

CI also runs the full list of 248 gateway breakages, and `faults.py`.

What `faults.py` saw in the last run:

| Fault | Result |
| --- | --- |
| Both gateways are replaced, one after the other | 152 streams complete, 60 requests refused by a stopping gateway, none cut. The two streams that were too long ended with `stream_interrupted` |
| Redis stands still 5 times for 0.4 s | 519 requests, no error, the slowest took 0.5 s |
| Redis stands still for 4 s | 12 requests refused, the slowest after 1.0 s. A stream that was running ended well, and was charged later |
| A copy that is 6 s behind takes over | Requests failed for 1.8 s. The counter was right again 9 s later. 32 of 1,529 charges were lost, with 41 requests in the last second. An earlier run lost 8 of 1,611 |

### Acceptance criteria

| Criterion | Where |
| --- | --- |
| Every failure scenario is automated, or has a recorded run | [Failure tests](../architecture/failure-tests.md): 22 scenarios, each with its tests |
| Gateways can be replaced under streaming load without a silent cut (FS-21) | `faults.py rolling` |
| A failover of Redis loses only what was not yet in the ledger (FS-16) | `faults.py failover`, [incident](../incidents/2026-12-26-redis-failover.md) |
| Every alert has a runbook | [11 alerts](../runbooks/README.md) |
| Three incidents are written up from real runs | [Incidents](../incidents/README.md), with raw data and pictures |

### Found along the way

- **A silent provider never opened the circuit.** Every request failed for 7 minutes, with a healthy fallback next to it. Fixed, with tests that failed first.
- **No alert covered it.** ProviderErrors does now.
- **Docker killed gateways after 10 seconds.** They need up to 40 to end their streams. Streams were cut without a word, until the Compose files allowed that time.
- **Short outages were not on the dashboard.** The counters of refusals now exist from the start.
- **A change in the Admin API waits up to 60 seconds** for its 503 when PostgreSQL stands still. The answer is right, so the code stays as it is. The runbook says so.
- **`docker compose start` refuses the control plane** for some seconds after PostgreSQL was paused. The runbook says what to use.

An independent review found no critical defect, but a serious one in the first version of the circuit fix: after late failures, one quick failure could open a healthy circuit. It is fixed, with a test that failed first. The review also corrected the scope of ProviderErrors, one number in a report, and four weak places in `faults.py`.

### Limits of this evidence

- **If an alias gets no streams, its provider goes silent, and all clients leave before 10 minutes, nothing fires.** The circuit does not open either. This needs a decision, see the [review guide](../guides/review/phase-7b.md#for-you-to-decide).
- A provider that goes silent after the first token can keep the circuit closed.
- One client whose requests the provider refuses can trigger ProviderErrors, if it sends more than 10% of the traffic.
- A charge that a failover loses cannot be added to the ledger afterwards.
- UsageWaiting and RevocationWaiting are reported by the control plane. While it is away, only TelemetryMissing fires.
- The second run of the provider incident was made before the correction from the review. The correction does not concern late failures, and unit tests cover both.
- The load of the incidents is 10 requests a second. Load tests follow in 7c.

## Phase 7c

- Date: 2026-12-27
- Code: the commit that adds this file
- Environment: Windows 11 laptop with 8 CPUs. Go 1.27.5, .NET 10, PostgreSQL 18, and Redis 8 in Docker 24.0.6. k6 2.4.0

These are local runs with the scripted fake provider. The measured numbers are in the [benchmark report](../benchmarks/README.md).

### Results

| Check | Command | Result |
| --- | --- | --- |
| Twelve load tests, each started only when the machine was quiet | `python tests/load/run.py <test>`, one test at a time | Ran. Each result has its raw data. [Eight were measured twice](../benchmarks/README.md#two-rounds) |
| Gateway tests, Windows, with a real Redis | `go test ./...`, 158 of them in `internal/server` | Pass |
| Gateway tests, Linux container, with the race detector | `go test -race ./...` | Pass |
| Go lint | `golangci-lint run`, v2.16.0 | 0 issues |
| Control-plane tests, with real PostgreSQL and Redis | `dotnet run --project tests/ControlPlane.Tests` | 386 of 386 pass |
| Whole system, routing and limits | `python tests/e2e/policy.py` | Pass |
| Whole system with Prometheus, Jaeger, and Grafana | `python tests/e2e/telemetry.py` | Pass |
| Whole system with faults | `python tests/e2e/faults.py` | Pass |
| Deliberate breakage: profiles without an address | the entry `profiles-always` of `tests/mutation/run.py` | Caught |

CI also runs the full list of gateway breakages. It does not run the load tests.

### Acceptance criteria

| Criterion | Where |
| --- | --- |
| Results for each quality target are published with raw data, including those that miss | [Benchmark report](../benchmarks/README.md): all eight targets, five of them measured in this part |
| No claim about Go without a measurement | Two equal proxies, in the same report |

### Found along the way

- **The first test of slow clients measured nothing.** Docker Desktop read the answers for the clients on Windows, so the gateway never met a slow one. They now run in a container.
- **A client that reads 200 bytes/s is ended after 30 to 40 seconds,** although it does read. The report explains why.
- **In the first moment of an outage, a free healthy provider gets only 10 requests.** This follows the approved rule. A change is only proposed.
- **The independent review found wrong numbers in the first report.** The calls to a failing provider also counted calls of the test before it, five tests had run only once, and Redis was not named as a suspect for three gateways. The tests were changed, and eight were measured again.
- A second look at the new report found no serious mistake. Its eight small remarks are corrected.
- The breakage test for profiles matched two places in the code. CI refused it as invalid, so its first "caught" did not count. It now matches one place, and is caught.
- Mistakes in the scripts stopped three tests. They were measured again.

### Limits of this evidence

- One laptop, with short runs, and k6 on the same machine.
- It is not known if three gateways do more than two. The laptop is too small for that question.
- The memory of the gateway's container grew over three minutes of streams, while its live objects did not. No long run checked where that ends.
