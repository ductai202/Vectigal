# 0018: One Helm chart that takes only the names of Secrets, and always uses TLS

- Status: Accepted on 2026-12-27
- Date: 2026-12-27

## Context

Both services must be installed together, in the right order: first the database change, then the services. Others should be able to do this with one command. Passwords, certificates, and a provider's API keys are needed, but must never be in Git, in a values file, or in the history of Helm.

## Decision

One Helm chart installs the gateway, the control plane, and the migration. It takes the names of existing Secrets, and has no field for a secret itself. Connections between the parts always use TLS, also to PostgreSQL. Only telemetry may go to an `http://` address. PostgreSQL, Redis, and an identity provider are in a second chart that is only for development.

## Alternatives considered

- **Kustomize, or plain files.**
- **One chart for each service.**
- **PostgreSQL and Redis as parts of the product chart.**
- **Secrets as values, or an operator that fetches them from a store.**
- **A setting that switches TLS off.**

## Advantages

- One command installs the right versions together, and one command goes back.
- Any tool can create the Secrets: by hand, from a store, or sealed in Git. The chart does not care.
- A wrong or unknown setting stops the installation instead of being ignored.
- The laptop, CI, and production use the same chart, with other values.

## Trade-offs

| Alternative | What it does better | Why we did not choose it |
| --- | --- | --- |
| Kustomize | No template language, easier to read | No checked settings, no step before an update, no way back in one command |
| Two charts | Each service can be updated alone | One version for both is easier to test. When a release needs a certain order, `gateway.image` and `controlPlane.image` can be changed one after the other |
| Database in the chart | Really one command | Suggests that a database without backup is fine. A company has its own |
| Secrets as values | Simpler to start | Helm keeps all values in the cluster, and people commit values files |
| A switch for TLS | Easier to try | Somebody would use it in production |

Templates are hard to read. We accept that, keep them short, and test what they produce.

## Implementation

- [`deploy/helm/tollgate`](../../deploy/helm/tollgate): the product. [`values.schema.json`](../../deploy/helm/tollgate/values.schema.json) refuses unknown settings.
- [`migration.yaml`](../../deploy/helm/tollgate/templates/migration.yaml) is a hook that Helm runs before an installation and an update. Only this job gets the connection of the database owner.
- [`deploy/helm/development`](../../deploy/helm/development) creates passwords and certificates in the cluster when it is installed for the first time, and keeps them afterwards.
- [`up.py`](../../deploy/kind/up.py) creates a cluster with kind, builds the images, and installs both charts.
- [`chart.py`](../../tests/helm/chart.py) checks the rendered files, and [`cluster.py`](../../tests/e2e/cluster.py) the running system.

## Consequences

- During an update, both services change at the same time, in no fixed order. A release that needs an order must say so.
- The control plane and the migration now refuse a connection to PostgreSQL without `SSL Mode=VerifyFull` outside Development, in [`StartupChecks.cs`](../../control-plane/src/ControlPlane/StartupChecks.cs).
- Somebody must create the Secrets first. The [guide](../../deploy/README.md) lists them.
- The development chart puts its passwords into the history of Helm. That is only fine because the cluster is thrown away.
