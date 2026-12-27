"""Updates a running system from release 0.1.0 to this commit, uses the new fields, and goes back again.

Usage: python tests/e2e/upgrade.py. Needs only Docker and Python. The order is the one in
docs/architecture/correct-costs.md: both services first, then the new fields. On the way back, the fields go first.
"""

from policy import ADMIN, OPS, admin, admin_token, call, chat, edit, policy, publish, put_limits, system, wait

OLD = {f"TOLLGATE_{name}_IMAGE": f"ghcr.io/ductai202/tollgate-{image}:0.1.0" for name, image in (("GATEWAY", "gateway"), ("CONTROL_PLANE", "control-plane"))}
NEW = {f"TOLLGATE_{name}_IMAGE": f"tollgate-{image}" for name, image in (("GATEWAY", "gateway"), ("CONTROL_PLANE", "control-plane"))}
FAKE = ("chat", "fake", "http://127.0.0.1:9090")
NEW_FIELDS = {"answer_timeout_seconds": 60, "price": {
    "input_micro_usd_per_mtok": 1_000_000, "cached_input_micro_usd_per_mtok": 100_000,
    "cache_write_micro_usd_per_mtok": 1_250_000, "output_micro_usd_per_mtok": 1_000_000}}


def routing(fields):
    return publish(FAKE, routed=("cached", "priority", [fields]))


def scenario(compose):
    def start(images, *services):
        compose("up", "--no-build", "--detach", "--quiet-pull", *services, **images)
        wait("the control plane answers", lambda: call("GET", ADMIN + "/tenants", admin_token())[0] == 200, 60)
        wait("the gateway is ready", lambda: call("GET", OPS + "/readyz")[0] == 200, 60)

    def sql(query):
        return compose("exec", "-T", "postgres", "psql", "-U", "postgres", "-d", "tollgate", "-qAt", "-c", query, capture=True).strip()

    def calls(model, count=3):
        nonlocal expected
        assert [chat(key, model)[0] for _ in range(count)] == [200] * count
        expected += count

    def ledger(what):
        wait(f"{what}: {expected} calls are in the ledger",
             lambda: admin("GET", f"{tenant}/usage?group_by=day")[0]["total"]["attempts"] == expected)

    def totals(what, scopes):
        entries = sql("SELECT sum(cost_micro_usd) FROM usage_entries")
        # Three scopes hold each entry: its tenant, its project, and its key. The test uses one key, and later two.
        kept = sql("SELECT sum(spent) FROM budget_totals WHERE scope LIKE 'tenant:%'")
        assert entries == kept, f"{what}: {entries} in the ledger, {kept} in the totals"
        assert sql("SELECT count(*) FROM budget_totals") == scopes
        print(f"ok   {what}: the totals equal the ledger, {entries} micro-USD")

    compose("down", "--volumes", "--timeout", "5")
    start(OLD)
    print("     everything runs 0.1.0")
    routing({})
    tenant = "/tenants/" + admin("POST", "/tenants", {"name": "Acme", "allowed_regions": ["eu"], "allowed_retention": ["zero"]})[0]["id"]
    edit(tenant, {"allowed_aliases": ["chat", "cached"]})
    project = tenant + "/projects/" + admin("POST", tenant + "/projects", {"name": "App"})[0]["id"]
    key = admin("POST", project + "/keys", {"name": "backend", "aliases": ["chat", "cached"]})[0]["token"]
    put_limits(tenant, monthly_budget_micro_usd=10_000_000)
    expected = 0
    wait("the key calls a model", lambda: chat(key)[0] == 200)
    expected += 1
    calls("chat")
    ledger("0.1.0")

    start(OLD | {"TOLLGATE_CONTROL_PLANE_IMAGE": NEW["TOLLGATE_CONTROL_PLANE_IMAGE"]}, "migrate", "control-plane")
    totals("after the migration, with entries that 0.1.0 wrote", "3")
    # The new control plane compiles policy again for a new key, and the old gateway must understand it.
    key = admin("POST", project + "/keys", {"name": "second", "aliases": ["chat", "cached"]})[0]["token"]
    wait("a gateway of 0.1.0 takes policy from the new control plane", lambda: chat(key)[0] == 200)
    expected += 1
    calls("chat")
    calls("cached")
    ledger("a gateway of 0.1.0 with the new control plane")
    assert policy()["freshness"] == "fresh", policy()

    # The mistake that the order prevents: the old gateway must keep what it has.
    routing(NEW_FIELDS)
    wait("a gateway of 0.1.0 refuses the new fields", lambda: policy().get("problem"))
    calls("chat")
    calls("cached")

    start(NEW, "gateway", "fake-provider")
    assert not policy().get("problem"), policy()
    calls("cached")
    ledger("both new")
    totals("with the new fields", "4")

    routing({})
    start(OLD, "--no-deps", "control-plane", "gateway", "fake-provider")
    calls("cached")
    ledger("back at 0.1.0")
    totals("after the way back, with entries that 0.1.0 wrote", "4")
    assert not policy().get("problem") and not admin("GET", tenant + "/usage/uncertain")[0]["items"], policy()


if __name__ == "__main__":
    with system() as (compose, _):
        scenario(compose)
        print("update test passed")
