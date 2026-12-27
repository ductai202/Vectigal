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
CONSOLE = f"--build-context=console={ROOT / 'console'}"  # the control plane serves it


def run(*command, check=True, **more):
    print("$", *command, flush=True)
    return subprocess.run([str(c) for c in command], check=check, text=True, encoding="utf-8", **more)


def kubectl(*arguments, **more):
    return subprocess.run(["kubectl", "--namespace", NAMESPACE, *arguments], check=True, text=True, encoding="utf-8", stdout=subprocess.PIPE, **more).stdout


def build():
    """Each content gets its own tag. With one fixed tag, Kubernetes would not see that the code changed."""
    tags = {}
    for name, (folder, target) in IMAGES.items():
        made = run("docker", "build", "--quiet", *(["--target", target] if target else [CONSOLE]), ROOT / folder, stdout=subprocess.PIPE).stdout
        tags[name] = made.strip().removeprefix("sha256:")[:12]
        run("docker", "tag", made.strip(), f"{name}:{tags[name]}")
    run("kind", "load", "docker-image", "--name", CLUSTER, *(f"{name}:{tag}" for name, tag in tags.items()))
    return tags


def install(*more, check=True):
    return run("helm", "upgrade", "tollgate", CHARTS / "tollgate", "--install", "--namespace", NAMESPACE, "--values", DEVELOPMENT, "--wait", "--timeout", "5m", *more, check=check)


def up():
    started = time.time()
    if CLUSTER not in subprocess.run(["kind", "get", "clusters"], check=True, capture_output=True, text=True).stdout.split():
        run("kind", "create", "cluster", "--name", CLUSTER, "--config", ROOT / "deploy/kind/cluster.yaml", "--wait", "3m")
    run("kind", "export", "kubeconfig", "--name", CLUSTER)
    tags = build()
    run("helm", "upgrade", "development", CHARTS / "development", "--install", "--namespace", NAMESPACE, "--create-namespace",
        "--set-file", f"roles={(ROOT / 'deploy/postgres/10-roles.sh').as_posix()}", "--set", f"images.fakeProvider=tollgate-fake-provider:{tags['tollgate-fake-provider']}", "--wait", "--timeout", "10m")
    install("--set-string", f"gateway.image.tag={tags['tollgate-gateway']}", "--set-string", f"controlPlane.image.tag={tags['tollgate-control-plane']}")
    print(f"installed in {time.time() - started:.0f} s. Next: python tests/e2e/cluster.py")


if __name__ == "__main__":
    if "--down" in sys.argv:
        run("kind", "delete", "cluster", "--name", CLUSTER)
    else:
        up()
