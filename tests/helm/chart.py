"""Checks what the Helm chart produces, without a cluster.

Usage: python tests/helm/chart.py. Needs helm and kubectl, which only turns YAML into JSON here.
"""

import json, pathlib, subprocess, sys, tempfile

CHART = pathlib.Path(__file__).resolve().parents[2] / "deploy/helm/tollgate"
GOOD = {
    "gateway": {"providerHosts": ["api.openai.com"], "redis": {"url": "rediss://redis.example.com:6379"}},
    "controlPlane": {
        "signIn": {"authority": "https://id.example.com"},
        "platformAdministrators": [{"issuer": "https://id.example.com", "subject": "admin"}],
    },
    "secrets": {"database": "s-database", "redis": "s-redis", "gatewayToken": "s-token", "tls": "s-tls"},
}


def changed(*path, to):
    """A copy of GOOD with one other value. None takes the setting out."""
    values = json.loads(json.dumps(GOOD))
    place = values
    for name in path[:-1]:
        place = place.setdefault(name, {})
    if to is None:
        del place[path[-1]]
    else:
        place[path[-1]] = to
    return values


def render(values, release="tollgate"):
    with tempfile.TemporaryDirectory() as folder:
        file = pathlib.Path(folder, "values.json")
        file.write_text(json.dumps(values))
        return subprocess.run(["helm", "template", release, str(CHART), "--namespace", "tollgate", "--values", str(file)],
                              capture_output=True, text=True, encoding="utf-8")


def objects(values):
    done = render(values)
    assert done.returncode == 0, done.stderr
    found = []
    for text in done.stdout.split("\n---\n"):
        if not any(line and not line.startswith(("#", "---")) for line in text.splitlines()):
            continue
        read = subprocess.run(["kubectl", "annotate", "--local", "--overwrite", "-f", "-", "-o", "json", "read=yes"], input=text, capture_output=True, text=True, encoding="utf-8")
        assert read.returncode == 0, read.stderr + text
        found.append(json.loads(read.stdout))
    return found


def pods(found):
    return {o["metadata"]["name"]: o["spec"]["template"]["spec"] for o in found if "template" in o.get("spec", {})}


def refuses_what_is_missing_or_unknown():
    for values, name in (
        ({}, "secrets"),
        (changed("secrets", "database", to=None), "database"),
        (changed("secrets", "tls", to=None), "tls"),
        (changed("controlPlane", "signIn", to={}), "authority"),
        (changed("controlPlane", "signIn", "authority", to="http://id.example.com"), "authority"),
        (changed("gateway", "redis", "url", to="redis://redis.example.com:6379"), "url"),
        (changed("gateway", "redis", "password", to="secret"), "password"),
        (changed("databasePassword", to="secret"), "databasePassword"),
        (changed("gateway", "replicaCount", to=2), "replicaCount"),
        (changed("gateway", "providerHosts", to=[]), "providerHosts"),
        (changed("gateway", "providerHosts", to=["https:"]), "providerHosts"),
        (changed("gateway", "providerHosts", to=["models.example.com:99999"]), "99999"),
        (changed("gateway", "redis", "url", to="rediss://redis.example.com:6379?password=x"), "url"),
        (changed("gateway", "image", to={"repository": "example.com/gateway:latest"}), "repository"),
        (changed("gateway", "resources", to={"limits": {"memory": None}}), "memory"),
        (changed("secrets", "providers", to="Bad_Name"), "providers"),
        (changed("controlPlane", "egressPorts", to=[]), "egressPorts"),
        (changed("trustedAuthority", to="Bad_Name"), "trustedAuthority"),
        (changed("telemetry", to={"metricsEndpoint": "https://user:secret@metrics.example.com"}), "metricsEndpoint"),
    ):
        done = render(values)
        assert done.returncode != 0, f"accepted, although {name} is wrong"
        assert name in done.stderr, f"the error does not name {name}: {done.stderr}"
    for release in ("a" * 46, "my.gateway"):  # Kubernetes would refuse the Service, but only after the migration
        done = render(GOOD, release)
        assert done.returncode != 0 and "release name" in done.stderr, done.stderr
    assert render(GOOD, "a" * 45).returncode == 0


ALL = changed("trustedAuthority", to="s-authority")
ALL["secrets"]["providers"] = "s-providers"


def locks_every_container():
    for name, pod in pods(objects(ALL)).items():
        assert pod["automountServiceAccountToken"] is False, name
        assert pod["securityContext"]["runAsNonRoot"] is True and pod["securityContext"]["runAsUser"] > 1000, name
        assert pod["securityContext"]["seccompProfile"] == {"type": "RuntimeDefault"}, name
        for container in pod["containers"] + pod.get("initContainers", []):
            assert container["securityContext"] == {"allowPrivilegeEscalation": False, "capabilities": {"drop": ["ALL"]}, "readOnlyRootFilesystem": True}, name
            assert container["resources"]["limits"]["memory"] and container["resources"]["requests"].keys() == {"cpu", "memory"}, name
            assert not container["image"].endswith(":latest") and ":" in container["image"], container["image"]


def keeps_secrets_apart():
    found = objects(ALL)
    assert not [o for o in found if o["kind"] == "Secret"], "the chart must not create a Secret"
    for name, pod in pods(found).items():
        text = json.dumps(pod)
        assert ('"key": "owner"' in text) == ("migrate" in name), f"{name}: only the migration may use the owner of the tables"
        assert ("s-token" in text) == ("migrate" not in name), name
        assert ("s-providers" in text) == ("gateway" in name), name
        assert "s-authority" in text and '"SSL_CERT_FILE"' in text, name
    # While a token is replaced, the control plane accepts two, but a gateway shows exactly one.
    keys = {name: item["key"] for name, pod in pods(found).items() for v in pod["volumes"] if v.get("secret", {}).get("secretName") == "s-token" for item in v["secret"]["items"]}
    assert keys == {"tollgate-gateway": "token", "tollgate-control-plane": "accepted"}, keys
    assert "INSECURE" not in json.dumps(found), "nothing may switch TLS off"


def runs_the_migration_first():
    job = next(o for o in objects(GOOD) if o["kind"] == "Job")
    assert job["metadata"]["annotations"]["helm.sh/hook"] == "pre-install,pre-upgrade"
    assert job["spec"]["template"]["spec"]["containers"][0]["args"] == ["migrate"]
    assert job["spec"]["backoffLimit"] <= 3 and job["spec"]["activeDeadlineSeconds"] <= 2100


def named(found, kind, part):
    return next(o for o in found if o["kind"] == kind and o["metadata"]["name"] == "tollgate-" + part)["spec"]


def replaces_pods_one_by_one():
    found = objects(GOOD)
    for part in ("gateway", "control-plane"):
        spec = named(found, "Deployment", part)
        assert spec["strategy"] == {"type": "RollingUpdate", "rollingUpdate": {"maxSurge": 1, "maxUnavailable": 0}}, part
        pause = spec["template"]["spec"]["containers"][0]["lifecycle"]["preStop"]["sleep"]["seconds"]
        assert pause == 5, "new requests still arrive for a moment after a pod was told to stop"
        spread = spec["template"]["spec"]["topologySpreadConstraints"][0]
        assert spread["topologyKey"] == "kubernetes.io/hostname" and spread["labelSelector"]["matchLabels"] == spec["selector"]["matchLabels"], part
        budget = named(found, "PodDisruptionBudget", part)
        assert budget["maxUnavailable"] == 1 and budget["selector"] == spec["selector"], part
    gateway = named(found, "Deployment", "gateway")["template"]["spec"]
    assert gateway["terminationGracePeriodSeconds"] >= 5 + 25 + 10, "a gateway waits 5 s, drains for 25 s, and says goodbye for up to 10 s"
    control = named(found, "Deployment", "control-plane")["template"]["spec"]
    assert control["terminationGracePeriodSeconds"] > 5 + 30, "ASP.NET Core takes up to 30 s to stop, after the pause"


def starts_more_gateways_only_if_asked():
    found = objects(GOOD)
    assert named(found, "Deployment", "gateway")["replicas"] == 3 and not [o for o in found if o["kind"] == "HorizontalPodAutoscaler"]
    found = objects(changed("gateway", "autoscaling", to={"maxReplicas": 8, "cpu": "600m"}))
    assert "replicas" not in named(found, "Deployment", "gateway"), "an update must not undo what the autoscaler did"
    scaler = named(found, "HorizontalPodAutoscaler", "gateway")
    assert (scaler["minReplicas"], scaler["maxReplicas"]) == (3, 8) and scaler["scaleTargetRef"]["name"] == "tollgate-gateway"
    assert scaler["metrics"] == [{"type": "Resource", "resource": {"name": "cpu", "target": {"type": "AverageValue", "averageValue": "600m"}}}]
    done = render(changed("gateway", "autoscaling", to={"maxReplicas": 2}))
    assert done.returncode != 0 and "maxReplicas" in done.stderr, "fewer than gateway.replicas makes no sense"


def ports(rules):
    return {p["port"] for rule in rules for p in rule["ports"]}


def limits_who_talks_to_whom():
    values = changed("gateway", "providerHosts", to=["api.openai.com", "models.example.com:8443"])
    values["gateway"]["egressPorts"] = [8000]
    values["telemetry"] = {"metricsEndpoint": "http://prometheus:9090/api/v1/otlp/v1/metrics", "tracesEndpoint": "https://traces.example.com/v1/traces"}
    found = objects(values)
    gateway, control = named(found, "NetworkPolicy", "gateway"), named(found, "NetworkPolicy", "control-plane")
    assert gateway["podSelector"] == named(found, "Deployment", "gateway")["selector"]
    assert control["podSelector"] == named(found, "Deployment", "control-plane")["selector"]
    # The migration runs before Helm changes anything else, so its rules must come even earlier.
    # Otherwise a wrong port in the old rules would stop every update, also the one that corrects it.
    rules, job = next(o for o in found if o["kind"] == "NetworkPolicy" and o["metadata"]["name"] == "tollgate-migrate"), next(o for o in found if o["kind"] == "Job")
    assert rules["spec"]["podSelector"]["matchLabels"].items() <= job["spec"]["template"]["metadata"]["labels"].items()
    hook = rules["metadata"]["annotations"]
    assert hook["helm.sh/hook"] == job["metadata"]["annotations"]["helm.sh/hook"] and int(hook["helm.sh/hook-weight"]) < 0, hook
    assert hook["helm.sh/hook-delete-policy"] == "before-hook-creation"
    migrate = rules["spec"]
    assert not migrate.get("ingress") and ports(migrate["egress"]) == {53, 5353, 5432, 6379, 443}
    for policy in (gateway, control, migrate):
        assert sorted(policy["policyTypes"]) == ["Egress", "Ingress"]
        for rule in policy["egress"]:
            assert rule.get("to") or ports([rule]) == {53, 5353}, "only names may be asked anywhere"
            for block in [t["ipBlock"] for t in rule.get("to", []) if "ipBlock" in t]:
                assert "169.254.0.0/16" in block["except"] or "fd00:ec2::254/128" in block["except"], "the address of cloud metadata must be closed"
    assert ports(gateway["ingress"]) == {8080}, "the internal port must not be reachable"
    assert ports(gateway["egress"]) == {53, 5353, 8443, 6379, 443, 9090, 8000}
    assert ports(control["ingress"]) == {8443} and ports(control["egress"]) == {53, 5353, 5432, 6379, 443, 9090}
    only_control = objects(GOOD)
    to_control = [r for r in named(only_control, "NetworkPolicy", "gateway")["egress"] if ports([r]) == {8443}]
    assert to_control == [{"ports": [{"port": 8443, "protocol": "TCP"}], "to": [{"podSelector": named(only_control, "Deployment", "control-plane")["selector"]}]}]


def has_a_console_only_if_asked():
    assert "Console__" not in json.dumps(objects(GOOD))
    values = changed("controlPlane", "console", to={"clientId": "tollgate", "publicAddress": "https://console.example.com"})
    for refused, name in ((values, "consoleClient"), (changed("secrets", "consoleClient", to="s-console"), "publicAddress")):
        done = render(refused)
        assert done.returncode != 0 and name in done.stderr, f"half a console was accepted: {done.stderr}"
    values["secrets"]["consoleClient"] = "s-console"
    for address in ("http://console.example.com", "https://console.example.com/", "https://console.example.com/app"):
        wrong = json.loads(json.dumps(values))
        wrong["controlPlane"]["console"]["publicAddress"] = address
        assert render(wrong).returncode != 0, address
    for name, pod in pods(objects(values)).items():
        assert ("s-console" in json.dumps(pod)) == ("control-plane" in name), name
        settings = {e["name"]: e.get("value") for e in pod["containers"][0]["env"] if e["name"].startswith("Console__")}
        assert settings == ({"Console__Authority": "https://id.example.com", "Console__ClientId": "tollgate", "Console__PublicAddress": "https://console.example.com",
                             "Console__ClientSecretFile": "/secrets/console/secret"} if "control-plane" in name else {}), settings


def uses_a_digest_when_there_is_one():
    digest = "sha256:" + "a" * 64
    images = {c["image"] for p in pods(objects(changed("gateway", "image", to={"digest": digest}))).values() for c in p["containers"]}
    assert any(i.endswith("tollgate-gateway@" + digest) for i in images), images


def allows_insecure_local_only_if_asked():
    default_env = {e["name"]: e.get("value") for e in named(objects(GOOD), "Deployment", "gateway")["template"]["spec"]["containers"][0]["env"]}
    assert "TOLLGATE_ALLOW_INSECURE_LOCAL" not in default_env, default_env
    enabled_env = {e["name"]: e.get("value") for e in named(objects(changed("gateway", "allowInsecureLocal", to=True)), "Deployment", "gateway")["template"]["spec"]["containers"][0]["env"]}
    assert enabled_env.get("TOLLGATE_ALLOW_INSECURE_LOCAL") == "true", enabled_env


if __name__ == "__main__":
    for test in (refuses_what_is_missing_or_unknown, locks_every_container, keeps_secrets_apart, runs_the_migration_first, replaces_pods_one_by_one,
                 starts_more_gateways_only_if_asked, limits_who_talks_to_whom, has_a_console_only_if_asked, uses_a_digest_when_there_is_one,
                 allows_insecure_local_only_if_asked):
        test()
        print("ok  ", test.__name__.replace("_", " "))
    lint = subprocess.run(["helm", "lint", "--strict", str(CHART), "--values", "-"], input=json.dumps(GOOD), capture_output=True, text=True, encoding="utf-8")
    sys.exit(lint.returncode and print(lint.stdout, lint.stderr) or lint.returncode)
