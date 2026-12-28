# Vectigal chart

Installs [Vectigal](https://github.com/ductai202/tollgate-ai), a gateway between your applications and LLM providers with tenants, limits, budgets, fallback, and a usage ledger.

It creates the gateways, the control plane, a job that prepares the database before each installation and update, network policies, and rules that keep enough copies running during maintenance. It does **not** bring PostgreSQL, Redis, an identity provider, or monitoring.

> This is a portfolio project. It was tested in local clusters, not in production.

## Before you install

- Kubernetes 1.34 or newer, and Helm 4
- PostgreSQL 18 and Redis 8, both with TLS
- An identity provider with OpenID Connect for the administrators
- The Secrets that the [deployment guide](https://github.com/ductai202/tollgate-ai/blob/main/deploy/README.md#kubernetes-in-a-company) describes. The chart only gets their names

## Install

```sh
helm install tollgate oci://ghcr.io/ductai202/charts/tollgate --version <version> \
  --namespace tollgate --values my-values.yaml --wait --timeout 10m
```

An update first migrates the database. With many millions of ledger entries, give it more time, for example `--timeout 40m`.

## Required settings

| Setting | Meaning |
| --- | --- |
| `gateway.redis.url` | `rediss://host:port` |
| `gateway.providerHosts` | The hosts of the providers that may be called, for example `api.openai.com` |
| `controlPlane.signIn.authority` | Address of the identity provider, with `https` |
| `secrets.database`, `secrets.redis`, `secrets.gatewayToken`, `secrets.tls` | Names of Secrets that exist already |

Set `controlPlane.platformAdministrators` too, or nobody can create the first tenant. `helm show values oci://ghcr.io/ductai202/charts/tollgate` explains all settings, and a wrong name is refused.

## Images and signatures

The chart names both images by their digests. The images and the chart are signed, and the [deployment guide](https://github.com/ductai202/tollgate-ai/blob/main/deploy/README.md#check-who-made-it) shows how to check that.

Licensed under the [Apache License 2.0](https://github.com/ductai202/tollgate-ai/blob/main/LICENSE).
