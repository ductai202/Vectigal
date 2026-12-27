# Tests

Unit and integration tests live next to the code they cover, as is usual in Go and .NET. This folder only holds the checks that need more than one service.

| Kind | Where | Written in | Command |
| --- | --- | --- | --- |
| Unit and integration, gateway | `gateway/**/*_test.go` | Go | `go test ./...` in `gateway/` |
| Unit and integration, control plane | `control-plane/tests/ControlPlane.Tests` | C# (xUnit) | `dotnet test` in `control-plane/` |
| Contract between both services | The tests above, which read the same files in `contracts/` | Go, C# | As above |
| Whole system (end to end) | `tests/e2e` | Python, shell | `python tests/e2e/policy.py`, `python tests/e2e/telemetry.py`, `sh tests/e2e/smoke.sh` |
| Update from the last release, and the way back | `tests/e2e/upgrade.py` | Python | `python tests/e2e/upgrade.py` |
| Faults while requests run | `tests/e2e/faults.py` | Python | `python tests/e2e/faults.py` |
| Recorded incidents, 12 to 30 minutes each | `tests/e2e/incidents.py` | Python | `python tests/e2e/incidents.py provider`, `redis`, or `control-plane` |
| Helm chart, without a cluster | `tests/helm` | Python | `python tests/helm/chart.py` |
| Unit and components, console | `console/src/**/*.spec.ts` | TypeScript (Vitest) | `npm test` in `console/` |
| Whole system, used in a browser | `tests/console` | TypeScript (Playwright), Python | `npm ci` in `tests/console/`, then `python tests/console/run.py` |
| Whole system in Kubernetes | `tests/e2e/cluster.py` | Python | See [`deploy/README.md`](../deploy/README.md#kubernetes-on-your-machine) |
| Updates, scaling, and a killed gateway in Kubernetes | `tests/e2e/updates.py` | Python | As above, after `cluster.py` |
| What must not be in an image | `tests/helm/images.py` | Python | `python tests/helm/images.py <image>` |
| Official client libraries | `tests/sdk` | Python, JavaScript | See `.github/workflows/gateway.yml` |
| Tests of the tests | `tests/mutation` | Python | `python tests/mutation/run.py` |
| Alert rules | `deploy/observability/alerts_test.yml` | Prometheus rules | See `deploy/README.md` |
| Running totals of the ledger | `tests/load/totals.py` | Python | `python tests/load/totals.py 1000000`, see the [measurement](../docs/benchmarks/README.md#running-totals-of-the-ledger) |
| Real providers. **Costs money**, so never in CI | `gateway/internal/server/live_test.go` | Go | See the comment at the top of the file |
| Load | `tests/load` | Python, k6 | `python tests/load/run.py`, see the [benchmark report](../docs/benchmarks/README.md) |

- Integration tests use a real PostgreSQL and a real Redis. The gateway tests also use a real HTTP server that plays the provider.
- Tests of the tests break the Go code on purpose, one change at a time, and check that a Go test fails. They are Python because they only start `go test` again and again.
- All of them run in CI for each pull request, except the load tests and the recorded incidents.
