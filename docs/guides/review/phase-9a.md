# Phase 9a Review Guide

Tollgate now runs in Kubernetes. One command creates a cluster on your machine and installs everything. One thing changed in the control plane: outside Development it refuses a connection to PostgreSQL that does not check the certificate. The [design](../../architecture/kubernetes.md) says what must stay true.

## Architecture

![The chart installs gateways, control planes, and a migration job. PostgreSQL, Redis, and Dex come from a second chart that is only for development](../../architecture/images/phase-9a-cluster.png)

## Workflow

![The installation: cluster, services around it, migration, and then both services](../../architecture/images/phase-9a-install.png)

## Words, if Kubernetes is new to you

| Word | Meaning | Close to, for a .NET developer |
| --- | --- | --- |
| Pod | One running copy of a service | One process of your API |
| Deployment | "Keep three copies of this running" | A farm of servers that repairs itself |
| Service | One stable name in front of all copies | A load balancer |
| Secret, ConfigMap | Settings outside of the image | User secrets, and `appsettings.json` |
| Job | Runs once, until it is done | `dotnet ef database update` in a release pipeline |
| Probe | Kubernetes asks if the pod is alive and ready | `/healthz` with health checks |
| Helm chart | All of this as a template with settings | An installer |

## Reading order

1. [`values.yaml`](../../../deploy/helm/tollgate/values.yaml): every setting of the product. Note that there is no place for a password.
2. [`gateway.yaml`](../../../deploy/helm/tollgate/templates/gateway.yaml), then [`control-plane.yaml`](../../../deploy/helm/tollgate/templates/control-plane.yaml). Both use the same building blocks from [`_helpers.tpl`](../../../deploy/helm/tollgate/templates/_helpers.tpl).
3. [`migration.yaml`](../../../deploy/helm/tollgate/templates/migration.yaml): the only pod with the rights of the owner of the tables.
4. [`chart.py`](../../../tests/helm/chart.py): what the rendered chart must look like. It needs no cluster.
5. `Database` in [`StartupChecks.cs`](../../../control-plane/src/ControlPlane/StartupChecks.cs), with its tests in [`StartupTests.cs`](../../../control-plane/tests/ControlPlane.Tests/StartupTests.cs).
6. [`cluster.py`](../../../tests/e2e/cluster.py): the smoke test, from the sign-in to the ledger.
7. [ADR-0018](../../adr/0018-helm-chart.md): why one chart, why only names of Secrets, and why TLS cannot be switched off.

`deploy/helm/development` is only a stage for the test. Read it last, or not at all.

## Try it

With Docker running, and kind, Helm, and kubectl [installed](../../../deploy/README.md#kubernetes-on-your-machine):

```sh
python deploy/kind/up.py
python tests/e2e/cluster.py
python deploy/kind/up.py --down
```

## Questions to check

- A gateway starts while the control plane is down. Does it get requests? Why not?
- Where would a real password come from in your company, and does the chart have to know?
- The token of the gateways must be replaced. In which order, and why does the Secret have two entries?
- The migration fails during an update. What runs afterwards?
- Why does the smoke test ask 30 times if a new key works, and not once?

What was tested is in the [Phase 9a evidence](../../evidence/phase-9.md#phase-9a).
