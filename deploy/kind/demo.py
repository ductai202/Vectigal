"""Shows in three to five minutes what Tollgate does, on the installation of deploy/kind/up.py.

Usage: python deploy/kind/demo.py [--fast]. Without --fast it waits for Enter before each step, so that you can explain it.
"""

import json, pathlib, subprocess, sys, time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "tests/e2e"))
from cluster import REQUESTS, connect, customer, everywhere, route  # noqa: E402
from faults import request  # noqa: E402
from policy import admin, chat, code, put_limits, wait  # noqa: E402
from up import CLUSTER, kubectl  # noqa: E402
from updates import GATEWAYS, PORT, pods, settled, streams  # noqa: E402

FAST = "--fast" in sys.argv
BROKEN = {"upstream_model": 'fake:{"status":503}'}


def step(title, why):
    print(f"\n\033[1m{title}\033[0m\n{why}")
    if not FAST:
        input("[Enter] ")


def main():
    began = time.time()
    connect()
    step("1. A new customer", "An administrator signs in with OpenID Connect, and creates a tenant with a budget, a project, and an API key.")
    route(routed=("support", "priority", [BROKEN, {}]))
    tenant, project, issued = customer("Demo company", ("chat", "support"), budget=50_000)
    key = issued["token"]
    print(f"   The key is shown once: {key[:12]}... Only its hash is stored.")
    everywhere("the key works", lambda: chat(key)[0] == 200)

    step("2. The API of OpenAI", "Any client for the chat completions of OpenAI works. Only the address and the key change.")
    answer = chat(key, text="Hello")[2]
    print("   " + json.dumps(answer["choices"][0]["message"]), json.dumps(answer["usage"]))

    step("3. A provider is down", "The first provider of the model `support` always answers 503. The client does not notice.")
    print("   answers:", [code(chat(key, "support"))[0] for _ in range(5)])

    step("4. Limits over all gateways", "Three gateways share one limit of 60 requests a minute, with a burst of 5. The test updates.py proves that they share it.")
    own = f"{project}/keys/{issued['id']}"
    put_limits(own, rpm=60, burst=5)
    wait("the limit applies", lambda: code(chat(key)) == (429, "rate_limited"))
    put_limits(own)
    everywhere("without the limit requests pass", lambda: chat(key)[0] == 200)

    step("5. An update while clients are reading", "All gateways are replaced. No stream may be cut.")
    with streams(key) as traffic:
        time.sleep(2)
        kubectl("rollout", "restart", GATEWAYS)
        settled()
    print("   streams:", dict(traffic.count()))

    step("6. A gateway is killed", "No warning. Its own streams break, and a client can see that. Some new requests are refused until it is back. The others go on.")
    with streams(key) as traffic:
        time.sleep(3)
        # The newest one. The oldest can be a gateway of step 5 that is still ending, and has no streams any more.
        subprocess.run(["docker", "exec", f"{CLUSTER}-control-plane", "pkill", "-KILL", "-n", "-x", "gateway"], check=True)
        time.sleep(5)
    print("   streams:", dict(traffic.count()))

    step("7. What it cost", "Every call that a provider may charge for is in the ledger, once. An answer 503 costs nothing.\nThe broken streams of step 6 follow within 11 minutes, with their full estimate, because nobody knows their real cost.")
    time.sleep(3)
    report = admin("GET", f"{tenant}/usage?group_by=deployment")[0]
    for group in [*report["groups"], {"key": "total", **report["total"]}]:
        print(f"   {group['key']:<14} {group['attempts']:>4} calls  {group['cost_micro_usd'] / 1e6:.6f} USD")

    step("8. A stolen key", "It is revoked, and must stop on all gateways within 2 seconds.")
    admin("POST", own + "/revoke")
    wait("the key stops", lambda: all(request(PORT, key, "hi", False) == "invalid_api_key" for _ in range(REQUESTS)), 2)
    print(f"\nDone in {time.time() - began:.0f} s, with gateways {', '.join(pods('gateway'))}.")


if __name__ == "__main__":
    main()
