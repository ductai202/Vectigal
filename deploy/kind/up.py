"""Creates a cluster on this machine, and installs everything in it.

Usage: python deploy/kind/up.py          creates or updates
       python deploy/kind/up.py --down   deletes the cluster with all its data

Needs Docker, kind, kubectl, and helm. Other clusters are not touched: every command
names its own cluster, and the file with its access is deploy/kind/.kubeconfig.
"""

import os, pathlib, subprocess, sys, time

ROOT = pathlib.Path(__file__).resolve().parents[2]
CHARTS, DEVELOPMENT = ROOT / "deploy/helm", ROOT / "deploy/kind/values.yaml"
CLUSTER, NAMESPACE = "tollgate", "tollgate"
os.environ["KUBECONFIG"] = str(ROOT / "deploy/kind/.kubeconfig")
IMAGES = {"tollgate-gateway": ("gateway", "gateway"), "tollgate-fake-provider": ("gateway", "fakeprovider"), "tollgate-control-plane": ("control-plane", None)}


def run(*command, **more):
    print("$", *command, flush=True)
    return subprocess.run([str(c) for c in command], check=True, text=True, encoding="utf-8", **more)


def kubectl(*arguments, **more):
    return subprocess.run(["kubectl", "--namespace", NAMESPACE, *arguments], check=True, text=True, encoding="utf-8", stdout=subprocess.PIPE, **more).stdout


def build(tag="development"):
    for name, (folder, target) in IMAGES.items():
        run("docker", "build", "--quiet", "--tag", f"{name}:{tag}", *(["--target", target] if target else []), ROOT / folder)
    run("kind", "load", "docker-image", "--name", CLUSTER, *(f"{name}:{tag}" for name in IMAGES))


def install(*more):
    run("helm", "upgrade", "tollgate", CHARTS / "tollgate", "--install", "--namespace", NAMESPACE, "--values", DEVELOPMENT, "--wait", "--timeout", "5m", *more)


def up():
    started = time.time()
    if CLUSTER not in subprocess.run(["kind", "get", "clusters"], check=True, capture_output=True, text=True).stdout.split():
        run("kind", "create", "cluster", "--name", CLUSTER, "--config", ROOT / "deploy/kind/cluster.yaml", "--wait", "3m")
    run("kind", "export", "kubeconfig", "--name", CLUSTER)
    build()
    run("helm", "upgrade", "development", CHARTS / "development", "--install", "--namespace", NAMESPACE, "--create-namespace",
        "--set-file", f"roles={(ROOT / 'deploy/postgres/10-roles.sh').as_posix()}", "--wait", "--timeout", "10m")
    install()
    print(f"installed in {time.time() - started:.0f} s. Next: python tests/e2e/cluster.py")


if __name__ == "__main__":
    if "--down" in sys.argv:
        run("kind", "delete", "cluster", "--name", CLUSTER)
    else:
        up()
