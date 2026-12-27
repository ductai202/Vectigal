# Phase 6 Evidence

Each part was tested and recorded on its own: [6a](#phase-6a), [6b](#phase-6b), [6c](#phase-6c). A later part can close a gap that an earlier one names.

## Phase 6a

- Date: 2026-12-26
- Code: the commit that adds this file
- Environment: Windows 11 laptop. .NET SDK 10.0.405, Go 1.27.5, PostgreSQL 18 and Redis 8 in Docker 24.0.6

These are local runs with the scripted fake provider and prepared answers.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Control-plane tests, with a real PostgreSQL and Redis | `dotnet test` in `control-plane/` | 371 of 371 pass |
| Gateway tests, Windows, with a real Redis | `go test ./...` in `gateway/` | Pass |
| Gateway tests, Linux container, with the race detector | `go test -race ./...` | Pass |
| Go lint | `golangci-lint run`, v2.16.0 | 0 issues |
| Whole system in containers | `python tests/e2e/policy.py` | Pass |
| Deliberate breakage of the new or moved code | `python tests/mutation/run.py <names>` | 27 of 27 caught |

The full list of 144 gateway breakages runs in CI.

### Acceptance criteria

| Criterion | Tests |
| --- | --- |
| Random policies and health never lead to a forbidden deployment (INV-02) | `TestNoDecisionBreaksAHardRule`: 20,000 random cases against a second version of the rules |
| The same snapshot, health, and request give the same decision | The same test decides twice, the second time with another order in the document |
| Each strategy orders as designed | `TestStrategiesOrderTheAllowedDeployments`, `TestTheAliasChoosesItsDeployment` |
| The client hears which rule left nothing | `TestTheErrorNamesTheRuleThatLeftNothing`, `TestErrorsWhenNoDeploymentIsLeft` |
| The decision can be read afterwards | `TestTheDecisionCanBeReadInLogAndTrace` |
| Go and C# accept the same aliases | `TestRefusesTheSharedInvalidRouting`, `TestAcceptsWhatTheControlPlaneCompiles`, `RoutingTests` |

In the whole-system run, an alias had three deployments. The cheapest was in a region that the tenant does not allow. The second cheapest was used, and the log named the reason.

### Found along the way

An independent review found two important defects. Both are fixed, with tests that fail when a fix is taken out.

- **A deployment that never answers kept all requests of a `latency` alias.** Without a measurement it ranked first, to get one, and it never got one. A failed call now sends it to the last place for 5 minutes.
- **A temporary problem was reported as a wrong request.** If the only deployment that could express a request had no credential, the client got a 400, and would not have tried again. It now gets a 503.

The review also showed four broken versions of the code that no test noticed. Three have a test now. The fourth is which error the client sees when two adapters refuse the same request.

One older test depended on the speed of the machine, and failed under load. It now waits for the event and not for a time.

### Limits of this evidence

- No call was made to OpenAI or Anthropic.
- Latency was tested with artificial delays, not with real traffic.
- The time that a decision takes was not measured. That is Phase 7.

## Phase 6b

- Date: 2026-12-26
- Code: the commit that adds this file
- Environment: Windows 11 laptop. Go 1.27.5, .NET 10, PostgreSQL 18, and Redis 8 in Docker 24.0.6

These are local runs with the scripted fake provider and prepared answers.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Gateway tests, Windows, with a real Redis | `go test ./...` in `gateway/` | Pass |
| Gateway tests, Linux container, with the race detector | `go test -race ./...` | Pass |
| Go lint | `golangci-lint run`, v2.16.0 | 0 issues |
| Whole system in containers | `python tests/e2e/policy.py` | Pass |
| Deliberate breakage of the new or moved code | `python tests/mutation/run.py <names>` | 42 of 42 caught |

The control plane has no change, so its tests ran only in CI. CI also runs the full list of 174 gateway breakages.

### Acceptance criteria

| Criterion | Tests |
| --- | --- |
| Each failure is repeated only where the table allows it, and charged as it says (INV-08) | `TestEachFailureIsRepeatedOnlyWhereItMay`, `TestAProviderThatCannotBeReachedIsReplaced` |
| Output of two attempts never mixes, and a tool call is never repeated (INV-07, INV-14) | `TestOutputOfTwoAttemptsNeverMixes`: four kinds of failure, at seven positions |
| No call without its own reservation, at its own price (INV-12) | `TestEveryAttemptHasItsOwnReservation`, `TestEveryAttemptHasItsOwnPrice` |
| Three attempts at most, within the deadline | `TestAtMostThreeAttempts`, `TestALongWaitIsLeftToTheClient` |
| A request counts once, and needs one concurrency lease (FS-13) | `TestAttemptsShareOneSmallLimit`, with a real Redis |
| The client sees one quiet stream | `TestTheClientSeesOneQuietStreamDuringAWait` |
| Nothing starts for a client that left, or after shutdown | `TestNothingIsRepeatedForAClientThatLeft`, `TestAWaitNeverOutlivesTheRequest`, `TestShutdownEndsAWait` |

In the whole-system run, the cheapest deployment always answered 500. The next one answered the client, and the log had both attempts. The failed one was in the ledger with its full estimate.

### Found along the way

An independent review found no defect in the money or the output. It ran 500 random requests, and each reservation was closed exactly once. It did find these, and all are fixed:

- **Two gaps in the tests.** Nothing checked the price and the credential of a later attempt, or a provider that cannot be reached. The code was right, but a broken version passed.
- **`Retry-After` was ignored** if it was a date, or came with a 500. That was harmless while the gateway only passed it on.
- **An account out of funds was called three times** if the body of its 429 was slow.
- **A client that left during the second admission** was logged as an error of the provider.
- **Long streams held a copy of the prompt** that they no longer needed. With 20 streams of 1.8 MB prompts, the memory went from 110 MB to 74 MB, the same as before this phase.

### Limits of this evidence

- No call was made to OpenAI or Anthropic.
- The memory was measured once, on one laptop.
- The added latency of a fallback was not measured. That is Phase 7.

## Phase 6c

- Date: 2026-12-26
- Code: the commit that adds this file
- Environment: Windows 11 laptop. Go 1.27.5, .NET 10, PostgreSQL 18, and Redis 8 in Docker 24.0.6

These are local runs with the scripted fake provider and prepared answers.

### Results

| Check | Command | Result |
| --- | --- | --- |
| Gateway tests, Windows, with a real Redis | `go test ./...` in `gateway/` | Pass |
| Gateway tests, Linux container, with the race detector | `go test -race ./...` | Pass |
| Go lint | `golangci-lint run`, v2.16.0 | 0 issues |
| Whole system in containers | `python tests/e2e/policy.py` | Pass |
| Deliberate breakage of the new or moved code | `python tests/mutation/run.py <names>` | 43 of 43 caught |

The control plane has no change, so its tests ran only in CI. CI also runs the full list of 213 gateway breakages.

### Acceptance criteria

| Criterion | Tests |
| --- | --- |
| In an outage, attempts stay within the budget (FS-05) | `TestAnOutageIsLeftAlone`: 40 requests, 10 calls of the broken deployment, and no error for the client. `TestTheRetryBudgetIsATenthOfTheRequests`, `TestRetriesStopWhenTheirBudgetIsUsedUp` |
| An account without funds is left at once (FS-06) | `TestAnUselessAccountOpensTheCircuitAtOnce`, `TestAnAccountWithoutFundsOpensForEveryProvider` |
| Recovery starts with a few probes (FS-07) | `TestOneProbeAtATimeUntilThreeSucceed`, `TestAProbeThatSaysNothingMakesRoom`, `TestAProbeAlwaysEnds` |
| Only failures of the provider count | `TestWhatCountsAsAFailure`, `TestAClientThatLeavesSaysNothingAboutTheProvider`, `TestASlowClientIsNotTheFaultOfTheProvider` |
| No decision leads to an open circuit | `TestNoDecisionBreaksAHardRule`, now with random circuits too |
| The client hears when to come back, and is not blamed | `TestWhenEveryCircuitIsOpenTheClientHearsWhenToComeBack`, `TestAnOpenCircuitIsNotBlamedOnTheRequest` |

The tests of the state run on a fake clock, so they check minutes without waiting.

In the whole-system run, the first deployment refused the credential. All 20 requests succeeded, and it was called once.

### Found along the way

An independent review found four important defects. All are fixed, with tests:

- **Anthropic's answer for an empty account, 402, did not open the circuit.** Only the 429 of OpenAI did.
- **A burst could close a healthy deployment.** 10 quick refusals were compared with nothing, because 90 answers were still on their way. Running calls count now.
- **Old streams that broke were failures without a call.** They could open the circuit while all new calls worked.
- **Clients that read slowly could open the circuit for all tenants,** because the provider gave up on them.

It also led to smaller changes. An old outage is forgotten, and a retry that a limit refuses no longer uses the budget. Six broken versions of the code passed the tests, and none does now.

### A mistake in Phase 6b

Pull request 10 was merged although one of its checks had failed. The merge command hid the exit code of the check. The failed check was the list of breakages: one of 174 was no longer noticed, because the same rule had moved to a second place. The behavior was right. This phase removes the duplicate, and `forget-uncertain` guards the rule.

### Limits of this evidence

- No call was made to OpenAI or Anthropic.
- The numbers of the circuit and the budget are first values. Phase 7 tests them under load.
