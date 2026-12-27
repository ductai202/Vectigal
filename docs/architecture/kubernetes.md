# Kubernetes and Delivery

- Status: Approved as a [plan](../plans/phase-9.md) on 2026-12-27. The details here were decided by Claude during the work, on the developer's order, and wait for the developer's review
- Phase: 9

## What must stay true

| Rule | How Kubernetes can break it | Defence |
| --- | --- | --- |
| A stream never ends silently (INV-06, FS-21) | A pod still gets requests while it stops, or is killed too early | A pause before the stop, and 45 s until it is killed |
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

![A pod leaves the service, finishes its streams, and only then stops](images/phase-9b-rolling.png)

**How a gateway leaves.** Kubernetes tells the pod to stop and takes it out of the service at the same time, so for a moment new requests still arrive. The pod therefore waits 5 s, and still answers. Then it takes no new request, gives running streams 25 s, ends the rest with an error that a client can read, and closes the reservations. After 45 s it would be killed.

**How an update runs.** First the migration. Then one new pod starts, becomes ready, and replaces an old one, so there are never fewer pods than before. A new pod is ready only when it has the policy.

**How to go back.** `helm rollback <revision>` brings the old version back, but not the old database. That works because a migration may only add things that the version before does not need. Removing a column takes two releases.

**When both sides of a contract change,** the order matters. Update one part first, with `controlPlane.image` or `gateway.image`, and then the other. The release notes must say so.

**Who may talk to whom.** Network policies allow only this:

| From | To |
| --- | --- |
| Anywhere | Gateway, port 8080 |
| Gateway | Control plane, and the ports of Redis, the providers, telemetry, and names (DNS) |
| Anywhere | Control plane, port 8443, where every call needs a token |
| Control plane and migration | The ports in `controlPlane.egressPorts` (PostgreSQL, Redis, identity provider), and names (DNS). The control plane also telemetry |
| Neither of them | The address of cloud metadata, `169.254.169.254` |

The gateway has no way to PostgreSQL. The policies know ports, not hosts: hosts are checked by the gateway itself. Port 53 is open to every address, also to the one of cloud metadata. The migration has its own rules, which are renewed before it runs. So the next update can always correct a wrong port.

**More pods under load.** `gateway.autoscaling` starts more gateways when their average CPU is above a value. The [load tests](../benchmarks/README.md#limit-of-one-gateway) showed that CPU is most likely what ends first. It is off by default, because it needs the metrics server in the cluster. While it is on, an update keeps the number of gateways that run. A rollback takes the number of the old revision, and needs `--force-conflicts`.

### Test cases

[`updates.py`](../../tests/e2e/updates.py) runs them in the cluster:

| Case | Expected |
| --- | --- |
| All gateways are replaced while 8 clients read streams | No request is refused, no stream is cut |
| A stream that is longer than the wait | Ends with the error `stream_interrupted` |
| From 3 gateways to 5 and back, with streams | The same |
| Far more requests than one limit of 600 a minute allows, on 3 gateways, and a fourth that starts in the middle | At most the limit passes, and every gateway got requests |
| One gateway is killed without a warning | Only its streams are cut. Every call of the provider reaches the ledger, the lost ones after up to 11 minutes with their full estimate |
| Two gateways are asked to leave at once | The second one must wait |
| The autoscaler is switched on, an update follows, and it is switched off | The number of gateways that Kubernetes wants never falls below the lowest one, and the update does not change it. The way back works |
| An update with a failing migration | It stops, and the old version goes on |
| An update of both services with a new column, then back | Requests pass all the time, and the old version works with the new column |
| A pod with the rights of a gateway calls PostgreSQL | No connection. The control plane and Redis answer |
| A wrong port for PostgreSQL is in force, then an update corrects it | A new control plane does not become ready. The update gets through, and it does |

## 9c: delivery

![A tag must be on main with all tests passed. Both images are built and scanned, then published and signed with the chart, and checked](images/phase-9c-release.png)

**Each change** is installed on a new cluster in GitHub Actions, with the same commands as on a laptop. This cluster is the staging environment: it lives for some minutes, and has no real data.

**A release** starts with a tag such as `v0.1.0`:

1. The commit must be on `main`, and all its tests must have passed.
2. Both images are built and scanned. A known serious vulnerability that has a fix, a secret, a file of the Development mode, a shell, or a root user stops the release. Each pull request runs the same scan.
3. The images are published for Intel and ARM, each with a list of its parts (SBOM) and a record of how it was built.
4. The chart gets the digests of these images, so it can never install others.
5. Images and chart are signed. There is no signing key that could be stolen: GitHub confirms which workflow of which repository made them.
6. The release is created. Then a second job without any login checks the signatures, as a user would do it.

**Production.** There is none. A company would add an approval step before its own installation: a GitHub environment with reviewers, or the approval of its own tool.

### Test cases

| Case | Expected |
| --- | --- |
| An image with a development setting, a shell, or that runs as root | [`images.py`](../../tests/helm/images.py) refuses it |
| A tag on a commit whose tests did not pass | Nothing is published |
| `cosign verify` with another identity | Refused |
| [`demo.py`](../../deploy/kind/demo.py) | Runs from start to end in less than 5 minutes |

## Known limits

- One laptop has one real machine. The loss of a machine is only simulated.
- Network policies depend on the network of the cluster. They are tested with the one of kind.
- A new certificate is only used after a restart of the control plane.
- The autoscaler was not seen reacting to load, because the metrics server is not part of the local cluster. Its lowest number, and an update while it is on, are tested.
