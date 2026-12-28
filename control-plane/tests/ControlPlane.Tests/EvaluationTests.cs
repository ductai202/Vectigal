using System.Net;
using System.Text;
using System.Text.Json;
using Npgsql;

namespace Tollgate.ControlPlane.Tests;

/// <summary>Phase 8d: Evaluation storage, validation, live ledger cost lookup, comparison, and invariants.</summary>
public sealed class EvaluationTests(PostgresServer server)
{
    private static readonly string ShaA = new('a', 64);
    private static readonly string ShaB = new('b', 64);

    private async Task<T> AsApp<T>(string? tenant, Func<NpgsqlConnection, Task<T>> work)
    {
        await using var connection = new NpgsqlConnection(server.AppConnection);
        await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        if (tenant is not null)
        {
            await using var set = new NpgsqlCommand("SELECT set_config('app.tenant_id', $1, true)", connection) { Parameters = { new() { Value = tenant } } };
            await set.ExecuteNonQueryAsync();
        }
        var result = await work(connection);
        await transaction.CommitAsync();
        return result;
    }

    private static async Task<long> Count(NpgsqlConnection connection, string table)
    {
        await using var command = new NpgsqlCommand($"SELECT count(*) FROM {table}", connection);
        return (long)(await command.ExecuteScalarAsync())!;
    }

    private static async Task<int> Execute(NpgsqlConnection connection, string sql)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        return await command.ExecuteNonQueryAsync();
    }

    private static object SamplePayload(
        string? sha = null,
        string testSetName = "support-golden",
        string model = "chat",
        string? promptId = "prm_1",
        string? promptEnvironment = "staging",
        int? promptVersion = 2,
        int repeat = 1,
        bool incomplete = false,
        string? stopReason = null,
        object[]? cases = null) => new
        {
            schema_version = 1,
            test_set_name = testSetName,
            test_set_sha256 = sha ?? ShaA,
            model,
            prompt_id = promptId,
            prompt_environment = promptEnvironment,
            prompt_version = promptVersion,
            repeat,
            incomplete,
            stop_reason = stopReason,
            started_at = "2026-12-28T08:00:00Z",
            finished_at = "2026-12-28T08:00:12Z",
            cases = cases ??
            [
                new
                {
                    id = "greeting-1",
                    status = "passed",
                    passed_runs = 1,
                    failed_runs = 0,
                    error_runs = 0,
                    median_latency_ms = 142,
                    runs = new object[]
                    {
                        new
                        {
                            attempt = 1,
                            status = "passed",
                            request_id = "req_eval_1",
                            prompt_version = 2,
                            latency_ms = 142,
                            error_code = (string?)null,
                            checks = new object[]
                            {
                                new { kind = "contains", passed = true, detail = (string?)null },
                            },
                        },
                    },
                },
            ],
        };

    private static object CaseObj(
        string id,
        string status,
        string? requestId,
        int latencyMs = 100,
        string checkKind = "contains",
        bool checkPassed = true,
        string? checkDetail = null,
        string? errorCode = null,
        int? promptVersion = 2) => new
        {
            id,
            status,
            passed_runs = status == "passed" ? 1 : 0,
            failed_runs = status == "failed" ? 1 : 0,
            error_runs = status == "error" ? 1 : 0,
            median_latency_ms = latencyMs,
            runs = new object[]
            {
                new
                {
                    attempt = 1,
                    status,
                    request_id = requestId,
                    prompt_version = promptVersion,
                    latency_ms = latencyMs,
                    error_code = errorCode,
                    checks = status == "error"
                        ? Array.Empty<object>()
                        : new object[] { new { kind = checkKind, passed = checkPassed, detail = checkDetail } },
                },
            },
        };

    [Fact]
    public async Task Upload_list_pagination_filter_get_detail_and_audit_event()
    {
        var world = await World.CreateAsync(server.Api);
        var admin = server.Api.As(world.Admin);
        var viewer = server.Api.As(world.Viewer);
        var path = world.ProjectPath + "/evaluations";

        var req1 = World.Unique("req");
        var req2 = World.Unique("req");
        await Ledger.AddAsync(server.AdminConnection, world.Tenant, req1, 1500, project: world.Project);
        await Ledger.AddAsync(server.AdminConnection, world.Tenant, req2, 2500, project: world.Project);

        var first = await admin.PostAsync(path, SamplePayload(
            sha: ShaA,
            testSetName: "golden-a",
            promptId: "prm_support",
            promptEnvironment: "staging",
            promptVersion: 1,
            cases: [CaseObj("c-1", "passed", req1, latencyMs: 120), CaseObj("c-2", "failed", req2, latencyMs: 280, checkPassed: false, checkDetail: "missing greeting")]));
        Assert.Equal(HttpStatusCode.Created, first.Status);
        var firstId = first["id"];
        Assert.StartsWith("evl_", firstId, StringComparison.Ordinal);
        Assert.Equal("golden-a", first["test_set_name"]);
        Assert.Equal(ShaA, first["test_set_sha256"]);
        Assert.Equal("chat", first["model"]);
        Assert.Equal("prm_support", first["prompt_id"]);
        Assert.Equal("staging", first["prompt_environment"]);
        Assert.Equal(1, first.Json.GetProperty("prompt_version").GetInt32());
        Assert.Equal(2, first.Json.GetProperty("total_cases").GetInt32());
        Assert.Equal(1, first.Json.GetProperty("passed_cases").GetInt32());
        Assert.Equal(1, first.Json.GetProperty("failed_cases").GetInt32());
        Assert.Equal(0, first.Json.GetProperty("error_cases").GetInt32());
        Assert.Equal(2, first.Json.GetProperty("total_requests").GetInt32());
        Assert.Equal(200, first.Json.GetProperty("median_latency_ms").GetInt32());
        Assert.Equal(4000, first.Json.GetProperty("cost_micro_usd").GetInt64());
        Assert.Equal(2, first.Json.GetProperty("cost_requests_found").GetInt32());
        Assert.Equal(world.Admin, first["uploader_subject"]);
        Assert.Equal(ControlPlaneApi.Issuer, first["uploader_issuer"]);
        Assert.Equal(2, first.Json.GetProperty("cases").GetArrayLength());

        // Verify Location header is returned on 201 Created.
        using (var http = server.Api.CreateClient())
        {
            http.DefaultRequestHeaders.Authorization = new("Bearer", ControlPlaneApi.Token(world.Admin));
            using var msg = new HttpRequestMessage(HttpMethod.Post, "/admin/v1" + path)
            {
                Content = new StringContent(JsonSerializer.Serialize(SamplePayload(sha: ShaB, testSetName: "golden-b")), Encoding.UTF8, "application/json"),
            };
            using var raw = await http.SendAsync(msg);
            Assert.Equal(HttpStatusCode.Created, raw.StatusCode);
            var body = JsonDocument.Parse(await raw.Content.ReadAsStringAsync()).RootElement;
            Assert.Equal($"/admin/v1{path}/{body.GetProperty("id").GetString()}", raw.Headers.Location?.ToString());
        }

        // Upload a third run with ShaA so we have 3 runs total and can test newest-first pagination + test_set_sha256 filter.
        var third = await admin.PostAsync(path, SamplePayload(sha: ShaA, testSetName: "golden-a", promptVersion: 2));
        Assert.Equal(HttpStatusCode.Created, third.Status);
        var thirdId = third["id"];

        // Viewer can list newest-first with pagination.
        var page1 = await viewer.GetAsync(path + "?limit=2");
        Assert.Equal(HttpStatusCode.OK, page1.Status);
        var items1 = page1.Json.GetProperty("items");
        Assert.Equal(2, items1.GetArrayLength());
        Assert.Equal(thirdId, items1[0].GetProperty("id").GetString());
        var cursor = page1.Json.GetProperty("next_cursor").GetString();
        Assert.NotNull(cursor);

        var page2 = await viewer.GetAsync($"{path}?limit=2&cursor={cursor}");
        Assert.Equal(HttpStatusCode.OK, page2.Status);
        var items2 = page2.Json.GetProperty("items");
        Assert.Equal(1, items2.GetArrayLength());
        Assert.Equal(firstId, items2[0].GetProperty("id").GetString());
        Assert.Equal(4000, items2[0].GetProperty("cost_micro_usd").GetInt64());
        Assert.Equal(2, items2[0].GetProperty("cost_requests_found").GetInt32());
        Assert.Equal(JsonValueKind.Null, page2.Json.GetProperty("next_cursor").ValueKind);

        // Filter by test_set_sha256.
        var filtered = await viewer.GetAsync($"{path}?test_set_sha256={ShaA}");
        Assert.Equal(HttpStatusCode.OK, filtered.Status);
        var filteredItems = filtered.Json.GetProperty("items");
        Assert.Equal(2, filteredItems.GetArrayLength());
        Assert.Equal(thirdId, filteredItems[0].GetProperty("id").GetString());
        Assert.Equal(firstId, filteredItems[1].GetProperty("id").GetString());

        // Invalid test_set_sha256 filter returns 400.
        Assert.Equal(HttpStatusCode.BadRequest, (await viewer.GetAsync($"{path}?test_set_sha256=not-a-sha")).Status);

        // Viewer can get detail.
        var detail = await viewer.GetAsync($"{path}/{firstId}");
        Assert.Equal(HttpStatusCode.OK, detail.Status);
        Assert.Equal(firstId, detail["id"]);
        Assert.Equal(4000, detail.Json.GetProperty("cost_micro_usd").GetInt64());
        Assert.Equal(2, detail.Json.GetProperty("cases").GetArrayLength());

        // Missing evaluation returns 404.
        Assert.Equal(HttpStatusCode.NotFound, (await viewer.GetAsync($"{path}/evl_missing")).Status);

        // Audit event evaluation.uploaded was recorded with metadata and no question/answer text.
        var audit = await admin.GetAsync(world.TenantPath + "/audit-events");
        Assert.Equal(HttpStatusCode.OK, audit.Status);
        var uploaded = audit.Json.GetProperty("items").EnumerateArray()
            .First(e => e.GetProperty("action").GetString() == "evaluation.uploaded" && e.GetProperty("target").GetString() == firstId);
        var changes = uploaded.GetProperty("changes");
        Assert.Equal(firstId, changes.GetProperty("evaluation_id").GetProperty("to").GetString());
        Assert.Equal("golden-a", changes.GetProperty("test_set_name").GetProperty("to").GetString());
        Assert.Equal(ShaA, changes.GetProperty("test_set_sha256").GetProperty("to").GetString());
        Assert.Equal("chat", changes.GetProperty("model").GetProperty("to").GetString());
        Assert.Equal("prm_support", changes.GetProperty("prompt_id").GetProperty("to").GetString());
        Assert.Equal(1, changes.GetProperty("prompt_version").GetProperty("to").GetInt32());
        Assert.Equal(2, changes.GetProperty("total_cases").GetProperty("to").GetInt32());
        Assert.Equal(1, changes.GetProperty("passed_cases").GetProperty("to").GetInt32());
        Assert.Equal(1, changes.GetProperty("failed_cases").GetProperty("to").GetInt32());
        Assert.Equal(0, changes.GetProperty("error_cases").GetProperty("to").GetInt32());
        Assert.False(changes.GetProperty("incomplete").GetProperty("to").GetBoolean());
    }

    [Fact]
    public async Task Live_ledger_cost_includes_adjustments_and_excludes_other_tenants_and_projects()
    {
        var mine = await World.CreateAsync(server.Api);
        var other = await World.CreateAsync(server.Api);
        var admin = server.Api.As(mine.Admin);
        var secondProject = await admin.PostAsync(mine.TenantPath + "/projects", new { name = "OtherProject" });
        Assert.Equal(HttpStatusCode.Created, secondProject.Status);

        var reqOwn = World.Unique("req");
        var reqOtherProject = World.Unique("req");
        var reqOtherTenant = World.Unique("req");
        var reqMissing = World.Unique("req");

        // Own request: settlement 5000 + adjustment -1200 => live cost 3800.
        await Ledger.AddAsync(server.AdminConnection, mine.Tenant, reqOwn, 5000, project: mine.Project);
        await Ledger.AddAsync(server.AdminConnection, mine.Tenant, reqOwn, -1200, kind: "adjustment", basis: "reconciled", sequence: 2, project: mine.Project);

        // Request in another project of the same tenant: must NOT count!
        await Ledger.AddAsync(server.AdminConnection, mine.Tenant, reqOtherProject, 99999, project: secondProject["id"]);

        // Request in another tenant: must NOT count!
        await Ledger.AddAsync(server.AdminConnection, other.Tenant, reqOtherTenant, 88888, project: other.Project);

        var path = mine.ProjectPath + "/evaluations";
        var uploaded = await admin.PostAsync(path, SamplePayload(
            cases:
            [
                CaseObj("c-own", "passed", reqOwn),
                CaseObj("c-other-proj", "passed", reqOtherProject),
                CaseObj("c-other-ten", "passed", reqOtherTenant),
                CaseObj("c-missing", "passed", reqMissing),
            ]));
        Assert.Equal(HttpStatusCode.Created, uploaded.Status);
        var evalId = uploaded["id"];
        Assert.Equal(3800, uploaded.Json.GetProperty("cost_micro_usd").GetInt64());
        Assert.Equal(1, uploaded.Json.GetProperty("cost_requests_found").GetInt32());
        Assert.Equal(4, uploaded.Json.GetProperty("total_requests").GetInt32());

        // Add another correction later: live read reflects the new total immediately.
        await Ledger.AddAsync(server.AdminConnection, mine.Tenant, reqOwn, 200, kind: "adjustment", basis: "reconciled", sequence: 3, project: mine.Project);

        var detail = await server.Api.As(mine.Viewer).GetAsync($"{path}/{evalId}");
        Assert.Equal(HttpStatusCode.OK, detail.Status);
        Assert.Equal(4000, detail.Json.GetProperty("cost_micro_usd").GetInt64());
        Assert.Equal(1, detail.Json.GetProperty("cost_requests_found").GetInt32());

        var listed = await server.Api.As(mine.Viewer).GetAsync(path);
        Assert.Equal(HttpStatusCode.OK, listed.Status);
        var item = Assert.Single(listed.Json.GetProperty("items").EnumerateArray());
        Assert.Equal(4000, item.GetProperty("cost_micro_usd").GetInt64());
        Assert.Equal(1, item.GetProperty("cost_requests_found").GetInt32());
    }

    [Fact]
    public async Task Compare_orders_worse_then_better_then_errors_apart_with_cost_and_latency_deltas()
    {
        var world = await World.CreateAsync(server.Api);
        var admin = server.Api.As(world.Admin);
        var viewer = server.Api.As(world.Viewer);
        var path = world.ProjectPath + "/evaluations";

        var reqA1 = World.Unique("req");
        var reqA2 = World.Unique("req");
        var reqA3 = World.Unique("req");
        var reqA4 = World.Unique("req");
        var reqA5 = World.Unique("req");
        var reqB1 = World.Unique("req");
        var reqB2 = World.Unique("req");
        var reqB3 = World.Unique("req");
        var reqB4 = World.Unique("req");

        // Baseline total ledger cost: 1000 + 1000 + 1000 + 1000 + 1000 = 5000.
        foreach (var r in new[] { reqA1, reqA2, reqA3, reqA4, reqA5 })
        {
            await Ledger.AddAsync(server.AdminConnection, world.Tenant, r, 1000, project: world.Project);
        }
        // Candidate total ledger cost: 800 + 800 + 800 + 800 = 3200 (reqB5 errored with no ledger entry).
        foreach (var r in new[] { reqB1, reqB2, reqB3, reqB4 })
        {
            await Ledger.AddAsync(server.AdminConnection, world.Tenant, r, 800, project: world.Project);
        }

        // Baseline latencies: [100, 200, 300, 400, 500] -> median 300.
        var baseline = await admin.PostAsync(path, SamplePayload(
            sha: ShaA,
            promptVersion: 7,
            cases:
            [
                CaseObj("stay-pass", "passed", reqA1, latencyMs: 100),
                CaseObj("stay-fail", "failed", reqA2, latencyMs: 200, checkKind: "exact", checkPassed: false),
                CaseObj("got-better", "failed", reqA3, latencyMs: 300, checkKind: "json_schema", checkPassed: false),
                CaseObj("got-worse", "passed", reqA4, latencyMs: 400, checkKind: "not_contains", checkPassed: true),
                CaseObj("had-error", "passed", reqA5, latencyMs: 500),
            ]));
        Assert.Equal(HttpStatusCode.Created, baseline.Status);

        // Candidate latencies: [100, 150, 200, 250, 300] -> median 200.
        var candidate = await admin.PostAsync(path, SamplePayload(
            sha: ShaA,
            promptVersion: 8,
            cases:
            [
                CaseObj("stay-pass", "passed", reqB1, latencyMs: 100, promptVersion: 8),
                CaseObj("stay-fail", "failed", reqB2, latencyMs: 150, checkKind: "exact", checkPassed: false, promptVersion: 8),
                CaseObj("got-better", "passed", reqB3, latencyMs: 200, checkKind: "json_schema", checkPassed: true, promptVersion: 8),
                CaseObj("got-worse", "failed", reqB4, latencyMs: 250, checkKind: "not_contains", checkPassed: false, checkDetail: "forbidden phrase", promptVersion: 8),
                CaseObj("had-error", "error", null, latencyMs: 300, errorCode: "provider_503", promptVersion: 8),
            ]));
        Assert.Equal(HttpStatusCode.Created, candidate.Status);

        var compared = await viewer.GetAsync($"{path}/{baseline["id"]}/compare/{candidate["id"]}");
        Assert.Equal(HttpStatusCode.OK, compared.Status);

        Assert.Equal(ShaA, compared["test_set_sha256"]);
        Assert.Equal(baseline["id"], compared.Json.GetProperty("baseline").GetProperty("id").GetString());
        Assert.Equal(candidate["id"], compared.Json.GetProperty("candidate").GetProperty("id").GetString());
        Assert.Equal(5000, compared.Json.GetProperty("baseline").GetProperty("cost_micro_usd").GetInt64());
        Assert.Equal(3200, compared.Json.GetProperty("candidate").GetProperty("cost_micro_usd").GetInt64());
        Assert.Equal(-1800, compared.Json.GetProperty("cost_delta_micro_usd").GetInt64());
        Assert.Equal(-100, compared.Json.GetProperty("latency_delta_ms").GetInt32());
        Assert.Equal(1, compared.Json.GetProperty("unchanged_passed").GetInt32());
        Assert.Equal(1, compared.Json.GetProperty("unchanged_failed").GetInt32());

        var worse = Assert.Single(compared.Json.GetProperty("worse").EnumerateArray());
        Assert.Equal("got-worse", worse.GetProperty("id").GetString());
        Assert.Equal("worse", worse.GetProperty("category").GetString());
        Assert.Equal("passed", worse.GetProperty("baseline_status").GetString());
        Assert.Equal("failed", worse.GetProperty("candidate_status").GetString());
        Assert.Equal(["not_contains"], worse.GetProperty("candidate_failed_checks").EnumerateArray().Select(e => e.GetString()).ToArray());

        var better = Assert.Single(compared.Json.GetProperty("better").EnumerateArray());
        Assert.Equal("got-better", better.GetProperty("id").GetString());
        Assert.Equal("better", better.GetProperty("category").GetString());
        Assert.Equal("failed", better.GetProperty("baseline_status").GetString());
        Assert.Equal("passed", better.GetProperty("candidate_status").GetString());

        var error = Assert.Single(compared.Json.GetProperty("errors").EnumerateArray());
        Assert.Equal("had-error", error.GetProperty("id").GetString());
        Assert.Equal("error", error.GetProperty("category").GetString());
        Assert.Equal("provider_503", error.GetProperty("candidate_error_code").GetString());

        // changed_cases is ordered: worse first, then better, then errors.
        var ordered = compared.Json.GetProperty("changed_cases").EnumerateArray().Select(c => c.GetProperty("id").GetString()).ToArray();
        Assert.Equal(["got-worse", "got-better", "had-error"], ordered);

        // Comparing two evaluations with different test_set_sha256 returns 409 Conflict.
        var different = await admin.PostAsync(path, SamplePayload(sha: ShaB, testSetName: "other-set"));
        Assert.Equal(HttpStatusCode.Created, different.Status);
        var conflict = await viewer.GetAsync($"{path}/{baseline["id"]}/compare/{different["id"]}");
        Assert.Equal(HttpStatusCode.Conflict, conflict.Status);
    }

    [Fact]
    public async Task Upload_validation_rejects_unknown_fields_oversized_body_and_over_3000_runs()
    {
        var world = await World.CreateAsync(server.Api);
        var admin = server.Api.As(world.Admin);
        var path = world.ProjectPath + "/evaluations";

        // Unknown fields at top level, case level, run level, or check level (e.g. messages, answer, content, prompt) -> 400.
        var withExtraTop = """
            {"schema_version":1,"test_set_name":"s","test_set_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","model":"chat","repeat":1,"incomplete":false,"started_at":"2026-12-28T08:00:00Z","finished_at":"2026-12-28T08:00:01Z","messages":[{"role":"user","content":"secret"}],"cases":[{"id":"c1","status":"passed","passed_runs":1,"failed_runs":0,"error_runs":0,"median_latency_ms":10,"runs":[{"attempt":1,"status":"passed","latency_ms":10,"checks":[]}]}]}
            """;
        var withExtraRun = """
            {"schema_version":1,"test_set_name":"s","test_set_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","model":"chat","repeat":1,"incomplete":false,"started_at":"2026-12-28T08:00:00Z","finished_at":"2026-12-28T08:00:01Z","cases":[{"id":"c1","status":"passed","passed_runs":1,"failed_runs":0,"error_runs":0,"median_latency_ms":10,"runs":[{"attempt":1,"status":"passed","latency_ms":10,"answer":"secret","checks":[]}]}]}
            """;
        var withExtraCase = """
            {"schema_version":1,"test_set_name":"s","test_set_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","model":"chat","repeat":1,"incomplete":false,"started_at":"2026-12-28T08:00:00Z","finished_at":"2026-12-28T08:00:01Z","cases":[{"id":"c1","status":"passed","prompt":"secret","passed_runs":1,"failed_runs":0,"error_runs":0,"median_latency_ms":10,"runs":[{"attempt":1,"status":"passed","latency_ms":10,"checks":[]}]}]}
            """;
        foreach (var badJson in new[] { withExtraTop, withExtraRun, withExtraCase })
        {
            Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync(path, badJson)).Status);
        }

        // Invalid schema_version, sha256, empty cases, duplicate case IDs, invalid check kind, detail > 256, negative latency -> 400.
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync(path, new
        {
            schema_version = 2,
            test_set_name = "s",
            test_set_sha256 = ShaA,
            model = "chat",
            repeat = 1,
            started_at = "2026-12-28T08:00:00Z",
            finished_at = "2026-12-28T08:00:01Z",
            cases = new[] { CaseObj("c1", "passed", null) },
        })).Status);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync(path, SamplePayload(sha: "UPPER" + new string('a', 59)))).Status);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync(path, SamplePayload(cases: []))).Status);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync(path, SamplePayload(cases: [CaseObj("dup", "passed", null), CaseObj("dup", "passed", null)]))).Status);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync(path, SamplePayload(cases: [CaseObj("c1", "passed", null, checkKind: "llm_judge")]))).Status);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync(path, SamplePayload(cases: [CaseObj("c1", "failed", null, checkPassed: false, checkDetail: new string('x', 257))]))).Status);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync(path, SamplePayload(cases: [CaseObj("c1", "failed", null, checkPassed: false, checkDetail: "line1\nline2")]))).Status);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync(path, SamplePayload(cases: [CaseObj("c1", "failed", null, checkPassed: false, checkDetail: "bell\u0007char")]))).Status);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync(path, SamplePayload(cases: [CaseObj("c1", "passed", null, latencyMs: -1)]))).Status);

        // cases.Count * repeat > 3000 -> 400.
        var manyCases = Enumerable.Range(1, 1001).Select(i => CaseObj($"c-{i}", "passed", null)).ToArray();
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync(path, SamplePayload(repeat: 3, cases: manyCases))).Status);

        // Actual total runs > 3000 -> 400.
        var tooManyRuns = new object[]
        {
            new
            {
                id = "c-1",
                status = "passed",
                passed_runs = 3001,
                failed_runs = 0,
                error_runs = 0,
                median_latency_ms = 10,
                runs = Enumerable.Range(1, 3001).Select(i => new { attempt = i, status = "passed", latency_ms = 10, checks = Array.Empty<object>() }).ToArray(),
            },
        };
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync(path, SamplePayload(repeat: 1, cases: tooManyRuns))).Status);

        // Body > 1 MiB (1_048_576 bytes) -> 413 Payload Too Large.
        var hugePadding = new string(' ', 1_048_600);
        var hugeBody = "{\"schema_version\":1" + hugePadding + "}";
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, (await admin.PostAsync(path, hugeBody)).Status);
    }

    [Fact]
    public async Task Upload_accepts_empty_request_id_and_normalizes_to_null()
    {
        var world = await World.CreateAsync(server.Api);
        var admin = server.Api.As(world.Admin);
        var viewer = server.Api.As(world.Viewer);
        var path = world.ProjectPath + "/evaluations";

        var uploaded = await admin.PostAsync(path, SamplePayload(
            cases: [CaseObj("c-err", "error", "", errorCode: "network_error")]));
        Assert.Equal(HttpStatusCode.Created, uploaded.Status);

        var uploadedRun = uploaded.Json.GetProperty("cases")[0].GetProperty("runs")[0];
        Assert.Equal(JsonValueKind.Null, uploadedRun.GetProperty("request_id").ValueKind);

        var detail = await viewer.GetAsync($"{path}/{uploaded["id"]}");
        Assert.Equal(HttpStatusCode.OK, detail.Status);
        var storedRun = detail.Json.GetProperty("cases")[0].GetProperty("runs")[0];
        Assert.Equal(JsonValueKind.Null, storedRun.GetProperty("request_id").ValueKind);
    }

    [Fact]
    public async Task Evaluations_table_has_forced_rls_and_is_append_only_for_app_role()
    {
        World a = await World.CreateAsync(server.Api), b = await World.CreateAsync(server.Api);
        Assert.Equal(HttpStatusCode.Created, (await server.Api.As(a.Admin).PostAsync(a.ProjectPath + "/evaluations", SamplePayload())).Status);
        Assert.Equal(HttpStatusCode.Created, (await server.Api.As(b.Admin).PostAsync(b.ProjectPath + "/evaluations", SamplePayload())).Status);

        // Forced RLS isolates tenants.
        Assert.Equal(0, await AsApp(null, c => Count(c, "evaluations")));
        Assert.Equal(0, await AsApp("", c => Count(c, "evaluations")));
        Assert.Equal(1, await AsApp(a.Tenant, c => Count(c, "evaluations")));
        Assert.Equal(0, await AsApp(a.Tenant, c => Count(c, $"evaluations WHERE tenant_id = '{b.Tenant}'")));

        // Cannot write into another tenant or reference another tenant's project.
        var foreignTenant = await Assert.ThrowsAsync<PostgresException>(() => AsApp(a.Tenant, c => Execute(c, $$"""
            INSERT INTO evaluations (id, tenant_id, project_id, test_set_name, test_set_sha256, model, repeat, incomplete,
                total_cases, passed_cases, failed_cases, error_cases, total_requests, median_latency_ms,
                started_at, finished_at, uploader_issuer, uploader_subject, created_at, results)
            VALUES ('evl_bad_1', '{{b.Tenant}}', '{{b.Project}}', 's', '{{ShaA}}', 'chat', 1, false,
                1, 1, 0, 0, 1, 10, now(), now(), 'i', 's', now(), '{"cases":[]}'::jsonb)
            """)));
        Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, foreignTenant.SqlState);

        var foreignProject = await Assert.ThrowsAsync<PostgresException>(() => AsApp(a.Tenant, c => Execute(c, $$"""
            INSERT INTO evaluations (id, tenant_id, project_id, test_set_name, test_set_sha256, model, repeat, incomplete,
                total_cases, passed_cases, failed_cases, error_cases, total_requests, median_latency_ms,
                started_at, finished_at, uploader_issuer, uploader_subject, created_at, results)
            VALUES ('evl_bad_2', '{{a.Tenant}}', '{{b.Project}}', 's', '{{ShaA}}', 'chat', 1, false,
                1, 1, 0, 0, 1, 10, now(), now(), 'i', 's', now(), '{"cases":[]}'::jsonb)
            """)));
        Assert.Equal(PostgresErrorCodes.ForeignKeyViolation, foreignProject.SqlState);

        // Append-only: tollgate_app cannot UPDATE, DELETE, or TRUNCATE evaluations.
        foreach (var sql in new[]
        {
            "UPDATE evaluations SET model = 'tampered'",
            "DELETE FROM evaluations",
            "TRUNCATE evaluations",
        })
        {
            var error = await Assert.ThrowsAsync<PostgresException>(() => AsApp(a.Tenant, c => Execute(c, sql)));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, error.SqlState);
        }
    }
}
