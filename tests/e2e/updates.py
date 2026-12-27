"""Changes a running installation in Kubernetes while requests are running, and checks what is left.

Usage: python tests/e2e/updates.py [name ...]. First install it with deploy/kind/up.py.
Without a name, everything runs. What each test must show is in docs/architecture/kubernetes.md.
"""

import collections, json, os, pathlib, shutil, subprocess, sys, tempfile, threading, time

import policy
from cluster import connect, customer, everywhere, route
from faults import Traffic, request
from policy import ROOT, admin, call, put_limits, uncertain, wait
from up import CLUSTER, CONSOLE, NAMESPACE, install, kubectl, run

PORT, GATEWAYS, CONTROL = 30080, "deployment/tollgate-gateway", "deployment/tollgate-control-plane"
SHORT = 'fake:{"text":"%s","chunk_runes":1,"chunk_delay_ms":50}' % ("x" * 60)  # 3 seconds
LONG = 'fake:{"text":"%s","chunk_runes":1,"chunk_delay_ms":1000}' % ("x" * 60)  # longer than a gateway waits


def pods(name):
    found = json.loads(kubectl("get", "pods", "-l", f"app.kubernetes.io/name={name},app.kubernetes.io/instance=tollgate", "-o", "json"))["items"]
    return [p["metadata"]["name"] for p in found if "deletionTimestamp" not in p["metadata"]]


def settled(deployment=GATEWAYS):
    kubectl("rollout", "status", deployment, "--timeout=5m")


def streams(key, clients=8):
    return Traffic(key, ports=(PORT, PORT), clients=clients, text=SHORT, stream=True)


def nothing_lost(what, traffic):
    seen = traffic.count()
    assert seen["ok"] > 20 and set(seen) == {"ok"}, f"{what}: {seen}"
    print(f"ok   {what}: {seen['ok']} streams, none refused, none cut")


def rolling(key):
    """FS-21: every gateway is replaced while streams are running."""
    longest = []
    with streams(key) as traffic:
        slow = [threading.Thread(target=lambda: longest.append(request(PORT, key, LONG, True))) for _ in range(6)]
        for thread in slow:
            thread.start()
        time.sleep(3)
        before = set(pods("gateway"))
        kubectl("rollout", "restart", GATEWAYS)
        settled()
        for thread in slow:
            thread.join()
    assert not before & set(pods("gateway")), "not every gateway was replaced"
    nothing_lost("all gateways were replaced", traffic)
    assert set(longest) <= {"ok", "stream_interrupted"} and "stream_interrupted" in longest, longest
    print(f"ok   streams of 60 s ended with an answer that a client can read: {dict(collections.Counter(longest))}")


def scale(key):
    with streams(key) as traffic:
        for count in (5, 3):
            time.sleep(3)
            kubectl("scale", GATEWAYS, f"--replicas={count}")
            settled()
            wait(f"{count} gateways", lambda: len(pods("gateway")) == count, 60)
        time.sleep(5)
    nothing_lost("from 3 gateways to 5 and back", traffic)


def revision():
    return json.loads(subprocess.run(["helm", "history", "tollgate", "--namespace", NAMESPACE, "-o", "json"], check=True, capture_output=True, text=True).stdout)[-1]["revision"]


def autoscaler(key):
    """Without the metrics server it knows no load, but it still keeps the lowest and the highest number."""
    seen, stop = [], threading.Event()

    def replicas():
        return json.loads(kubectl("get", GATEWAYS, "-o", "json"))["spec"]["replicas"]

    def watch():
        while not stop.is_set():
            seen.append(replicas())
            time.sleep(0.3)

    def upgrade(**autoscaling):
        install("--reset-then-reuse-values", *(part for name, value in autoscaling.items() for part in ("--set", f"gateway.autoscaling.{name}={value}")))

    watcher = threading.Thread(target=watch)
    watcher.start()
    try:
        upgrade(maxReplicas=6)
        time.sleep(20)
        before = revision()
        assert min(seen) == 3, f"switching it on took gateways away: {seen}"
        kubectl("scale", GATEWAYS, "--replicas=5")  # as if there was much load
        settled()
        seen.clear()
        upgrade(cpu="800m")
        assert set(seen) == {5}, f"an update changed the number that the autoscaler has chosen: {seen}"
        back = ("helm", "rollback", "tollgate", before, "--namespace", NAMESPACE, "--wait", "--timeout", "5m")
        refused = run(*back, check=False, stderr=subprocess.PIPE)
        assert refused.returncode != 0 and ".spec.replicas" in refused.stderr, "the guide says that this needs --force-conflicts"
        run(*back, "--force-conflicts")
        time.sleep(3)
        assert min(seen) >= 3 and seen[-1] == 3, f"the way back took too many gateways away: {seen}"
    finally:
        stop.set()
        watcher.join()
        install("--reset-then-reuse-values", "--set", "gateway.autoscaling.maxReplicas=0", "--set", "gateway.autoscaling.cpu=700m", "--force-conflicts")
    assert replicas() == 3
    print("ok   the autoscaler can be switched on and off, an update keeps its number of gateways, and there is a way back")


def one_limit(key):
    """INV-04: one limit over all gateways, also over one that starts in the middle."""
    _, project, issued = customer("Limited")
    everywhere("the key of this test calls a model", lambda: request(PORT, issued["token"], "hi", False) == "ok")
    time.sleep(3)
    put_limits(f"{project}/keys/{issued['id']}", rpm=600, burst=20)
    began = time.time()
    time.sleep(8)  # every gateway asks for new policy after 6 seconds at the latest
    with Traffic(issued["token"], ports=(PORT, PORT), clients=16, pause=0.1) as traffic:
        time.sleep(10)
        kubectl("scale", GATEWAYS, "--replicas=4")
        settled()
        time.sleep(20)
    seen = traffic.count()
    seconds = max(start + took for start, took, _, _ in traffic.results) - min(start for start, *_ in traffic.results)
    allowed = 20 + 600 * seconds / 60 + 1
    lines = {pod: kubectl("logs", pod, f"--since={int(time.time() - began) + 1}s").count(issued["id"]) for pod in pods("gateway")}
    kubectl("scale", GATEWAYS, "--replicas=3")
    settled()
    assert set(seen) == {"ok", "rate_limited"} and allowed * 0.9 < seen["ok"] <= allowed, (seen, allowed)
    assert len(lines) == 4 and all(count > 50 for count in lines.values()), f"not every gateway took part: {lines}"
    print(f"ok   one limit over 3 gateways, and a fourth that started later: {dict(seen)}, at most {allowed:.0f} may pass. Requests per gateway: {sorted(lines.values())}")


def killed(key):
    """INV-08, with no warning and no drain, as if the machine lost its power."""
    tenant, _, issued = customer("Killed")
    first = []
    everywhere("the key of this test calls a model", lambda: first.append(request(PORT, issued["token"], "hi", False)) or first[-1] == "ok")
    time.sleep(2)
    began = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    time.sleep(1)
    with streams(issued["token"]) as traffic:
        time.sleep(5)
        subprocess.run(["docker", "exec", f"{CLUSTER}-control-plane", "pkill", "-KILL", "-o", "-x", "gateway"], check=True)
        time.sleep(10)
    seen = traffic.count()
    assert seen["cut"] >= 1 and set(seen) <= {"ok", "cut", "refused"}, seen
    assert seen["ok"] > 3 * (seen["cut"] + seen["refused"]), f"more than one gateway was hurt: {seen}"
    calls = first.count("ok") + kubectl("logs", "deployment/fake-provider", f"--since-time={began}").count("provider call")
    settled()
    print(f"ok   one gateway was killed: {dict(seen)}")
    time.sleep(10)  # until the normal ones are in the ledger

    def ledger():
        return admin("GET", tenant + "/usage")[0]["total"]["attempts"]

    before = ledger()
    assert before < calls, "the killed gateway had no open request, so this shows nothing"

    def nothing_was_free():
        """A lost reservation stays open for the longest request, 10 minutes, and one minute more. Then its full estimate counts."""
        wait("every call of the provider is in the ledger, also those of the killed gateway", lambda: ledger() >= calls, 780)
        time.sleep(5)
        assert calls <= ledger() <= calls + seen["refused"], (ledger(), calls, seen)  # one may have stopped just before its call
        lost = uncertain(tenant, "gateway_lost")
        assert len(lost) == ledger() - before and all(entry["cost_micro_usd"] > 0 for entry in lost), lost
        print(f"ok   after the kill: {calls} calls of the provider, {ledger()} in the ledger. {len(lost)} came late, each with its estimate: {sorted(entry['cost_micro_usd'] for entry in lost)} micro-USD")
    LATER.append(nothing_was_free)


def leaving_at_once(key):
    names = pods("gateway")
    answers = []
    for name in names[:2]:
        body = {"apiVersion": "policy/v1", "kind": "Eviction", "metadata": {"name": name, "namespace": NAMESPACE}}
        done = subprocess.run(["kubectl", "create", "--raw", f"/api/v1/namespaces/{NAMESPACE}/pods/{name}/eviction", "-f", "-"], input=json.dumps(body), capture_output=True, text=True)
        answers.append(done.returncode == 0)
        assert done.returncode == 0 or "disruption budget" in done.stderr, done.stderr
    assert answers == [True, False], answers
    settled()
    print("ok   two gateways cannot leave at once")


def next_version():
    """Both services as they are, with one more migration, which only adds a column. The gateway only gets another name."""
    run("docker", "tag", version(GATEWAYS), "tollgate-gateway:next")
    run("kind", "load", "docker-image", "--name", CLUSTER, "tollgate-gateway:next")
    with tempfile.TemporaryDirectory() as folder:
        copy = pathlib.Path(folder, "control-plane")
        shutil.copytree(ROOT / "control-plane", copy, ignore=shutil.ignore_patterns("bin", "obj", "tests"))
        (copy / "src/ControlPlane/Data/Migrations/99990101000000_OnlyForATest.cs").write_text("""
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
namespace Tollgate.ControlPlane.Data.Migrations;
[DbContext(typeof(ControlPlaneDb))]
[Migration("99990101000000_OnlyForATest")]
public sealed class OnlyForATest : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("ALTER TABLE tenants ADD COLUMN only_for_a_test text");
    protected override void Down(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("ALTER TABLE tenants DROP COLUMN only_for_a_test");
}
""", encoding="utf-8")
        run("docker", "build", "--quiet", "--tag", "tollgate-control-plane:next", CONSOLE, copy)
        run("kind", "load", "docker-image", "--name", CLUSTER, "tollgate-control-plane:next")


def column():
    query = "SELECT count(*) FROM information_schema.columns WHERE column_name = 'only_for_a_test'"
    return kubectl("exec", "postgres-0", "--", "psql", "-U", "postgres", "-d", "tollgate", "-tAc", query).strip() == "1"


def version(deployment="deployment/tollgate-control-plane"):
    return json.loads(kubectl("get", deployment, "-o", "json"))["spec"]["template"]["spec"]["containers"][0]["image"]


def update_and_back(key):
    before = revision()
    old, old_gateway = version(), version(GATEWAYS)
    update = ("--reset-then-reuse-values", "--set", "controlPlane.image.tag=next", "--set", "gateway.image.tag=next")
    next_version()
    assert not column(), "delete the cluster first: this test needs the database without the new column"
    with Traffic(key, ports=(PORT, PORT)) as traffic:
        wrong = "Host=postgres;Database=tollgate;Username=tollgate_owner;Password=wrong;SSL Mode=VerifyFull;Root Certificate=/trusted/ca.crt"
        kubectl("create", "secret", "generic", "broken-database", f"--from-literal=owner={wrong}", f"--from-literal=app={wrong}")
        try:
            assert install(*update, "--set", "secrets.database=broken-database", check=False).returncode != 0
            assert "28P01" in kubectl("logs", "job/tollgate-migrate"), "it must fail because of the wrong password, and not for another reason"
        finally:
            kubectl("delete", "secret", "broken-database")
        assert (version(), version(GATEWAYS)) == (old, old_gateway) and call("GET", policy.ADMIN + "/tenants", policy.admin_token())[0] == 200
        print("ok   an update with a failing migration changes nothing")
        install(*update)
        assert column() and version().endswith(":next") and version(GATEWAYS).endswith(":next")
        customer("Made by the new version")
        run("helm", "rollback", "tollgate", before, "--namespace", NAMESPACE, "--wait", "--timeout", "5m")
        assert column() and (version(), version(GATEWAYS)) == (old, old_gateway)
        _, _, issued = customer("Made by the old version again")
        wait("a key of the old version works with the new database", lambda: request(PORT, issued["token"], "hi", False) == "ok")
    seen = traffic.count()
    assert set(seen) == {"ok"}, seen
    print(f"ok   an update and the way back: {seen['ok']} requests, no error")


def network(key):
    """Two helpers with a shell: one has the labels of a gateway, but is never ready, so it gets no requests."""
    kernel = subprocess.run(["docker", "exec", f"{CLUSTER}-control-plane", "sh", "-c", "zcat /proc/config.gz"], capture_output=True, text=True).stdout
    if "# CONFIG_NFT_QUEUE is not set" in kernel:  # for example WSL2. The network of kind needs it to enforce policies
        assert not os.environ.get("CI"), "the policies must be tested in CI"
        print("SKIPPED  the network policies: the kernel of this machine cannot enforce them. CI tests them")
        return
    image = json.loads(kubectl("get", "deployment/redis", "-o", "json"))["spec"]["template"]["spec"]["containers"][0]["image"]
    for name, labels in (("like-a-gateway", {"app.kubernetes.io/name": "gateway", "app.kubernetes.io/instance": "tollgate"}), ("somebody", {})):
        kubectl("apply", "-f", "-", input=json.dumps({"apiVersion": "v1", "kind": "Pod", "metadata": {"name": name, "labels": labels}, "spec": {
            "terminationGracePeriodSeconds": 0, "containers": [{"name": "shell", "image": image, "command": ["sleep", "600"], "readinessProbe": {"exec": {"command": ["false"]}}}]}}))
    try:
        for name in ("like-a-gateway", "somebody"):
            kubectl("wait", f"pod/{name}", "--for=jsonpath={.status.phase}=Running", "--timeout=60s")

        def reaches(pod, host, port):
            return subprocess.run(["kubectl", "--namespace", NAMESPACE, "exec", pod, "--", "nc", "-z", "-w", "3", host, str(port)], capture_output=True).returncode == 0

        began = time.time()
        wait("the rules hold for a new pod", lambda: not any(reaches("like-a-gateway", "postgres", 5432) for _ in range(5)), 60)
        print(f"     they need a moment for a new pod: {time.time() - began:.0f} s, with 5 checks")
        seen = {(pod, host): reaches(pod, host, port) for pod, host, port in (
            ("somebody", "postgres", 5432), ("like-a-gateway", "postgres", 5432), ("like-a-gateway", "redis", 6379),
            ("like-a-gateway", "tollgate-control-plane", 8443), ("like-a-gateway", "fake-provider", 9090), ("like-a-gateway", "dex", 5556))}
        address = json.loads(kubectl("get", "pod", pods("gateway")[0] if pods("gateway")[0] != "like-a-gateway" else pods("gateway")[1], "-o", "json"))["status"]["podIP"]
        seen["somebody", "gateway 8080"], seen["somebody", "gateway 8081"] = reaches("somebody", address, 8080), reaches("somebody", address, 8081)
    finally:
        kubectl("delete", "pod", "like-a-gateway", "somebody", "--now")
    assert [where for where, open_ in seen.items() if not open_] == [("like-a-gateway", "postgres"), ("like-a-gateway", "dex"), ("somebody", "gateway 8081")], seen
    print("ok   a gateway reaches the control plane, Redis, and providers, but not PostgreSQL. Nobody reaches its internal port")
    # A wrong port is in force, and a control plane that starts now does not become ready. The next update must still get through.
    install("--reset-then-reuse-values", "--no-hooks", "--set", "controlPlane.egressPorts={6379,5556}")
    kubectl("rollout", "restart", CONTROL)
    stuck = subprocess.run(["kubectl", "--namespace", NAMESPACE, "rollout", "status", CONTROL, "--timeout=40s"], capture_output=True)
    assert stuck.returncode != 0, "without a way to PostgreSQL, a control plane must not be ready"
    install("--reset-then-reuse-values", "--set", "controlPlane.egressPorts={5432,6379,5556}")
    settled(CONTROL)
    assert call("GET", policy.ADMIN + "/tenants", policy.admin_token())[0] == 200
    print("ok   after a wrong port for PostgreSQL, the next update corrects it")


LATER = []  # checks that need many minutes, so the other tests run in between
TESTS = (network, rolling, autoscaler, scale, one_limit, killed, leaving_at_once, update_and_back)

if __name__ == "__main__":
    unknown = set(sys.argv[1:]) - {t.__name__ for t in TESTS}
    assert not unknown, f"no such test: {unknown}"
    connect()
    route()
    _, _, issued = customer("Updates", budget=1_000_000_000)
    everywhere("a new key calls a model", lambda: request(PORT, issued["token"], "hi", False) == "ok")
    for test in [t for t in TESTS if t.__name__ in sys.argv] or TESTS:
        test(issued["token"])
    for check in LATER:
        check()
    print("update tests passed")
