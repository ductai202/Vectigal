# Phase 9a Evidence

- Date: 2026-12-27
- Code: the commit that adds this file
- Environment: Windows 11 laptop with 8 CPUs, Docker 24.0.6 with cgroup v1. kind 0.33.0 with Kubernetes 1.37.0, Helm 4.3.3, kubectl 1.37.4. PostgreSQL 18, Redis 8, Dex 2.46.1

The model provider is the scripted fake. Everything ran in a cluster that was created only for this test.

## Results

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

## Acceptance criteria

| Criterion | Where |
| --- | --- |
| A clean local cluster installs from documented commands and passes smoke tests | [Commands](../../deploy/README.md#kubernetes-on-your-machine), and the results above |

The other criteria of Phase 9 belong to the parts 9b and 9c.

## Found along the way

- **The server certificate had the same name as its authority.** OpenSSL then takes it for a certificate that signed itself, and refuses it. Redis never became ready. The names now differ.
- **One good answer does not prove that a key works.** Each gateway loads the policy by itself, so for a short time only some of them know a new key. The smoke test now asks many times. A client that uses a key right after it was made can get a 401. This is not new, but three gateways make it visible.
- **An independent review found seven important points, all fixed.** The control plane accepted a connection to PostgreSQL without TLS, although the documents said "always TLS". The chart broke the way to replace the token of the gateways. A second `up.py` kept the old code running. Wrong names were only found after the migration. The guide for a company had gaps. The order of an update was described wrongly. Three claims were stronger than their tests.
- Helm on Windows reads `\` in a path as a special character. The script now gives it `/`.

## Limits of this evidence

- That the old version goes on after a failed migration is only tested in 9b. Here, only a failed first installation is.
- One node on one laptop. No cloud, no real load balancer, and no TLS in front of the gateway.
- Kubernetes 1.37 refuses cgroup v1 by default. The local cluster has a setting that allows it. GitHub Actions uses the same setting, but has cgroup v2.
