"""Measures what the running totals of the ledger cost and save (docs/architecture/correct-costs.md).

    python tests/load/totals.py 1000000

Starts a PostgreSQL of its own, fills the ledger, compares the full sum with the totals, and adds batches of 500
entries with and without the trigger. Needs Docker and the .NET SDK. Writes to docs/benchmarks/data/totals-<entries>.json.
"""
import json
import os
import re
import statistics
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NAME = "tollgate-bench-totals"
PORT = "15439"
ROUNDS = 21
SCOPE = """CASE WHEN GROUPING(tenant_id) = 0 THEN 'tenant:' || tenant_id WHEN GROUPING(project_id) = 0 THEN 'project:' || project_id
    ELSE 'key:' || api_key_id END"""
FULL = f"""SELECT {SCOPE}, sum(cost_micro_usd)::text FROM usage_entries WHERE month = '202612'
    GROUP BY GROUPING SETS (tenant_id, project_id, api_key_id)"""
TOTALS = "SELECT scope, spent::text FROM budget_totals WHERE month = '202612'"


def psql(sql):
    done = subprocess.run(["docker", "exec", "-i", NAME, "psql", "-U", "postgres", "-d", "tollgate", "-qAt", "-v", "ON_ERROR_STOP=1"],
                          input=sql, capture_output=True, text=True, encoding="utf-8")
    if done.returncode:
        sys.exit(done.stderr)
    return done.stdout


def entries(first, count):
    # 100 tenants, 1,000 projects, 10,000 keys, all in one month.
    return f"""INSERT INTO usage_entries (tenant_id, project_id, api_key_id, request_id, attempt_no, kind, sequence, basis, outcome, alias,
        deployment_id, price_version, policy_version, estimated_input_tokens, estimated_output_tokens, input_tokens, output_tokens,
        cost_micro_usd, month, occurred_at, recorded_at)
    SELECT 't_' || k % 100, 'prj_' || k % 1000, 'key_' || k, 'req_' || md5(i::text), 1, 'settlement', 0, 'provider_reported', 'completed', 'chat',
        'd_1', 1, 1, 40, 1024, 25, 110, i % 5000, '202612', now(), now()
    FROM (SELECT i, (i::bigint * 7919) % 10000 AS k FROM generate_series({first}, {first + count - 1}) i) rows ON CONFLICT DO NOTHING;"""


def times(sql):
    """Milliseconds, from the client in the container."""
    return [float(ms) for ms in re.findall(r"Time: ([\d.]+) ms", psql("\\o /dev/null\n\\timing on\n" + sql))]


def show(values):
    values = sorted(values)
    return {"median_ms": round(statistics.median(values), 2), "min_ms": round(values[0], 2), "max_ms": round(values[-1], 2), "runs": len(values)}


def main():
    count = int(sys.argv[1])
    password = os.urandom(12).hex()
    subprocess.run(["docker", "rm", "-f", NAME], capture_output=True)
    env = os.environ | {"P": password, "MSYS_NO_PATHCONV": "1"}
    subprocess.run(["docker", "run", "-d", "--name", NAME, "-p", f"127.0.0.1:{PORT}:5432", "--shm-size", "256m", "-e", "POSTGRES_PASSWORD=" + password,
                    "-e", "TOLLGATE_OWNER_PASSWORD=" + password, "-e", "TOLLGATE_APP_PASSWORD=" + password,
                    "-v", f"{ROOT / 'deploy/postgres/10-roles.sh'}:/docker-entrypoint-initdb.d/10-roles.sh:ro", "postgres:18-alpine"],
                   check=True, capture_output=True, env=env)
    try:
        project = ROOT / "control-plane/src/ControlPlane"
        for _ in range(60):
            if subprocess.run(["docker", "exec", NAME, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"], capture_output=True).returncode == 0:
                break
            time.sleep(1)
        owner = f"Host=127.0.0.1;Port={PORT};Database=tollgate;Username=tollgate_owner;Password={password}"
        subprocess.run(["dotnet", "run", "--project", str(project), "--", "migrate"], check=True, stdout=subprocess.DEVNULL,
                       env=env | {"ConnectionStrings__Owner": owner, "DOTNET_ENVIRONMENT": "Development"})

        # The trigger runs while the ledger is filled, in batches like those of the recorder but larger.
        started = time.monotonic()
        psql("SET synchronous_commit = off;\n" + "\n".join(entries(1 + i, min(100_000, count - i)) for i in range(0, count, 100_000)))
        filled = time.monotonic() - started
        psql("VACUUM ANALYZE usage_entries, budget_totals;")

        full, totals, on, off, next_id = [], [], [], [], count + 1
        times(f"{FULL};\n{TOTALS};")  # not counted, so that both find their pages in memory if they fit
        full = times(f"{FULL};\n" * 7)
        totals = times(f"{TOTALS};\n" * ROUNDS)
        for _ in range(ROUNDS):  # in turns, so that a busy moment of the machine hits both
            on += times(entries(next_id, 500))
            off += times("BEGIN;\nALTER TABLE usage_entries DISABLE TRIGGER add_to_budget_totals;\nCOMMIT;\n" + entries(next_id + 500, 500))[-1:]
            psql("ALTER TABLE usage_entries ENABLE TRIGGER add_to_budget_totals;")
            next_id += 1000
        size = json.loads(psql("""SELECT json_build_object('usage_entries_mib', pg_total_relation_size('usage_entries') / 1048576,
            'budget_totals_mib', round(pg_total_relation_size('budget_totals') / 1048576.0, 1), 'totals', (SELECT count(*) FROM budget_totals),
            'postgresql', current_setting('server_version'));"""))
        result = {"entries": count, **size, "fill_seconds": round(filled, 1), "full_sum": show(full), "totals_read": show(totals),
                  "batch_of_500_with_trigger": show(on), "batch_of_500_without": show(off),
                  "commit": subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True, cwd=ROOT).stdout.strip()}
        target = ROOT / f"docs/benchmarks/data/totals-{count}.json"
        target.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8", newline="\n")
        print(target.read_text(encoding="utf-8"))
    finally:
        subprocess.run(["docker", "rm", "-f", "-v", NAME], capture_output=True)


main()
