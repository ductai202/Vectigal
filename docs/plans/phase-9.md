# Phase 9 Plan: Kubernetes and Delivery

- Status: **Done** on 2026-12-27, and waits for the developer's review. Approved on the same day, with all recommendations. Evidence: [9a](../evidence/phase-9.md#phase-9a), [9b](../evidence/phase-9.md#phase-9b), [9c](../evidence/phase-9.md#phase-9c). This page is the plan as it was. The details are in the [design](../architecture/kubernetes.md)
- Date: 2026-12-27
- Order: before Phase 8, as the [approved roadmap](../ROADMAP.md#changes-proposed-to-the-original-plan) says

## Goal

Anybody can install Tollgate on a local cluster with documented commands, and see that the guarantees of Phases 4 to 7 still hold there: limits over several pods, no silent end of a stream, and a rollback.

## What must stay true

| Rule | How Kubernetes can break it | Test |
| --- | --- | --- |
| A stream never ends silently (FS-21, INV-06) | A pod gets new requests while it stops, or is killed before the drain of 25 s ends | Rolling update with open streams. Every stream ends with `[DONE]` or an error event |
| One limit holds over all pods (INV-04) | More pods, and pods that start and stop | One small limit, three pods, and a scale-up during the test |
| An unknown outcome is never free (INV-08) | A node or pod is killed in the middle of a request | Delete a pod with no grace period, then compare provider calls with the ledger |
| Old and new versions work together | Both run during an update, on one database | Update from the previous release to the new one, and back, under load |
| No secret in Git, logs, or values files (INV-10) | Secrets written into the chart | The chart takes only names of Secrets. Scan the rendered files |

## Architecture

```mermaid
flowchart LR
    client([Client]) --> svc[Gateway service]
    subgraph app[Namespace tollgate, from the Helm chart]
        svc --> gw["Gateway pods, 3 or more<br/>HPA, disruption budget"]
        cp["Control plane pods, 2"]
        job["Migration job<br/>before each update"]
    end
    subgraph deps[Development only, outside of the chart]
        redis[(Redis)]
        pg[(PostgreSQL)]
        fake[Fake provider]
    end
    gw -->|TLS| redis
    gw -->|TLS| cp
    gw --> fake
    cp --> pg
    cp -->|TLS| redis
    job --> pg
```

## Three parts

### 9a: Chart and first installation

- Helm chart for the gateway and the control plane: deployments, services, probes, resources, security settings, ConfigMaps, and a values schema that refuses wrong settings.
- PostgreSQL, Redis, and the fake provider for development, in separate files. In production they come from outside.
- The migration runs as a job before an update. If it fails, the old version stays.
- One command creates the cluster and its passwords and certificates, installs everything, and runs a smoke test.

### 9b: Behavior under change

- Rolling update, scale-up, disruption budget, network policies, and killed pods, each with a test.
- The gateway leaves the service before it drains. The grace period is longer than the drain.
- Rollback of the application. The database stays, because each migration works with the previous release too.

### 9c: Delivery and demo

- CI: chart lint, image scan, list of the parts of each image (SBOM), and the smoke test on a new cluster in GitHub Actions. That cluster is the staging environment.
- A tag builds versioned images, signs them, and publishes them in the GitHub registry, in public. Only the gateway and the control plane are published, and only after the image scan passes.
- Production approval is described, but there is no production.
- Deployment guide, and a demo script of three to five minutes that was actually run.

## Small choices, already made

| Topic | Choice | Why |
| --- | --- | --- |
| Local cluster | kind 0.33 | The same tool runs in GitHub Actions |
| Helm | Version 4 | [Version 3 gets its last security fixes on 2027-02-10](https://helm.sh/blog/helm-v3-end-of-life) |
| Autoscaling | CPU | Needs no extra adapter. Limit: many quiet streams use little CPU, so the report must say so |
| Ingress | None. The test uses a port of the service | No requirement needs one |
| Service mesh, operators | None | The brief excludes them |

## Found on this machine

| Finding | Effect |
| --- | --- |
| Docker Desktop 4.24 uses cgroup v1. [Kubernetes 1.35 and later do not start on it by default](https://kubernetes.io/docs/concepts/architecture/cgroups) | See decision 1 |
| kubectl is 1.27 | A matching version is needed |
| About 7 GB free on C:, and 7.6 GB of memory for Docker | The node image is a download of about 0.4 GB. Three gateways need little memory, but the full telemetry stays off during these tests |

## Decisions for the developer

In each case, the recommended answer A was chosen.

1. **Kubernetes on cgroup v1.**
   - A (recommended): change nothing on the machine. First try Kubernetes 1.37 with the setting that still allows cgroup v1. If it does not start, use 1.34 locally and the current version in GitHub Actions.
   - B: update Docker Desktop, or switch WSL to cgroup v2. Cleaner, but it changes the machine and restarts all containers, also those of other projects.
2. **Where images go. Decided: publish them in the GitHub registry, in public.** Others can then install without a build. The cost is signing them, and anybody can keep a version that was once published. The other choice was to build and scan only.
3. **TLS inside the cluster.**
   - A (recommended): TLS to Redis and to the control plane, with certificates made by the setup script. The code already refuses plain connections without a special setting.
   - B: that special setting. Less work, but the demo then shows an insecure installation.
4. **Downloads.** kind, Helm, a new kubectl, the node image, and an image scanner.

## Open risks

- A published image must hold no secret and no development key. A test looks into each image before it is published.
- A drain of 25 s ends a longer stream with an error. The client sees it, but must ask again.
- One laptop has one real node, so the loss of a machine is only simulated.
- Network policies are enforced by the network of kind. Another cluster can behave differently.
