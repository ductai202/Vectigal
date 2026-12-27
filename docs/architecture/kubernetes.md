# Kubernetes and Delivery

- Status: Approved as a [plan](../plans/phase-9.md) on 2026-12-27. The details here were decided by Claude during the work, on the developer's order, and wait for the developer's review
- Phase: 9

## What must stay true

| Rule | How Kubernetes can break it | Defence |
| --- | --- | --- |
| A stream never ends silently (INV-06, FS-21) | A pod still gets requests while it stops, or is killed too early | A pause before the stop (9b), and 45 s until it is killed |
| One limit holds over all pods (INV-04) | Pods start and stop at any time | Counters are in Redis, never in a pod |
| An unknown outcome is never free (INV-08) | A pod is killed in the middle of a request | Its reservation is closed later, with the full estimate |
| Old and new versions work together | Both run during an update | Each migration also works with the version before |
| No secret in Git, logs, or values (INV-10) | A password in a values file | The chart has no field for a secret, only for the name of one |

## 9a: chart and first installation

![The chart installs gateways, control planes, and a migration job. PostgreSQL, Redis, and Dex come from a second chart that is only for development](images/phase-9a-cluster.png)

**Two charts.** [`deploy/helm/tollgate`](../../deploy/helm/tollgate) is the product. [`deploy/helm/development`](../../deploy/helm/development) has everything that a company brings itself: PostgreSQL, Redis, an identity provider, a fake model provider, passwords, and certificates. It is for a laptop and for CI, and never for production.

**What the product chart needs from outside,** all by name:

| Object | Content |
| --- | --- |
| Secret with the database | Two connection strings: one for the service, one for the owner of the tables. Only the migration gets the second |
| Secret with Redis | The connection of the control plane, and the password for the gateways |
| Secret with the token | What gateways show, and what the control plane accepts. Two entries, so that a token can be replaced without a gap |
| TLS Secret | Certificate and key of the control plane |
| ConfigMap with an authority | Optional. Who signed the certificates, if it is not a public one. Both services trust it in addition to the public ones |
| Secret with credentials of providers | Optional. One entry for each `credential_ref` |

**Always TLS.** Gateways reach the control plane and Redis only over TLS. The chart has no setting to switch this off. The control plane itself refuses anything else for PostgreSQL, Redis, and the identity provider outside of Development. Only telemetry may go to an `http://` address.

![The installation: cluster, services around it, migration, and then both services](images/phase-9a-install.png)

**Migration first.** A job runs before an installation and before each update. If it fails, Helm stops, and the old version goes on.

**Locked containers.** No root, no writable disk, no Linux capabilities, no access to the API of Kubernetes.

**Settings are checked.** `values.schema.json` refuses unknown names and wrong types, so a typing mistake does not become a silent default.

### Sign-in for development

Earlier tests signed their own administrator tokens, which the control plane only accepts in Development mode. In the cluster it runs in its normal mode, and [Dex](https://dexidp.io) issues real OpenID Connect tokens over TLS. So the smoke test also covers this path for the first time.

### Test cases

| Case | Expected |
| --- | --- |
| The chart without required settings | Helm refuses, and names what is missing |
| A release name that is too long | Helm refuses, before the migration changes the database |
| An unknown setting, for example a password | Helm refuses |
| Every container | Not root, read-only disk, no capabilities, memory limit, no token of Kubernetes |
| The rendered files | No secret, and only the migration mentions the owner of the tables |
| Installation on an empty cluster | Migration, then all pods ready |
| Smoke test | An administrator signs in, creates a tenant and a key, publishes routing. A request, a stream, a refused limit, and a revoked key behave as before. The cost reaches the ledger |
| The database cannot be reached | The migration fails, and nothing is installed |

## 9b: behavior under change

Written before 9b begins, in this file.

## 9c: delivery

Written before 9c begins, in this file.

## Known limits

- One laptop has one real machine. The loss of a machine is only simulated.
- Network policies depend on the network of the cluster. They are tested with the one of kind.
- A new certificate is only used after a restart of the control plane.
