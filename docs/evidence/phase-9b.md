# Phase 9b Evidence

- Date: 2026-12-27
- Code: the commit that adds this file
- Environment on the laptop: as in [Phase 9a](phase-9a.md). In CI: Ubuntu, the same versions, and a new cluster for each run

The model provider is the scripted fake. Three gateways run, and clients send requests during every change.

## Results

`python tests/e2e/updates.py`, on the laptop, right after the installation in a new cluster:

| Case | Result |
| --- | --- |
| All gateways are replaced | 104 streams, none refused, none cut |
| Streams of 60 seconds during the update | All 6 ended with the error `stream_interrupted` |
| From 3 gateways to 5 and back | 40 streams, none refused, none cut |
| One limit of 600 a minute, a fourth gateway starts in the middle | 335 requests passed, at most 337 may. 4,282 were refused. The gateways answered 690, 1,269, 1,321, and 1,337 |
| The autoscaler is switched on, an update follows, and it is switched off | Kubernetes never wanted fewer than 3 gateways. The update kept the 5 that ran |
| One gateway is killed without a warning | 40 streams complete, 4 cut, 4 refused until it was back. The provider got 79 calls, and the ledger has 79. 4 of them came late, each with a cost of 242 micro-USD |
| Two gateways are asked to leave at once | The second one had to wait |
| An update of both services with a failing migration, then one with a new column, then back | 6,685 requests, no error. After the failed one, the old version went on |
| Network policies | **Not possible on this laptop**, see below. In CI: a pod with the rights of a gateway reaches the control plane, Redis, and the provider, but not PostgreSQL and not the identity provider. Nobody reaches the internal port 8081 |
| A wrong port for PostgreSQL is in force | Only in CI: a new control plane did not become ready, and the next update corrected it |

The [run in CI](https://github.com/ductai202/tollgate-ai/actions/runs/52044554710) passed all of these too, on a new cluster: 96 and 40 streams without a loss, 332 of at most 334 requests with one limit, 4,173 requests during the update, and 81 of 81 calls in the ledger.

`python tests/helm/chart.py`: 8 of 8 pass, no lint error.

The chart tests were written first and failed. The tests for the network and for two gateways that leave at once also failed in the cluster with the chart of 9a. The test for the update did not: it passed with the old chart too. So it shows that updates work, but not that the new settings are the reason.

## Acceptance criteria

| Criterion | Where |
| --- | --- |
| Rolling deployment and rollback are demonstrated | The first row, and the one with the new column |
| Limits hold while the number of gateways changes | The rows about the limit and the autoscaler |

## Found along the way

- **Switching the autoscaler on took two of three gateways away.** Helm then removes the number of gateways, and Kubernetes takes 1 until the autoscaler corrects it. An independent review predicted this, and a new test showed it. The chart now keeps the number that runs.
- **A wrong port could have blocked every later update.** The migration runs before Helm changes the network rules, so it met the old, wrong ones. It now has its own rules. The review predicted this, but it was not seen: kind enforces the rules late, so a migration can get through even with wrong ones.
- **A rollback while the autoscaler is on is refused at first.** Helm finds a number of gateways that it did not set. A second review predicted this, and the test now covers it. The guide now names `--force-conflicts`. The attempt also showed a trap: after a refused rollback, `helm rollback` without a revision goes to the version that you wanted to leave.
- **Rules need a moment for a new pod.** In CI, a new pod could reach PostgreSQL in about its first second. After that, it could not.
- **The kernel of WSL2 cannot enforce network policies in kind.** It has no `NFT_QUEUE`. The policies existed, and every connection stayed open, without any warning for the user. The test says "SKIPPED" on such a machine, and refuses to skip in CI.
- **A new limit needs up to 6 seconds to reach every gateway.** The first version of the test waited 2 seconds, and 380 requests passed where 340 were allowed. With the full wait, the limit held in every run. This is the known delay of the policy, and not a hole in the limit.
- **The review also found tests that proved too little.** The one with the killed gateway did not look at the amounts, and the update did not replace any gateway. Both do now. The table shows only results of the corrected tests.
- **The money of a killed gateway comes late.** Its open reservations are closed after up to 11 minutes: the longest request, and one minute more. Until then, they count against the budget. The test waits for the real time.

## Limits of this evidence

- The autoscaler was not seen reacting to load, because the metrics server is not part of the local cluster. Only its lowest number, and how it lives together with updates, were tested.
- In the update, the new gateway image has the same content as the old one, under another name.
- That the address of cloud metadata is closed was only checked in the rendered chart.
- The cluster has one machine. That gateways are spread over several machines was not seen.
- Some networks and cloud load balancers need longer than 5 seconds until they stop sending requests to a pod. This was not tested.
- The network policies were only tested with the network of kind.
