"""Starts the whole system, and uses the console in a real browser.

Usage: python tests/console/run.py [--keep | --again] [arguments for Playwright]
--keep leaves the system running, and --again uses it, which takes seconds and not minutes.
Needs Docker, Python, Node.js, and Chrome. First: npm ci in tests/console.
"""

import base64, json, os, pathlib, shutil, subprocess, sys, time

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "e2e"))
from policy import ADMIN, CONSOLE_PASSWORD, admin, admin_token, call, chat, edit, publish, put_limits, system, wait  # noqa: E402

ISSUER = "http://localhost:18556"
KEPT = HERE / ".system.json"  # Git ignores it


def subject(user):
    """Dex joins the ID of the person and of the connector to one text."""
    return base64.urlsafe_b64encode(b"\n" + bytes([len(user)]) + user.encode() + b"\x12\x05local").rstrip(b"=").decode()


def tenant(name, people=(), budget=1_000):
    path = "/tenants/" + admin("POST", "/tenants", {"name": name, "allowed_regions": ["eu"], "allowed_retention": ["zero"]})[0]["id"]
    edit(path, {"allowed_aliases": ["chat"]})
    if budget:
        put_limits(path, monthly_budget_micro_usd=budget)
    for person, role in people:
        admin("POST", path + "/members", {"issuer": ISSUER, "subject": subject(person), "role": role})
    return path


def project(tenant, name, budget=None):
    path = tenant + "/projects/" + admin("POST", tenant + "/projects", {"name": name})[0]["id"]
    if budget is not None:
        put_limits(path, monthly_budget_micro_usd=budget)
    return path


def browse(settings, arguments):
    playwright = [shutil.which("npx"), "--no-install", "playwright", "test", *arguments]
    subprocess.run(playwright, cwd=HERE, env=os.environ | settings, check=True)


def spent(tenant):
    return admin("GET", tenant + "/usage")[0]["total"]["cost_micro_usd"]


def data():
    """One tenant with projects that have really spent something, and one that nobody else may see."""
    wait("the control plane answers", lambda: call("GET", ADMIN + "/tenants", admin_token())[0] == 200, 60)
    wait("Dex answers", lambda: call("GET", ISSUER + "/healthz")[0] == 200)
    publish(("chat", "fake", "http://127.0.0.1:9090"))
    acme = tenant("Acme Health", [("lan", "tenant_admin"), ("minh", "tenant_viewer")], budget=100_000)
    support = project(acme, "Support assistant", 600)
    project(acme, "Quiet project")
    project(acme, "Closed project", 0)
    shared = project(acme, "Shared limits")  # two people edit it in one test, and no other test looks at it
    key = admin("POST", support + "/keys", {"name": "Production", "aliases": ["chat"]})[0]["token"]
    answers = []
    wait("the first key calls a model", lambda: answers.append(chat(key)) or answers[-1][0] == 200)
    request = answers[-1][1]["x-request-id"]
    wait("a project has used up its budget", lambda: chat(key)[0] == 429)
    other = tenant("Northwind", [("somebody", "tenant_admin")], budget=None)
    secret = project(other, "Secret project")
    wait("the cost is in the ledger", lambda: spent(acme) > 0)
    time.sleep(1)  # for the last event
    put_limits(support, monthly_budget_micro_usd=spent(acme) + 1)  # nearly used up
    return {"ACME": acme, "SUPPORT": support, "NORTHWIND": other, "SECRET_PROJECT": secret, "SHARED": shared, "REQUEST": request}


if __name__ == "__main__":
    arguments = [a for a in sys.argv[1:] if a not in ("--keep", "--again")]
    if "--again" in sys.argv:
        browse(json.loads(KEPT.read_text()), arguments)
        sys.exit()
    with system("console.yaml") as (compose, private):
        settings = data() | {"CONSOLE_PASSWORD": CONSOLE_PASSWORD}
        if "--keep" in sys.argv:
            KEPT.write_text(json.dumps(settings))
        browse(settings, arguments)
        logs = compose("logs", "--no-color", capture=True)
        assert not any(value in logs for value in [*private, CONSOLE_PASSWORD, "tgw_", "eyJ", "code="]), "a secret is in a log"
        print("console test passed, and no secret is in a log")
