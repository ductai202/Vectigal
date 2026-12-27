# Phase 9 Evidence

Each part was tested and recorded on its own: [9a](#phase-9a), [9b](#phase-9b), [9c](#phase-9c). A later part can close a gap that an earlier one names.

## Phase 9a

- Date: 2026-12-27
- Code: the commit that adds this file
- Environment: Windows 11 laptop with 8 CPUs, Docker 24.0.6 with cgroup v1. kind 0.33.0 with Kubernetes 1.37.0, Helm 4.3.3, kubectl 1.37.4. PostgreSQL 18, Redis 8, Dex 2.46.1

The model provider is the scripted fake. Everything ran in a cluster that was created only for this test.

### Results

| Check | Command | Result |
| --- | --- | --- |
| New cluster, images, and installation | `python deploy/kind/up.py` | Installed in 203 seconds, measured on commit `e1098fe`. The run in CI took 160 seconds on commit `2e2df32` |
| Smoke test in that cluster | `python tests/e2e/cluster.py` | Pass, 10 checks |
| Control-plane tests, with real PostgreSQL and Redis | `dotnet run --project tests/ControlPlane.Tests` | 395 of 395 pass, 9 of them new |
| Rendered chart, and the lint of Helm | `python tests/helm/chart.py` | 6 of 6 pass, no lint error |

What the smoke test saw:

- A token of Dex is accepted. A wrong password gives no token. No token and a token with a changed signature are refused. The control plane is not in Development mode: its API description is not public.
- A new key works on every gateway, a stream ends with `[DONE]`, a request limit refuses, and the cost reaches the ledger.
- A revoked key is refused by every gateway after 2 seconds.
- No key, token, or password of PostgreSQL, Redis, or the sign-in is in the logs of the gateways, the control planes, and the migration.
- With a wrong password for the database, the migration fails for that reason, and nothing is installed.

By hand, once: with the setting for a private authority, the gateway image trusts 151 authorities instead of 150, and .NET 113 instead of 112. So the public ones, which a provider like OpenAI needs, stay.

The tests for the chart were written first, and failed before the chart existed.

### Acceptance criteria

| Criterion | Where |
| --- | --- |
| A clean local cluster installs from documented commands and passes smoke tests | [Commands](../../deploy/README.md#kubernetes-on-your-machine), and the results above |

The other criteria of Phase 9 belong to the parts 9b and 9c.

### Found along the way

- **The server certificate had the same name as its authority.** OpenSSL then takes it for a certificate that signed itself, and refuses it. Redis never became ready. The names now differ.
- **One good answer does not prove that a key works.** Each gateway loads the policy by itself, so for a short time only some of them know a new key. The smoke test now asks many times. A client that uses a key right after it was made can get a 401. This is not new, but three gateways make it visible.
- **An independent review found seven important points, all fixed.** The control plane accepted a connection to PostgreSQL without TLS, although the documents said "always TLS". The chart broke the way to replace the token of the gateways. A second `up.py` kept the old code running. Wrong names were only found after the migration. The guide for a company had gaps. The order of an update was described wrongly. Three claims were stronger than their tests.
- Helm on Windows reads `\` in a path as a special character. The script now gives it `/`.

### Limits of this evidence

- That the old version goes on after a failed migration is only tested in 9b. Here, only a failed first installation is.
- One node on one laptop. No cloud, no real load balancer, and no TLS in front of the gateway.
- Kubernetes 1.37 refuses cgroup v1 by default. The local cluster has a setting that allows it. GitHub Actions uses the same setting, but has cgroup v2.

## Phase 9b

- Date: 2026-12-27
- Code: the commit that adds this file
- Environment on the laptop: as in [Phase 9a](#phase-9a). In CI: Ubuntu, the same versions, and a new cluster for each run

The model provider is the scripted fake. Three gateways run, and clients send requests during every change.

### Results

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

### Acceptance criteria

| Criterion | Where |
| --- | --- |
| Rolling deployment and rollback are demonstrated | The first row, and the one with the new column |
| Limits hold while the number of gateways changes | The rows about the limit and the autoscaler |

### Found along the way

- **Switching the autoscaler on took two of three gateways away.** Helm then removes the number of gateways, and Kubernetes takes 1 until the autoscaler corrects it. An independent review predicted this, and a new test showed it. The chart now keeps the number that runs.
- **A wrong port could have blocked every later update.** The migration runs before Helm changes the network rules, so it met the old, wrong ones. It now has its own rules. The review predicted this, but it was not seen: kind enforces the rules late, so a migration can get through even with wrong ones.
- **A rollback while the autoscaler is on is refused at first.** Helm finds a number of gateways that it did not set. A second review predicted this, and the test now covers it. The guide now names `--force-conflicts`. The attempt also showed a trap: after a refused rollback, `helm rollback` without a revision goes to the version that you wanted to leave.
- **Rules need a moment for a new pod.** In CI, a new pod could reach PostgreSQL in about its first second. After that, it could not.
- **The kernel of WSL2 cannot enforce network policies in kind.** It has no `NFT_QUEUE`. The policies existed, and every connection stayed open, without any warning for the user. The test says "SKIPPED" on such a machine, and refuses to skip in CI.
- **A new limit needs up to 6 seconds to reach every gateway.** The first version of the test waited 2 seconds, and 380 requests passed where 340 were allowed. With the full wait, the limit held in every run. This is the known delay of the policy, and not a hole in the limit.
- **The review also found tests that proved too little.** The one with the killed gateway did not look at the amounts, and the update did not replace any gateway. Both do now. The table shows only results of the corrected tests.
- **The money of a killed gateway comes late.** Its open reservations are closed after up to 11 minutes: the longest request, and one minute more. Until then, they count against the budget. The test waits for the real time.

### Limits of this evidence

- The autoscaler was not seen reacting to load, because the metrics server is not part of the local cluster. Only its lowest number, and how it lives together with updates, were tested.
- In the update, the new gateway image has the same content as the old one, under another name.
- That the address of cloud metadata is closed was only checked in the rendered chart.
- The cluster has one machine. That gateways are spread over several machines was not seen.
- Some networks and cloud load balancers need longer than 5 seconds until they stop sending requests to a pod. This was not tested.
- The network policies were only tested with the network of kind.

## Phase 9c

- Date: 2026-12-27
- Code: the commit that adds this file
- Environment: as in [Phase 9a](#phase-9a)

### Before the first release

| Check | Command | Result |
| --- | --- | --- |
| What must not be in an image | `python tests/helm/images.py tollgate-gateway tollgate-control-plane` | Both clean. Before the change, it found `appsettings.Development.json` in the control plane |
| The same check with an image that is not clean | `python tests/helm/images.py redis:8-alpine` | Refused: runs as root, has a shell |
| An image made for this check, with a hidden shell, a private key, a Docker login, settings for Staging, and the Development mode | `python tests/helm/images.py tollgate-bad-image` | Refused, and all five are named. The first version of the check let all of them pass |
| Whole system, now without that file in the image | `python tests/e2e/policy.py` | Pass |
| The chart gets a version and two digests | `python deploy/helm/release.py 0.2.0 <digest> <digest>`, then `helm template` | The packaged chart names both images by these digests. A wrong digest is refused |
| Demo | `python deploy/kind/demo.py --fast` | 71, 75, and, after the last change, 73 seconds, without the time to explain. Three to five minutes with it is an estimate |

In the demo, an update cut none of 24 streams. A killed gateway cut 4, and refused 8 until it was back, while 20 went on.

### The first release

[v0.1.0](https://github.com/ductai202/tollgate-ai/releases/tag/v0.1.0), from commit `60761e1`, after all three workflows had passed on it.

| Check | Result |
| --- | --- |
| [The workflow](https://github.com/ductai202/tollgate-ai/actions/runs/52051314343) | Passed on the first run: `publish` in 3 min 9 s, `check` in 9 s |
| Signatures | The job `check` verified both images and the chart, without a login |
| Public | The laptop has no login for the registry, and could pull the chart and start the images |
| Digests | The two in the published chart are those of the published images |
| Parts lists | Both images have one for Intel and one for ARM |
| Install from the registry | `helm install` with the published chart and images, in the local cluster with its settings. Then `python tests/e2e/cluster.py`: all 10 checks passed |

Not done: checking the signatures with cosign on the laptop, where it is not installed.

### Limits of this evidence

- Only the Intel images are scanned and run. The ARM images come from the same code, and nobody has started them.
- There is no production, and no approval step was tried.
