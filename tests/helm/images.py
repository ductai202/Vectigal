"""Looks into images before they are published: no configuration of the Development mode, no key, no source code, no shell.

Usage: python tests/helm/images.py <image> ...
"""

import json, re, subprocess, sys, tarfile, tempfile

FORBIDDEN = re.compile(r"(^|/)(\.env[^/]*|appsettings\.[^/]+\.json|secrets\.json|\.docker/config\.json|\.aws/.+|id_[a-z0-9]+|[^/]+\.(pem|key|pfx|p12|cs|go))$")
PUBLIC = re.compile(r"^(etc/ssl/certs|usr/share/ca-certificates)/")  # certificates that everybody has
SHELLS = {"sh", "bash", "dash", "ash", "zsh", "busybox"}


def problems(image):
    config = json.loads(subprocess.run(["docker", "image", "inspect", image], check=True, capture_output=True, text=True).stdout)[0]["Config"]
    user = (config["User"] or "root").split(":")[0]
    if user in ("root", "0"):
        yield "it runs as root"
    for setting in config["Env"] or []:
        name = setting.split("=")[0]
        if re.search(r"PASSWORD|SECRET|TOKEN|API_?KEY", name, re.IGNORECASE):
            yield f"the setting {name}"
        if setting in ("ASPNETCORE_ENVIRONMENT=Development", "DOTNET_ENVIRONMENT=Development"):
            yield "it starts in Development mode"
    container = subprocess.run(["docker", "create", image], check=True, capture_output=True, text=True).stdout.strip()
    try:
        with tempfile.TemporaryFile() as file:
            subprocess.run(["docker", "export", container], check=True, stdout=file)
            file.seek(0)
            with tarfile.open(fileobj=file) as files:
                for entry in files:
                    if entry.name.rsplit("/", 1)[-1] in SHELLS and not entry.isdir():
                        yield f"a shell: {entry.name}"
                    if entry.isfile() and FORBIDDEN.search(entry.name) and not PUBLIC.match(entry.name):
                        yield entry.name
    finally:
        subprocess.run(["docker", "rm", container], check=True, capture_output=True)


if __name__ == "__main__":
    bad = {image: list(problems(image)) for image in sys.argv[1:]}
    for image, found in bad.items():
        print(f"{image}: {found or 'clean'}")
    sys.exit(any(bad.values()) or not bad)
