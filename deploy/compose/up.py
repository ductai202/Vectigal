"""Starts the whole system with a fake provider and leaves it running, for docs/guides/using-tollgate.md.

Usage: python deploy/compose/up.py          starts it, always with empty data
       python deploy/compose/up.py --down   stops it, and deletes its data

Needs only Docker and Python. For development: there is no TLS, and the token of the
administrator is signed on this machine.
"""

import pathlib, subprocess, sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tests/e2e"))
from policy import ADMIN, GATEWAY, OPS, admin_token, call, publish, system, wait  # noqa: E402

TOKEN = ROOT / "deploy/compose/.admin-token"  # Git ignores it


def down():
    subprocess.run(["docker", "compose", "--project-name", "tollgate-full", "down", "--volumes", "--timeout", "5"], check=True)
    TOKEN.unlink(missing_ok=True)


def up():
    down()  # new passwords would not fit old data
    sys.argv.append("--keep")
    with system():
        wait("the control plane answers", lambda: call("GET", ADMIN + "/tenants", admin_token())[0] == 200, 60)
        publish(("chat", "fake", "http://127.0.0.1:9090"))
        wait("the gateway is ready", lambda: call("GET", OPS + "/readyz")[0] == 200)
    TOKEN.write_text(admin_token(8 * 3600), encoding="utf-8")
    print(f"\nGateway:              {GATEWAY}\nAdmin API:            {ADMIN}\nAdministrator token:  {TOKEN.relative_to(ROOT).as_posix()}, valid for 8 hours")


if __name__ == "__main__":
    down() if "--down" in sys.argv else up()
