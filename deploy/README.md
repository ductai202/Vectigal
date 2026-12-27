# Deployment

`compose/` holds the local environments: `compose.yaml` for the gateway, `control-plane.yaml` for the PostgreSQL of the control plane, and `full.yaml` for the whole system, which `tests/e2e/policy.py` starts. Three more files are added to `full.yaml`: `telemetry.yaml` for metrics and traces, `faults.yaml` for the fault tests, and `load.yaml` for the load tests. `observability/` has the dashboard and the alert rules. `postgres/` creates its database roles. `helm/tollgate` is the Kubernetes chart, `helm/development` has everything around it for a test, and `kind/` starts both on one machine.

## Docker Compose on your machine

```sh
python deploy/compose/up.py         # starts the whole system with a fake provider, always with empty data
python deploy/compose/up.py --down  # stops it, and deletes its data
```

It writes a token for the administrator, which is valid for 8 hours. The [web console](../console/README.md) is on `http://localhost:18090`. [Using Tollgate, step by step](../docs/guides/using-tollgate.md) continues from there.

## Kubernetes on your machine

You need Docker, Python, [kind](https://kind.sigs.k8s.io) 0.33, [Helm](https://helm.sh) 4, and kubectl 1.37. On Linux, `sh deploy/kind/tools.sh <folder>` downloads the last three and checks them.

```sh
python deploy/kind/up.py         # creates a cluster, builds the images, installs everything
python tests/e2e/cluster.py      # checks it, from the sign-in to the ledger
python tests/e2e/updates.py      # updates, scales, and kills it while clients send requests. Takes about 20 minutes
python deploy/kind/demo.py       # shows it, step by step. With --fast it does not wait for you
python deploy/kind/up.py --down  # deletes the cluster and its data
```

Your other clusters are not touched. To look around with kubectl, set `KUBECONFIG` to `deploy/kind/.kubeconfig`.

| Address | What it is |
| --- | --- |
| `http://127.0.0.1:30080/v1` | Gateway |
| `https://localhost:30443/admin/v1` | Control plane. Its console cannot be used in a browser here, because Dex has a name that only exists in the cluster. Use [Docker Compose](#docker-compose-on-your-machine) for it |
| `https://localhost:30556` | Sign-in with Dex, as `admin@tollgate.example`. The password is in the Secret `sign-in` |

## Kubernetes in a company

The chart `helm/tollgate` needs PostgreSQL 18, Redis 8 with TLS, and an identity provider with OpenID Connect. First create the roles and the database, as in [`postgres/10-roles.sh`](postgres/10-roles.sh). Then create these objects in the namespace. The chart only gets their names.

| Setting | Object | Keys |
| --- | --- | --- |
| `secrets.database` | Secret | `app` and `owner`: connection strings of [Npgsql](https://www.npgsql.org/doc/connection-string-parameters.html), with `SSL Mode=VerifyFull` |
| `secrets.redis` | Secret | `connection`: `host:port,ssl=true,password=...` for the control plane. `password`: the same password for the gateways |
| `secrets.gatewayToken` | Secret | `token`: at least 32 random characters, which the gateways show. `accepted`: the same token for the control plane, which can take several, one in each line |
| `secrets.tls` | Secret | `tls.crt` and `tls.key`, for the name `<release>-control-plane` |
| `secrets.providers` | Secret, optional | One key for each `credential_ref`, with the API key of the provider |
| `secrets.consoleClient` | Secret, only for the web console | `secret`: the secret of its client at the identity provider |
| `trustedAuthority` | ConfigMap, optional | `ca.crt`, if your own authority signed the certificates |

[`helm/tollgate/values.yaml`](helm/tollgate/values.yaml) explains all other settings, and [`kind/values.yaml`](kind/values.yaml) is a complete example. The gateway itself answers plain HTTP. Put a load balancer or an ingress with TLS in front of it.

```sh
helm install tollgate oci://ghcr.io/ductai202/charts/tollgate --version 0.1.0 --namespace tollgate --values my-values.yaml --wait --timeout 10m
```

- **Images:** the chart names the two published images by their digests, so it always gets exactly these. For a copy in your own registry, set `gateway.image.repository` and `controlPlane.image.repository`. For an image that you built yourself, also set `tag`, and `digest` to `""`, because a digest wins over a tag.
- **Redis** must run with `maxmemory-policy noeviction` and with append-only persistence. If it threw away keys, limits would be lost.
- **PostgreSQL** needs `SSL Mode=VerifyFull` in both connection strings, or nothing starts.
- **Web console,** from the release after 0.1.0 on: set `controlPlane.console.publicAddress` to the address that people type, `controlPlane.console.clientId`, and `secrets.consoleClient`. The identity provider needs a client for the authorization code flow, with the redirect address `<publicAddress>/signin/callback`. A person must have the same subject there as in tokens for the API. Some providers give each client its own subjects, and then both need the same client. An ingress must send this address to port 8443 of the control plane, with TLS on both parts of the way. Without these settings there is no console.
- **Release name:** at most 45 characters and no dot. The certificate of the control plane needs the name `<release>-control-plane`.
- **If the installation waits for minutes,** a Secret is probably missing or has another name. `kubectl --namespace tollgate get events` tells which one.
- **Network policies** are always created. Check that the network of your cluster enforces them, because Kubernetes gives no warning if it does not. If PostgreSQL, Redis, or the identity provider use other ports than 5432, 6379, and 443, set `controlPlane.egressPorts`. The gateway opens the ports in its addresses, and those in `gateway.egressPorts`. For a service inside the cluster, the port of its pods counts.
- **More gateways under load:** set `gateway.autoscaling.maxReplicas`. The cluster needs the metrics server. To switch it off again, add `--force-conflicts` to that one `helm upgrade`, because the number of gateways belongs to the autoscaler until then. A rollback needs it too, and starts with the number of gateways of that revision, until the autoscaler corrects it. If an update stops with a conflict over `replicas`, the autoscaler was at work at that moment: run it again.

An update is `helm upgrade` with the same values. To go back, find the number of the good revision with `helm history tollgate`, and use `helm rollback tollgate <revision>`. Always name the revision: after a rollback that failed, the default is the version that you wanted to leave. The database stays as it is, and the old version can work with that. [How this works](../docs/architecture/kubernetes.md#9b-behavior-under-change).

After a change of a Secret, restart both services: `kubectl --namespace tollgate rollout restart deployment/tollgate-gateway deployment/tollgate-control-plane`.

To replace the token of the gateways without a gap: write the old and the new token into `accepted` and restart the control plane, write the new one into `token` and restart the gateways, then remove the old line.

### Check who made it

Each release is signed by the workflow of this repository. With [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) 3, before you install:

```sh
for part in tollgate-gateway tollgate-control-plane charts/tollgate; do
  cosign verify "ghcr.io/ductai202/$part:0.1.0" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com \
    --certificate-identity https://github.com/ductai202/tollgate-ai/.github/workflows/release.yml@refs/tags/v0.1.0
done
```

The list of the parts of an image: `docker buildx imagetools inspect ghcr.io/ductai202/tollgate-gateway:0.1.0 --format '{{ json .SBOM }}'`.

### Publish a release

1. Merge the change, and wait until all workflows of that commit on `main` have passed.
2. `git tag v0.1.0 <commit> && git push origin v0.1.0`. The [release workflow](../.github/workflows/release.yml) does the rest.

If only the job `check` fails after the first release, the packages are still private. Make the three packages public in their settings on GitHub, which cannot be undone, and run that job again.

Never move a tag. If the job `publish` fails halfway, correct the reason and use the next number.

## Telemetry

`compose/telemetry.yaml` adds Prometheus, Jaeger, and Grafana to the whole system. It is for development only: there is no login and no TLS, and a restart loses the data. This command creates the passwords, starts everything, sends some requests, checks the result, and leaves it running:

```sh
python tests/e2e/telemetry.py --keep
```

| Address | What to look at |
| --- | --- |
| <http://127.0.0.1:13000> | Grafana, the dashboard **Tollgate**: start at the top row, then requests, providers, money, ledger, and runtime |
| <http://127.0.0.1:16686> | Jaeger: pick the service `tollgate-gateway` and open one trace from the request to the ledger. The `trace_id` of a log line finds its trace |
| <http://127.0.0.1:19090/alerts> | Prometheus: which alerts wait or fire. Nobody is called |

The alert rules are in [`observability/alerts.yml`](observability/alerts.yml). The number of gateways that should report is set there too, in `tollgate:gateways_expected`. Test the rules after a change:

```sh
docker run --rm -v "$PWD/observability:/rules:ro" --entrypoint promtool prom/prometheus:v3.17.0 test rules /rules/alerts_test.yml
```

Run this in `deploy/`. In Git Bash on Windows, put `MSYS_NO_PATHCONV=1` before it.

To stop everything: `docker rm --force $(docker ps --all --quiet --filter label=com.docker.compose.project=tollgate-full)`.
