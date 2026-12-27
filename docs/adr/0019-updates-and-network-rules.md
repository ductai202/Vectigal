# 0019: Updates replace one pod at a time, and network rules are always on

- Status: Accepted on 2026-12-27
- Date: 2026-12-27

## Context

A gateway holds streams that can last for minutes. An update, a smaller number of gateways, or an emptied machine stops pods all the time, and clients must not notice more than necessary. The way back must work too, although the database has already changed. And a gateway that somebody has broken into should not reach the database.

## Decision

- **Updates:** Kubernetes starts one new pod, waits until it is ready, and only then stops an old one. A pod that must stop still answers for 5 seconds, then has 25 seconds for running answers, and ends the rest with an error.
- **Database:** a migration may only add things that the version before does not need. So going back never changes the database.
- **Network:** the chart always creates network policies for both services. They allow ports, not hosts.
- **More pods under load:** possible by average CPU, but off by default.

## Alternatives considered

- **Two complete installations, and a switch between them (blue and green).**
- **A small part of the traffic for the new version first (canary).**
- **Waiting for streams without a limit.**
- **A migration back, run by `helm rollback`.**
- **A service mesh, or a proxy for all calls to the outside.**
- **A switch that turns the network policies off.**

## Advantages

- No extra tool: everything is part of Kubernetes.
- There are never fewer gateways than before the update.
- An update ends in a known time, because no stream can hold it up.
- The way back is one command, and does not touch data.
- The gateway has no way to PostgreSQL, even with a stolen password.

## Trade-offs

| Alternative | What it does better | Why we did not choose it |
| --- | --- | --- |
| Blue and green | Goes back in a second | Needs twice the pods, and the database is shared anyway |
| Canary | A bad version hurts few clients | Needs a tool that splits traffic and compares numbers |
| No limit for streams | No stream is cut | One stream of 10 minutes would hold up every update |
| A migration back | The old schema returns | It would delete what the new version has written |
| Service mesh, or a proxy | Knows host names, not only ports | One more system to run. The gateway checks hosts itself |
| A switch for the policies | Works in unusual clusters | Somebody would leave it off. Ports can be changed instead |

A stream that is longer than 25 seconds is cut by an update, with an error that a client can read. Removing a column takes two releases.

## Implementation

- [`gateway.yaml`](../../deploy/helm/tollgate/templates/gateway.yaml) and [`control-plane.yaml`](../../deploy/helm/tollgate/templates/control-plane.yaml), with the shared parts in [`_helpers.tpl`](../../deploy/helm/tollgate/templates/_helpers.tpl).
- [`network.yaml`](../../deploy/helm/tollgate/templates/network.yaml): the ports of the gateway follow from its settings. The control plane reads its ports from `controlPlane.egressPorts`, because its connection strings are in a Secret.
- [`updates.py`](../../tests/e2e/updates.py) does all of this in a cluster while clients send requests.

## Consequences

- Network policies only work if the network of the cluster enforces them. Kubernetes gives no warning if it does not. kind on WSL2 is such a case, so this test runs in CI.
- Some networks need a moment until the rules hold for a new pod. In kind it was about a second, in which a new pod could reach PostgreSQL.
- A database on an unusual port needs `controlPlane.egressPorts`. A provider inside the cluster, whose pods listen on another port than its service, needs `gateway.egressPorts`.
- The rules of the migration are a hook, so they are new before it runs. `helm uninstall` leaves them behind, like the last migration job.
- The autoscaler needs the metrics server. It has not been tried with real numbers yet. Switching it off, and a rollback, need `--force-conflicts`, because Helm does not take a number that another part has set.
- The chart reads the number of running gateways from the cluster. A tool that only renders the chart, such as Argo CD, cannot do that, and must be told to ignore `replicas`.
- Many quiet streams use memory and little CPU, so the autoscaler does not see them.
