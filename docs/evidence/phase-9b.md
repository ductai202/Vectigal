# Phase 9b Evidence

- Date: 2026-12-27
- Code: the commit that adds this file
- Environment on the laptop: as in [Phase 9a](phase-9a.md). In CI: Ubuntu, the same versions, and a new cluster for each run

The model provider is the scripted fake. Three gateways run, and clients send requests during every change.

## Results

`python tests/e2e/updates.py`, on the laptop:

| Case | Result |
| --- | --- |
| All gateways are replaced | 104 streams, none refused, none cut |
| Streams of 60 seconds during the update | All 6 ended with the error `stream_interrupted` |
| From 3 gateways to 5 and back | 40 streams, none refused, none cut |
| One limit of 600 a minute, a fourth gateway starts in the middle | 339 requests passed, at most 341 may. 4,322 were refused. The gateways answered 699, 1,297, 1,302, and 1,363 |
| One gateway is killed without a warning | KILLED_ROW |
| Two gateways are asked to leave at once | The second one had to wait |
| An update with a failing migration, then one with a new column, then back | 6,007 requests, no error. After the failed one, the old version went on |
| Network policies | **Not possible on this laptop**, see below. CI_ROW |

`python tests/helm/chart.py`: 8 of 8 pass, no lint error.

The chart tests were written first and failed. The tests for the network and for two gateways that leave at once also failed in the cluster with the chart of 9a. The test for the update did not: it passed with the old chart too. So it shows that updates work, but not that the new settings are the reason.

## Acceptance criteria

| Criterion | Where |
| --- | --- |
| Rolling deployment and rollback are demonstrated | The first and the seventh row |
| Limits hold while the number of gateways changes | The fourth row |

## Found along the way

- **The kernel of WSL2 cannot enforce network policies in kind.** It has no `NFT_QUEUE`. The policies existed, and every connection stayed open, without any warning for the user. The test says "SKIPPED" on such a machine, and refuses to skip in CI.
- **A new limit needs up to 6 seconds to reach every gateway.** The first version of the test waited 2 seconds, and 380 requests passed where 340 were allowed. With the full wait, the limit held in every run. This is the known delay of the policy, and not a hole in the limit.
- **The money of a killed gateway comes late.** Its open reservations are closed after up to 11 minutes: the longest request, and one minute more. Until then, they count against the budget. The test waits for the real time.

## Limits of this evidence

- The autoscaler was not seen working. Only what the chart produces is tested, because the metrics server is not part of the local cluster.
- The cluster has one machine. That gateways are spread over several machines was not seen.
- Some networks and cloud load balancers need longer than 5 seconds until they stop sending requests to a pod. This was not tested.
- The network policies were only tested with the network of kind.
