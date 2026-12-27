"""Measures the quality targets with k6, and writes every run to docs/benchmarks/data.

Usage: python tests/load/run.py [--quick] [name ...]. Without names, all tests run, in about 3 hours.
Needs Docker with 8 CPUs, and Python. Stop other containers first: they take time from what is measured.
--quick makes everything short, to try the scripts. Its numbers go to a temporary folder and mean nothing.
"""

import concurrent.futures, contextlib, json, math, pathlib, platform, random, statistics, subprocess, sys, tempfile, threading, time, urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "e2e"))
from faults import redis  # noqa: E402
from policy import ADMIN, OPS, ROOT, admin, admin_token, call, chat, edit, publish, put_limits, system, wait  # noqa: E402
from telemetry import ask  # noqa: E402

QUICK = "--quick" in sys.argv
RUNS = 1 if QUICK else 3
OUT = pathlib.Path(tempfile.mkdtemp(prefix="tollgate-load-")) if QUICK else ROOT / "docs/benchmarks/data"
GATEWAY, PROVIDER = "http://gateway:8080", "http://provider:9090"
MANY = [GATEWAY, "http://gateway-2:8080", "http://gateway-3:8080"]
PRICE = {"price": {"input_micro_usd_per_mtok": 1, "output_micro_usd_per_mtok": 1}}


def docker(*arguments):
    return subprocess.run(["docker", *arguments], check=True, capture_output=True, text=True, encoding="utf-8").stdout


def number(text):
    for unit, size in (("GiB", 2**30), ("MiB", 2**20), ("KiB", 2**10), ("B", 1)):
        if text.endswith(unit):
            return float(text[:-len(unit)]) * size
    raise ValueError(text)


@contextlib.contextmanager
def watched(into, sending=False):
    """Writes the CPU (100 is one CPU) and the memory of each container during the block.
    If k6 is used, only while it sends, so that its start and end do not make the mean smaller."""
    seen, stop = {}, threading.Event()

    def look():
        while not stop.is_set():
            rows = [json.loads(line) for line in docker("stats", "--no-stream", "--format", "{{json .}}").splitlines()]
            k6 = [row for row in rows if row["Name"] == "tollgate-k6"]
            if sending and (not k6 or k6[0]["CPUPerc"] == "--" or float(k6[0]["CPUPerc"].rstrip("%")) < 2):
                continue
            for row in rows:
                if row["CPUPerc"] == "--":  # it starts or stops just now
                    continue
                used = seen.setdefault(row["Name"].removeprefix("tollgate-full-").removesuffix("-1"), {"cpu": [], "memory": []})
                used["cpu"].append(float(row["CPUPerc"].rstrip("%")))
                used["memory"].append(number(row["MemUsage"].split(" / ")[0]))

    thread = threading.Thread(target=look)
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join()
        into["containers"] = {name: {"cpu_mean": round(statistics.mean(u["cpu"]), 1), "cpu_most": max(u["cpu"]), "memory_most_mib": round(max(u["memory"]) / 2**20, 1)} for name, u in sorted(seen.items())}


def k6(targets, model, key, seconds, watch=True, **settings):
    settings = {"TARGETS": ",".join(targets), "MODEL": model, "KEY": key, "SECONDS": max(5, seconds // 6) if QUICK and seconds > 5 else seconds, **settings}
    command = ["run", "--rm", "--name", "tollgate-k6", "--network", "tollgate-full_default", "--cpuset-cpus", "5,6", "--ulimit", "nofile=20000",
               "-v", f"{ROOT / 'tests/load'}:/load:ro", *[a for k, v in settings.items() for a in ("-e", f"{k}={v}")],
               "grafana/k6:2.4.0", "run", "--quiet", "--no-usage-report", "--log-output=none", "/load/chat.js"]
    result = {"settings": {k: v for k, v in settings.items() if k != "KEY"}}
    with watched(result, sending=True) if watch else contextlib.nullcontext():
        result.update(json.loads(docker(*command).splitlines()[-1]))
    return result


def ops(path):
    with urllib.request.urlopen("http://127.0.0.1:16060" + path, timeout=60) as answer:
        return answer.read()


def memory():
    """Bytes of live objects and of stacks in the gateway. Pools let go of their objects only at the second garbage collection."""
    ops("/debug/pprof/heap?gc=1")
    lines = dict(line[2:].split(" = ", 1) for line in ops("/debug/pprof/heap?gc=1&debug=1").decode().splitlines() if line.startswith("# ") and " = " in line)
    return {"heap": int(lines["HeapAlloc"]), "stacks": int(lines["Stack"].split(" / ")[0])}


def heap():
    return memory()["heap"]


def own_overhead(seconds):
    """What the gateway itself measured in the last seconds, in milliseconds. It is only as exact as the buckets."""
    time.sleep(8)  # until the last values have arrived
    return {f"p{q}": round(1000 * value, 2) for q in (50, 95, 99) for _, value in
            ask(f"histogram_quantile(0.{q}, sum by (le) (increase(tollgate_overhead_seconds_bucket[{int(seconds) + 15}s])))")}


class Bench:
    def __init__(self, compose):
        self.compose = compose
        wait("the control plane answers", lambda: call("GET", ADMIN + "/tenants", admin_token())[0] == 200, 60)
        wait("the gateway is ready", lambda: call("GET", OPS + "/readyz")[0] == 200)
        fake = ("chat", "fake", PROVIDER)
        self.aliases = ["chat"]
        publish(fake)
        self.fake = fake
        self.tenant = "/tenants/" + admin("POST", "/tenants", {"name": "Load", "allowed_regions": ["eu"], "allowed_retention": ["zero"]})[0]["id"]
        edit(self.tenant, {"allowed_aliases": self.aliases})
        put_limits(self.tenant, monthly_budget_micro_usd=9_000_000_000_000)
        self.project = self.tenant + "/projects/" + admin("POST", self.tenant + "/projects", {"name": "App"})[0]["id"]
        self.key_id, self.key = self.issue()

    def issue(self):
        issued, _ = admin("POST", self.project + "/keys", {"name": f"load-{time.time():.0f}", "aliases": self.aliases})
        wait("the key works", lambda: chat(issued["token"])[0] == 200)
        return issued["id"], issued["token"]

    def route(self, name, *deployments):
        """Publishes an alias with several deployments, and gives a key for it."""
        version = publish(self.fake, routed=(name, "priority", [PRICE | d for d in deployments]))
        self.aliases = ["chat", name]
        edit(self.tenant, {"allowed_aliases": self.aliases})
        wait("the gateway has the new routing", lambda: (call("GET", OPS + "/policy")[2] or {}).get("version", 0) >= version)
        issued, _ = admin("POST", self.project + "/keys", {"name": f"{name}-{time.time():.0f}", "aliases": self.aliases})
        wait("the key works", lambda: chat(issued["token"], "chat")[0] == 200)
        return issued["token"]

    def restart(self, *services, **environment):
        """Starts services again with other settings, for example other CPUs."""
        self.compose("--profile", "many", "up", "--detach", "--no-deps", "--force-recreate", *services, **environment)
        wait("the gateway is ready", lambda: call("GET", OPS + "/readyz")[0] == 200, 60)
        wait("the key works", lambda: chat(self.key)[0] == 200)

    def warm(self, targets=(GATEWAY,), model="chat", key=None):
        k6(targets, model, key or self.key, 20, watch=False, MODE="rate", RATE=300)

    # Each test gives a list of runs.

    def overhead(self):
        runs = []
        for sending in (True, False):
            self.restart("gateway", **({} if sending else {"LOAD_METRICS": "", "LOAD_TRACES": ""}))
            self.warm()
            self.warm([PROVIDER])
            for run in range(RUNS):
                direct = k6([PROVIDER], "fake-1", "none", 60, MODE="rate", RATE=500)
                through = k6([GATEWAY], "chat", self.key, 60, MODE="rate", RATE=500)
                runs.append({"run": run + 1, "telemetry": sending, "direct": direct, "gateway": through, "own_metric_ms": own_overhead(60) if sending else None})
                show(runs[-1]["run"], sending, direct["ok_ms"], through["ok_ms"], runs[-1]["own_metric_ms"], through["results"])
        self.restart("gateway", LOAD_METRICS="http://prometheus:9090/api/v1/otlp/v1/metrics", LOAD_TRACES="http://jaeger:4318/v1/traces")
        return runs

    def steps(self, targets, model, key, rates, **settings):
        """Goes up until the target cannot follow. That step is in the result too."""
        steps = []
        for rate in rates:
            step = k6(targets, model, key, 20, MODE="rate", RATE=rate, VUS=1000, **settings)
            steps.append({"rate": rate, **step})
            good = step["results"].get("ok", 0)
            show(rate, "ok", good, "dropped", step["dropped"], "p99", step["ok_ms"] and step["ok_ms"]["p(99)"], {n: c["cpu_mean"] for n, c in step["containers"].items() if c["cpu_mean"] > 20})
            asked = rate * int(step["settings"]["SECONDS"])
            if good < 0.99 * asked or step["ok_ms"]["p(99)"] > 1000:
                break
            time.sleep(3)
        return steps

    RATES = (500, 1000) if QUICK else (500, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 8000, 10000)

    def limit(self):
        """The provider alone comes first. It shows how much k6 and the provider can do."""
        self.warm()
        alone = {"target": "provider", "run": 1, "steps": self.steps([PROVIDER], "fake-1", "none", self.RATES[1:])}
        return [alone] + [{"target": "gateway", "run": run + 1, "steps": self.steps([GATEWAY], "chat", self.key, self.RATES)} for run in range(RUNS)]

    def profile(self):
        """Where does the CPU time go?  go tool pprof -top cpu-profile.pb.gz"""
        self.warm()
        with concurrent.futures.ThreadPoolExecutor() as pool:
            load = pool.submit(k6, [GATEWAY], "chat", self.key, 40, MODE="rate", RATE=1000)
            time.sleep(1 if QUICK else 7)
            (OUT / "cpu-profile.pb.gz").write_bytes(ops(f"/debug/pprof/profile?seconds={2 if QUICK else 30}"))
            result = load.result()
        show(result["results"], result["ok_ms"], result["containers"]["gateway"])
        return [{"run": 1, **result}]

    def streams(self):
        script = 'fake:{"text":"%s","chunk_runes":4,"chunk_delay_ms":100}' % ("word" * 100)  # 10 seconds
        self.warm()
        runs = []
        for run in range(RUNS):
            before = heap()
            result = k6([GATEWAY], "chat", self.key, 60, MODE="clients", CLIENTS=1000, STREAM=1, SCRIPT=script)
            runs.append({"run": run + 1, "heap_before": before, **result})
            show(run + 1, result["results"], result["first_byte_ms"], result["containers"]["gateway"])
        return runs

    def slow_clients(self):
        """Clients that read a long answer slowly. What does each of them cost, and which are cut?"""
        runs = []
        seconds = 10 if QUICK else 60
        for run in range(RUNS):
            for count, speed in ((100, 200),) if QUICK else ((100, 200), (100, 2_000), (100, 20_000), (300, 20_000), (600, 20_000)):
                memory()
                before, samples, active, result = memory(), [], [], {"run": run + 1, "clients": count, "bytes_per_second": speed}
                with watched(result), concurrent.futures.ThreadPoolExecutor() as pool:
                    clients = pool.submit(docker, "run", "--rm", "--name", "tollgate-slow", "--network", "tollgate-full_default", "--cpuset-cpus", "5,6",
                                          "-v", f"{ROOT / 'tests/load'}:/load:ro", "-e", f"KEY={self.key}", "-e", f"CLIENTS={count}", "-e", f"SECONDS={seconds}",
                                          "-e", f"SPEED={speed}", "python:3.12-slim", "python", "/load/slow.py")
                    while not clients.done():
                        samples.append(memory())
                        active.append(round(sum(value for _, value in ask('tollgate_requests_active{stream="true"}'))))
                        time.sleep(5)
                    result |= json.loads(clients.result().splitlines()[-1])
                most = {part: round((max(s[part] for s in samples) - before[part]) / count / 1024, 1) for part in before}
                result |= {"before": before, "during": samples, "open_streams": active, "kib_per_client": most}
                time.sleep(15)  # until these streams are gone, and are not counted for the next ones
                runs.append(result)
                show({k: v for k, v in result.items() if k not in ("containers", "during")}, result["containers"]["gateway"])
        return runs

    def provider_faults(self):
        """The first deployment fails, with and without a second one."""
        broken = {"429": 'fake:{"status":429}', "silent": 'fake:{"first_delay_ms":600000}'}
        runs = []
        for run in range(RUNS):
            for fault, script in broken.items():
                for fallback in (False, True):
                    name = f"{'silent' if fault == 'silent' else 'full'}{'_fallback' if fallback else ''}_{run + 1}"
                    key = self.route(name, {"upstream_model": script}, *([{}] if fallback else []))
                    result = k6([GATEWAY], name, key, 60 if fault == "429" else 150, MODE="rate", RATE=50, VUS=4000, STREAM=1, TIMEOUT="90s")
                    calls = self.provider_calls(name)
                    runs.append({"run": run + 1, "fault": fault, "fallback": fallback, "provider_calls": calls, **result})
                    show(run + 1, fault, fallback, result["results"], calls)
        return runs

    def provider_calls(self, name):
        """Finished calls of an alias, for example {"0 first": 10} for its first deployment. Each case has its own
        name: Prometheus shows the counters of a stopped gateway for 5 more minutes, so a difference would be wrong."""
        time.sleep(8)  # until the last values have arrived
        return {f"{labels['deployment'].removeprefix(f'd_{name}_')} {labels['kind']}": round(value) for labels, value in
                ask(f'sum by (deployment, kind) (tollgate_provider_calls_total{{deployment=~"d_{name}_.*"}})')}

    def outage(self):
        """100 requests are running when the first deployment begins to fail. Each may be repeated safely."""
        runs = []
        for run in range(RUNS):
            name = f"outage_{run + 1}"
            key = self.route(name, {"upstream_model": 'fake:{"status":503,"first_delay_ms":2000}'}, {})
            result = k6([GATEWAY], name, key, 1, MODE="rate", RATE=100, VUS=200)
            calls = self.provider_calls(name)
            runs.append({"run": run + 1, "provider_calls": calls, **result})
            show(run + 1, result["results"], calls)
        return runs

    def slow_redis(self):
        runs = []
        for run, pause in [(run + 1, pause) for run in range(RUNS) for pause in (0, 100, 400, 1500)]:
            stop = threading.Event()

            def stand_still():
                while pause and not stop.wait(3):
                    redis(self.compose, "CLIENT", "PAUSE", str(pause), "ALL")

            thread = threading.Thread(target=stand_still)
            thread.start()
            result = k6([GATEWAY], "chat", self.key, 40, MODE="rate", RATE=200, VUS=1000)
            stop.set()
            thread.join()
            runs.append({"run": run, "pause_ms": pause, **result})
            show(pause, result["results"], result["ok_ms"])
        return runs

    def several_gateways(self):
        runs = []
        self.restart("gateway", "gateway-2", "gateway-3", "provider", GATEWAY_CPUS="0", PROVIDER_CPUS="3")
        for target in MANY[1:]:
            wait("the other gateways answer", lambda: self.reached(target))
        for run, count in [(run + 1, count) for run in range(RUNS) for count in (1, 2, 3)]:
            self.warm(MANY[:count])
            runs.append({"run": run, "gateways": count, "steps": self.steps(MANY[:count], "chat", self.key, self.RATES)})
        key_id, key = self.issue()
        put_limits(f"{self.project}/keys/{key_id}", rpm=600, burst=20)
        wait("the limit applies", lambda: any(chat(key)[0] == 429 for _ in range(60)))
        time.sleep(3)  # until the 20 of the burst are there again
        for run in range(RUNS):
            result = k6(MANY, "chat", key, 60, MODE="rate", RATE=100)
            allowed = 20 + 600 * int(result["settings"]["SECONDS"]) / 60
            runs.append({"run": run + 1, "gateways": 3, "limit": "600 requests a minute, 20 at once", "at_most": allowed, **result})
            show("one limit over three gateways", result["results"], "allowed", allowed)
            time.sleep(5)
        self.compose("--profile", "many", "stop", "gateway-2", "gateway-3")
        self.restart("gateway", "provider", GATEWAY_CPUS="0,1", PROVIDER_CPUS="2,3")
        return runs

    def reached(self, target):
        return k6([target], "chat", self.key, 1, watch=False, MODE="rate", RATE=5)["results"].get("ok", 0) > 0

    def revocation(self):
        """How long does a key work after an administrator has revoked it? Other requests go on meanwhile."""
        keys = [admin("POST", self.project + "/keys", {"name": f"revoked-{i}", "aliases": self.aliases})[0] for i in range(10 if QUICK else 200)]
        wait("the last key works", lambda: chat(keys[-1]["token"])[0] == 200)
        took, answered = [], []
        with concurrent.futures.ThreadPoolExecutor() as pool:
            load = pool.submit(k6, [GATEWAY], "chat", self.key, 180, watch=False, MODE="rate", RATE=100)
            for key in keys:
                time.sleep(random.random() / 2)  # so that the worker, which looks every half second, is met at any moment
                assert chat(key["token"])[0] == 200, "the key must work before it is revoked"
                began = time.perf_counter()
                admin("POST", f"{self.project}/keys/{key['id']}/revoke", want=(200, 204))
                answered.append(1000 * (time.perf_counter() - began))
                while (status := chat(key["token"])[0]) == 200:
                    time.sleep(0.01)
                assert status == 401, status
                took.append(1000 * (time.perf_counter() - began))
            assert QUICK or not load.done(), "the other requests ended before the last key"
            others = load.result()["results"]
        at = lambda values, share: round(sorted(values)[math.ceil(share * len(values)) - 1], 1)  # noqa: E731
        run = {"keys": len(keys), "other_requests": others, **{name: {f"p{q}": at(values, q / 100) for q in (50, 95, 99, 100)} for name, values in (("api_answered_ms", answered), ("refused_after_ms", took))}, "all_refused_after_ms": [round(t, 1) for t in took]}
        show({k: v for k, v in run.items() if not k.startswith("all")})
        return [run]

    def sizes(self):
        runs = []
        self.warm()
        for size, rate in ((1_000, 200), (100_000, 100), (1_000_000, 20)):
            for run in range(RUNS):
                direct = k6([PROVIDER], "fake-1", "none", 30, MODE="rate", RATE=rate, BYTES=size)
                through = k6([GATEWAY], "chat", self.key, 30, MODE="rate", RATE=rate, BYTES=size)
                runs.append({"bytes": size, "run": run + 1, "direct": direct, "gateway": through})
                show(size, run + 1, direct["ok_ms"], through["ok_ms"], through["results"])
        return runs

    def proxies(self):
        """Two proxies that do the same little work, one in Go and one in ASP.NET Core."""
        both = {"go": "http://proxy-go:8080", "aspnetcore": "http://proxy-dotnet:8080"}
        runs = []
        for name, target in both.items():
            self.warm([target], key="small-proxy")
            self.warm([target], key="small-proxy")  # .NET compiles its busiest code again after a while
        script = 'fake:{"text":"%s","chunk_runes":4,"chunk_delay_ms":50}' % ("word" * 50)
        for run in range(RUNS):
            for name, target in (both.items() if run % 2 == 0 else reversed(both.items())):
                steady = k6([target], "any", "small-proxy", 60, MODE="rate", RATE=500)
                streams = k6([target], "any", "small-proxy", 30, MODE="clients", CLIENTS=500, STREAM=1, SCRIPT=script)
                steps = self.steps([target], "any", "small-proxy", self.RATES[1:])
                runs.append({"run": run + 1, "proxy": name, "steady": steady, "streams": streams, "steps": steps})
                show(name, run + 1, steady["ok_ms"], steady["containers"].get("proxy-go" if name == "go" else "proxy-dotnet"), streams["results"])
        return runs


def show(*values):
    print("    ", *values, flush=True)


TESTS = ("overhead", "limit", "profile", "streams", "slow_clients", "provider_faults", "outage", "slow_redis", "several_gateways", "revocation", "sizes", "proxies")

if __name__ == "__main__":
    names = [name for name in TESTS if name in sys.argv] or TESTS
    git = lambda *a: subprocess.run(["git", *a], cwd=ROOT, check=True, capture_output=True, text=True).stdout.strip()  # noqa: E731
    others = [name for name in docker("ps", "--format", "{{.Names}}").split() if not name.startswith("tollgate-")]
    about = {"commit": git("rev-parse", "HEAD"), "changed_files": len(git("status", "--porcelain", "--", "gateway", "control-plane", "deploy", "tests").splitlines()), "machine": platform.processor(), "docker": docker("info", "--format", "{{.NCPU}} CPUs, {{.MemTotal}} bytes, {{.ServerVersion}}, {{.KernelVersion}}").strip(), "other_containers": others}
    print(json.dumps(about), flush=True)
    OUT.mkdir(parents=True, exist_ok=True)
    with system("telemetry.yaml", "load.yaml") as (compose, _):
        bench = Bench(compose)
        for name in names:
            started = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            print(f"---- {name}", flush=True)
            runs = getattr(bench, name)()
            (OUT / f"{name.replace('_', '-')}.json").write_text(json.dumps({"test": name, "started": started, **about, "runs": runs}, indent=1) + "\n", encoding="utf-8")
    print(f"load tests done: {OUT}")
