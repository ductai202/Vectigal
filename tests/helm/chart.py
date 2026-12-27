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
        (changed("gateway", "redis", "url", to="rediss://redis.example.com:6379?password=x"), "url"),
        (changed("gateway", "image", to={"repository": "example.com/gateway:latest"}), "repository"),
        (changed("gateway", "resources", to={"limits": {"memory": None}}), "memory"),
        (changed("secrets", "providers", to="Bad_Name"), "providers"),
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
    assert job["spec"]["backoffLimit"] <= 3 and job["spec"]["activeDeadlineSeconds"] <= 600


def gives_streams_time_to_end():
    gateway = pods(objects(GOOD))["tollgate-gateway"]
    assert gateway["terminationGracePeriodSeconds"] >= 40, "a gateway needs up to 40 s to end its streams"


def uses_a_digest_when_there_is_one():
    digest = "sha256:" + "a" * 64
    images = {c["image"] for p in pods(objects(changed("gateway", "image", to={"digest": digest}))).values() for c in p["containers"]}
    assert any(i.endswith("tollgate-gateway@" + digest) for i in images), images


if __name__ == "__main__":
    for test in (refuses_what_is_missing_or_unknown, locks_every_container, keeps_secrets_apart, runs_the_migration_first, gives_streams_time_to_end, uses_a_digest_when_there_is_one):
        test()
        print("ok  ", test.__name__.replace("_", " "))
    lint = subprocess.run(["helm", "lint", "--strict", str(CHART), "--values", "-"], input=json.dumps(GOOD), capture_output=True, text=True, encoding="utf-8")
    sys.exit(lint.returncode and print(lint.stdout, lint.stderr) or lint.returncode)
