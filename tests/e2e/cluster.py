"""Checks a running installation in Kubernetes, from the sign-in to the ledger.

Usage: python tests/e2e/cluster.py. First install it with deploy/kind/up.py.
Needs kubectl and helm. All addresses use TLS, except the gateway itself: in production, the
load balancer or ingress in front of it ends TLS.
"""

import base64, html, http.cookiejar, json, pathlib, re, ssl, subprocess, sys, tempfile, time, urllib.error, urllib.parse, urllib.request

import policy
from policy import ROOT, admin, call, chat, code, edit, publish, put_limits, wait

sys.path.insert(0, str(ROOT / "deploy/kind"))
from up import CHARTS, NAMESPACE, kubectl  # noqa: E402

DEX = "https://localhost:30556"
REQUESTS = 30  # so many in a row miss one of three gateways in about 1 of 65,000 cases
FAKE = ("chat", "fake", "http://fake-provider:9090")


def secret(name, key):
    return base64.b64decode(json.loads(kubectl("get", "secret", name, "-o", "json"))["data"][key]).decode()


def sign_in(password):
    """The way of a real administrator: a token from the identity provider."""
    form = {"grant_type": "password", "scope": "openid", "username": "admin@tollgate.example", "password": password,
            "client_id": "tollgate-admin", "client_secret": secret("sign-in", "client-secret")}
    request = urllib.request.Request(DEX + "/token", urllib.parse.urlencode(form).encode())
    try:
        with urllib.request.urlopen(request, timeout=10) as answer:
            return json.load(answer)["id_token"]
    except urllib.error.HTTPError as error:
        assert error.code in (400, 401), error.code
        return None


def connect():
    """Lets the functions of policy.py talk to the cluster. Certificates are checked."""
    trusted = ssl.create_default_context(cadata=json.loads(kubectl("get", "configmap", "trusted-authority", "-o", "json"))["data"]["ca.crt"])
    urllib.request.install_opener(urllib.request.build_opener(urllib.request.HTTPSHandler(context=trusted)))
    policy.ADMIN, policy.GATEWAY = "https://localhost:30443/admin/v1", "http://127.0.0.1:30080/v1"
    signed = {}

    def token():
        if time.time() > signed.get("until", 0):
            signed.update(token=sign_in(secret("sign-in", "password")), until=time.time() + 300)
        return signed["token"]

    policy.admin_token = token


def session(password):
    """Signs in to the console as a browser does. The two control planes must share what they know about it."""
    class Outside(urllib.request.HTTPRedirectHandler):
        """Inside the cluster Dex has another name."""
        def redirect_request(self, request, file, code, message, headers, address):
            return super().redirect_request(request, file, code, message, headers, address.replace("https://dex:5556", DEX))

    handlers = [h for h in urllib.request._opener.handlers if isinstance(h, urllib.request.HTTPSHandler)]
    cookies = http.cookiejar.CookieJar()
    browser = urllib.request.build_opener(*handlers, Outside, urllib.request.HTTPCookieProcessor(cookies))
    with browser.open(policy.ADMIN.removesuffix("/admin/v1") + "/signin", timeout=30) as page:
        form = urllib.parse.urljoin(page.url, html.unescape(re.search(r'<form[^>]* action="([^"]+)"', page.read().decode())[1]))
    with browser.open(form, urllib.parse.urlencode({"login": "admin@tollgate.example", "password": password}).encode(), timeout=30) as page:
        assert '<app-root>' in page.read().decode() and "signin=" not in page.url, page.url
    return next(f"{c.name}={c.value}" for c in cookies if c.name == "__Host-tollgate")


def console():
    for _ in range(5):
        cookie = session(secret("sign-in", "password"))
        for _ in range(10):  # each on a new connection, so on any control plane
            request = urllib.request.Request(policy.ADMIN + "/me", headers={"Cookie": cookie, "X-Tollgate-Console": "1"})
            with urllib.request.urlopen(request, timeout=10) as answer:
                assert json.load(answer)["platform_administrator"] is True
    print("ok   a person signs in to the console, whichever control plane answers")


def everywhere(what, check, timeout=30):
    """Each gateway loads the policy by itself, and a request reaches any of them. So one good answer is not enough."""
    wait(what + ", on every gateway", lambda: all(check() for _ in range(REQUESTS)), timeout)


def route(routed=None):
    """Leads the model "chat" to the fake provider, and another one as in policy.publish. A second run finds that this is already so."""
    try:
        publish(FAKE, routed=routed)
    except AssertionError as error:
        if "already the routing in force" not in str(error):
            raise


def customer(name, aliases=("chat",), budget=1_000_000):
    """A new tenant with one project and one key."""
    tenant = "/tenants/" + admin("POST", "/tenants", {"name": f"{name} {time.time():.0f}", "allowed_regions": ["eu"], "allowed_retention": ["zero"]})[0]["id"]
    edit(tenant, {"allowed_aliases": list(aliases)})
    put_limits(tenant, monthly_budget_micro_usd=budget)
    project = tenant + "/projects/" + admin("POST", tenant + "/projects", {"name": "App"})[0]["id"]
    issued = admin("POST", project + "/keys", {"name": "backend", "aliases": list(aliases)})[0]
    return tenant, project, issued


def refuses_other_tokens():
    assert sign_in("wrong") is None, "a wrong password must not give a token"
    good = policy.admin_token()
    head, body, signature = good.split(".")
    for what, token in (("no token", None), ("a changed signature", f"{head}.{body}.{'A' * len(signature)}")):
        assert call("GET", policy.ADMIN + "/tenants", token)[0] == 401, what
    assert call("GET", policy.ADMIN.removesuffix("/admin/v1") + "/openapi/v1.json")[0] == 401, "this page is only for Development"
    print("ok   a wrong password, no token, and a changed token are refused, and the control plane is not in Development mode")


def stream(key):
    body = {"model": "chat", "stream": True, "messages": [{"role": "user", "content": "hi"}]}
    request = urllib.request.Request(policy.GATEWAY + "/chat/completions", json.dumps(body).encode(), {"Content-Type": "application/json", "Authorization": "Bearer " + key})
    with urllib.request.urlopen(request, timeout=30) as answer:
        return [line for line in answer.read().decode().split("\n\n") if line]


def a_failed_migration_installs_nothing():
    with tempfile.TemporaryDirectory() as folder:
        file = pathlib.Path(folder, "values.json")
        values = json.loads(subprocess.run(["helm", "get", "values", "tollgate", "--namespace", NAMESPACE, "--output", "json"], check=True, capture_output=True, text=True).stdout)
        values["secrets"]["database"] = "broken-database"  # everything else is as in the running installation
        file.write_text(json.dumps(values))
        broken = "Host=postgres;Database=tollgate;Username=tollgate_owner;Password=wrong;SSL Mode=VerifyFull;Root Certificate=/trusted/ca.crt"
        kubectl("create", "secret", "generic", "broken-database", f"--from-literal=owner={broken}", f"--from-literal=app={broken}")
        try:
            done = subprocess.run(["helm", "install", "broken", str(CHARTS / "tollgate"), "--namespace", NAMESPACE, "--values", str(file), "--timeout", "3m"], capture_output=True, text=True)
            assert done.returncode != 0, "an installation without a database must fail"
            assert "28P01" in kubectl("logs", "job/broken-migrate"), "it must fail because of the wrong password, and not for another reason"
            assert not json.loads(kubectl("get", "deployment", "-l", "app.kubernetes.io/instance=broken", "-o", "json"))["items"], "nothing may be installed"
        finally:
            subprocess.run(["helm", "uninstall", "broken", "--namespace", NAMESPACE], capture_output=True)
            kubectl("delete", "job", "broken-migrate", "--ignore-not-found")
            kubectl("delete", "secret", "broken-database")
    print("ok   if the migration fails, nothing is installed")


def smoke():
    wait("the control plane answers", lambda: call("GET", policy.ADMIN + "/tenants", policy.admin_token())[0] == 200, 60)
    refuses_other_tokens()
    route()
    tenant, project, issued = customer("Smoke")
    key = issued["token"]
    everywhere("a new key calls a model", lambda: chat(key)[0] == 200)
    pieces = stream(key)
    assert len(pieces) > 2 and pieces[-1] == "data: [DONE]", pieces[-1:]
    print("ok   a stream arrives in pieces, and ends with [DONE]")

    own = f"{project}/keys/{issued['id']}"
    put_limits(own, rpm=1, burst=3)
    wait("a request limit applies", lambda: code(chat(key)) == (429, "rate_limited"))
    put_limits(own)
    everywhere("without the limit requests pass", lambda: chat(key)[0] == 200)
    wait("the cost is in the ledger", lambda: admin("GET", f"{tenant}/usage?group_by=api_key")[0]["total"]["cost_micro_usd"] > 0)
    admin("POST", own + "/revoke")
    time.sleep(2)
    assert all(chat(key)[0] == 401 for _ in range(REQUESTS)), "a revoked key still works after 2 s"
    print("ok   a revoked key stops on every gateway within 2 s")

    logs = [kubectl("logs", "-l", f"app.kubernetes.io/name={name}", "--tail=-1", "--prefix") for name in ("gateway", "control-plane", "migrate")]
    private = [key.rsplit("_", 1)[1], "eyJ"] + [secret("development", name) for name in ("owner", "app", "superuser", "redis", "token", "admin", "client")]
    assert all(logs) and not any(value in log for value in private for log in logs), "a secret is in a log"
    print("ok   no secret is in a log")


if __name__ == "__main__":
    connect()
    console()
    smoke()
    a_failed_migration_installs_nothing()
    print("cluster test passed")
