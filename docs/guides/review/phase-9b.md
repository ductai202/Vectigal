# Phase 9b Review Guide

Phase 9a installed Tollgate in Kubernetes. Phase 9b makes it stay calm while things change: an update, more or fewer gateways, a machine that is emptied, a gateway that is killed. Network rules also limit who may talk to whom. The [design](../../architecture/kubernetes.md#9b-behavior-under-change) says what must stay true. No code of the gateway or the control plane changed.

## Workflow

![An update: the new gateway becomes ready first. The old one still answers for 5 seconds, takes nothing new, lets running streams end for up to 25 seconds, and closes its reservations](../../architecture/images/phase-9b-rolling.png)

The other parts of the system are as in the [picture of Phase 9a](phase-9a.md#architecture).

## Words, if Kubernetes is new to you

| Word | Meaning | Close to, for a .NET developer |
| --- | --- | --- |
| Rolling update | New pods replace old ones, one by one | A web farm that is updated server by server |
| `preStop` | What happens before the pod is told to stop | Code in front of `IHostApplicationLifetime.ApplicationStopping` |
| Grace period | Time until the pod is killed | `HostOptions.ShutdownTimeout` |
| Disruption budget | How many pods may be taken away at the same time, on purpose | No direct match |
| Autoscaler | Changes the number of pods by a measured value | Autoscale of an App Service plan |
| Network policy | Which pod may open which connection | Firewall rules, but by label and not by address |

## Reading order

1. [`_helpers.tpl`](../../../deploy/helm/tollgate/templates/_helpers.tpl), the last four parts: replacing, spreading, leaving, disruption.
2. [`network.yaml`](../../../deploy/helm/tollgate/templates/network.yaml): the rules. Compare them with the table in the design.
3. [`chart.py`](../../../tests/helm/chart.py): `replaces_pods_one_by_one`, `starts_more_gateways_only_if_asked`, and `limits_who_talks_to_whom`.
4. [`updates.py`](../../../tests/e2e/updates.py): each function is one row of the table of test cases.
5. [ADR-0019](../../adr/0019-updates-and-network-rules.md): why one pod at a time, and why the database never goes back.

## Try it

```sh
python deploy/kind/up.py
python tests/e2e/updates.py            # all of it, or name one: rolling, scale, one_limit, killed, ...
python deploy/kind/up.py --down
```

`update_and_back` leaves a test column in the database. Delete the cluster before you run it again.

## Questions to check

- Why does an old gateway still answer for 5 seconds after it was told to stop?
- A stream runs for 40 seconds, and an update starts. What does the client see, and what does the tenant pay?
- The new version added a column. Why may `helm rollback` leave it there?
- A gateway has the password of PostgreSQL. What still stops it?
- Why does a killed gateway lose streams, but no money?

What was tested is in the [Phase 9b evidence](../../evidence/phase-9.md#phase-9b).
