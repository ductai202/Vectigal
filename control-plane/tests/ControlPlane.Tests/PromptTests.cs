using System.Data.Common;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;
using Tollgate.ControlPlane.Data;
using Tollgate.ControlPlane.Prompts;
using Tollgate.ControlPlane.Snapshots;

namespace Tollgate.ControlPlane.Tests;

/// <summary>Phase 8c: Prompt Registry templates, storage, rollouts, snapshots, and invariants.</summary>
public sealed class PromptTests(PostgresServer server, RoutingDatabase isolated) : IClassFixture<RoutingDatabase>
{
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
    private static JsonObject TemplateContract() =>
        JsonNode.Parse(File.ReadAllText(Repository.PathTo("contracts/prompts/templates.json")))!.AsObject();

    public static TheoryData<int> ValidTemplateCases =>
        new(Enumerable.Range(0, TemplateContract()["valid"]!.AsArray().Count));

    public static TheoryData<string> InvalidTemplateCases =>
        new(TemplateContract()["invalid"]!.AsArray().Select(n => (string)n!));

    [Theory, MemberData(nameof(ValidTemplateCases))]
    public void Shared_valid_templates_parse_and_render_as_specified(int index)
    {
        var item = TemplateContract()["valid"]!.AsArray()[index]!.AsObject();
        var template = (string)item["template"]!;
        var expectedVariables = item["variables"]!.AsArray().Select(v => (string)v!).ToArray();
        var values = item["values"]!.AsObject().ToDictionary(p => p.Key, p => (string)p.Value!, StringComparer.Ordinal);
        var expectedResult = (string)item["result"]!;

        var parsed = PromptTemplates.Parse(template);
        Assert.True(parsed.IsValid, $"Expected valid template: {template}, error: {parsed.Error}");
        Assert.Equal(expectedVariables, parsed.Variables);
        Assert.Equal(expectedResult, parsed.Render(values));
    }

    [Theory, MemberData(nameof(InvalidTemplateCases))]
    public void Shared_invalid_templates_are_refused(string template)
    {
        var parsed = PromptTemplates.Parse(template);
        Assert.False(parsed.IsValid, $"Expected invalid template to be refused: {template}");
    }

    [Fact]
    public void Version_validation_enforces_message_role_variable_and_byte_limits()
    {
        // Valid multi-message with unique variables in order of first use across messages.
        var ok = PromptTemplates.ValidateMessages([
            new("system", "Hi {{first}} and {{second}}"),
            new("user", "Again {{second}} then {{third}}"),
        ]);
        Assert.Null(ok.Problem);
        Assert.Equal(["first", "second", "third"], ok.Variables);
        Assert.Matches("^[0-9a-f]{64}$", ok.ContentSha256);

        // Empty or >20 messages refused.
        Assert.NotNull(PromptTemplates.ValidateMessages([]).Problem);
        Assert.NotNull(PromptTemplates.ValidateMessages([.. Enumerable.Range(0, 21).Select(_ => new PromptMessage("user", "x"))]).Problem);
        Assert.Null(PromptTemplates.ValidateMessages([.. Enumerable.Range(0, 20).Select(_ => new PromptMessage("user", "x"))]).Problem);

        // Invalid role or empty content refused.
        Assert.NotNull(PromptTemplates.ValidateMessages([new("tool", "x")]).Problem);
        Assert.NotNull(PromptTemplates.ValidateMessages([new("system", "")]).Problem);

        // Exactly 50 unique variables ok; 51 refused.
        var fifty = string.Join(' ', Enumerable.Range(1, 50).Select(i => $"{{{{v_{i}}}}}"));
        Assert.Null(PromptTemplates.ValidateMessages([new("user", fifty)]).Problem);
        var fiftyOne = fifty + " {{v_51}}";
        Assert.NotNull(PromptTemplates.ValidateMessages([new("user", fiftyOne)]).Problem);

        // Exactly 32768 UTF-8 bytes ok; 32769 refused (test with multi-byte UTF-8 'ế' = 3 bytes).
        var exactUtf8 = new string('ế', 10922) + "ab"; // 10922 * 3 + 2 = 32768 bytes
        Assert.Equal(32768, Encoding.UTF8.GetByteCount(exactUtf8));
        Assert.Null(PromptTemplates.ValidateMessages([new("user", exactUtf8)]).Problem);
        Assert.NotNull(PromptTemplates.ValidateMessages([new("user", exactUtf8 + "c")]).Problem);
    }

    [Fact]
    public void Snapshot_bytes_matches_serialized_snapshot_version_for_utf8_emoji_and_markup()
    {
        PromptMessage[] messages =
        [
            new("system", "Xin chào thế giới ế 😀 <script>&\"'"),
            new("user", "Hello {{name}}!"),
        ];
        var serialized = JsonSerializer.Serialize(new SnapshotPromptVersion(42, messages), Snapshot.Json);
        Assert.Contains("ế", serialized, StringComparison.Ordinal);
        Assert.Contains("<script>&", serialized, StringComparison.Ordinal);
        Assert.Equal(Encoding.UTF8.GetByteCount(serialized), PromptTemplates.SnapshotBytes(42, messages));
        Assert.True(PromptTemplates.SnapshotBytes(42, messages) > Encoding.UTF8.GetByteCount(messages[0].Content));
    }

    [Fact]
    public async Task Prompt_tables_have_forced_rls_tenant_isolation_and_compiler_read()
    {
        World a = await World.CreateAsync(server.Api), b = await World.CreateAsync(server.Api);
        var hash = new string('a', 64);
        foreach (var (w, id) in new[] { (a, "prm_rls_a"), (b, "prm_rls_b") })
        {
            await Sql.RunAsync(server.AdminConnection, $$"""
                INSERT INTO prompts (id, tenant_id, project_id, name, description, owner, created_at, updated_at, row_version)
                VALUES ('{{id}}', '{{w.Tenant}}', '{{w.Project}}', 'welcome', '', '', now(), now(), 1);
                INSERT INTO prompt_versions (prompt_id, version, tenant_id, messages, variables, note, content_sha256, snapshot_bytes, author_issuer, author_subject, created_at)
                VALUES ('{{id}}', 1, '{{w.Tenant}}', '[{"role":"user","content":"hi"}]'::jsonb, ARRAY[]::text[], NULL, '{{hash}}', 40, 'i', 's', now());
                INSERT INTO prompt_rollouts (prompt_id, environment, sequence, tenant_id, stable_version, new_version, percent, author_issuer, author_subject, created_at)
                VALUES ('{{id}}', 'production', 1, '{{w.Tenant}}', 1, NULL, NULL, 'i', 's', now());
                """);
        }

        string[] tables = ["prompts", "prompt_versions", "prompt_rollouts"];
        foreach (var table in tables)
        {
            Assert.Equal(0, await AsApp(null, c => Count(c, table)));
            Assert.Equal(1, await AsApp(a.Tenant, c => Count(c, table)));
            Assert.Equal(0, await AsApp(a.Tenant, c => Count(c, $"{table} WHERE tenant_id = '{b.Tenant}'")));
        }

        // Cannot write into another tenant's rows or reference another tenant's project.
        var foreignTenant = await Assert.ThrowsAsync<PostgresException>(() => AsApp(a.Tenant, c => Execute(c, $"""
            INSERT INTO prompts (id, tenant_id, project_id, name, description, owner, created_at, updated_at, row_version)
            VALUES ('prm_bad_1', '{b.Tenant}', '{b.Project}', 'stolen', '', '', now(), now(), 1)
            """)));
        Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, foreignTenant.SqlState);

        var foreignProject = await Assert.ThrowsAsync<PostgresException>(() => AsApp(a.Tenant, c => Execute(c, $"""
            INSERT INTO prompts (id, tenant_id, project_id, name, description, owner, created_at, updated_at, row_version)
            VALUES ('prm_bad_2', '{a.Tenant}', '{b.Project}', 'stolen', '', '', now(), now(), 1)
            """)));
        Assert.Equal(PostgresErrorCodes.ForeignKeyViolation, foreignProject.SqlState);

        // Compiler reads all tenants, but cannot modify.
        await AsApp(null, async c =>
        {
            await Execute(c, "SELECT set_config('app.compiler', 'on', true)");
            foreach (var table in tables)
            {
                Assert.True(await Count(c, $"{table} WHERE tenant_id IN ('{a.Tenant}', '{b.Tenant}')") == 2, table);
            }
            Assert.Equal(0, await Execute(c, $"UPDATE prompts SET description = 'x' WHERE id = 'prm_rls_a'"));
            return 0;
        });
    }

    [Theory]
    [InlineData("UPDATE prompt_versions SET note = 'x'")]
    [InlineData("DELETE FROM prompt_versions")]
    [InlineData("TRUNCATE prompt_versions")]
    [InlineData("UPDATE prompt_rollouts SET percent = 0")]
    [InlineData("DELETE FROM prompt_rollouts")]
    [InlineData("TRUNCATE prompt_rollouts")]
    [InlineData("DELETE FROM prompts")]
    [InlineData("UPDATE prompts SET name = 'other'")]
    [InlineData("UPDATE prompts SET tenant_id = tenant_id")]
    [InlineData("UPDATE prompts SET project_id = project_id")]
    public async Task Published_prompt_versions_and_rollouts_cannot_be_changed_or_deleted_by_app_role(string sql)
    {
        var world = await World.CreateAsync(server.Api);
        var error = await Assert.ThrowsAsync<PostgresException>(() => AsApp(world.Tenant, c => Execute(c, sql)));
        Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, error.SqlState);
    }

    [Fact]
    public async Task Usage_entries_and_policy_counter_enforce_prompt_constraints()
    {
        var bytes = await Sql.ReadAsync(server.AdminConnection, "SELECT prompt_bytes FROM policy_counter WHERE id = 1");
        Assert.Single(bytes);
        var negative = await Assert.ThrowsAsync<PostgresException>(() =>
            Sql.RunAsync(server.AdminConnection, "UPDATE policy_counter SET prompt_bytes = -1 WHERE id = 1"));
        Assert.Equal(PostgresErrorCodes.CheckViolation, negative.SqlState);

        var okReq = World.Unique("req");
        await Sql.RunAsync(server.AdminConnection, $"""
            INSERT INTO usage_entries (tenant_id, project_id, api_key_id, request_id, attempt_no, kind, sequence, basis, outcome, alias, deployment_id, price_version,
                policy_version, estimated_input_tokens, estimated_output_tokens, input_tokens, output_tokens, cost_micro_usd, month, occurred_at, recorded_at, prompt_id, prompt_version)
            VALUES ('t_p', 'p_1', 'k_1', '{okReq}', 1, 'settlement', 0, 'provider_reported', 'completed', 'chat', 'd_1', 1, 1, 10, 10, 10, 10, 5, '202612', now(), now(), 'prm_1', 1)
            """);

        foreach (var (promptId, promptVersion) in new[] { ("'prm_1'", "NULL"), ("NULL", "1"), ("'prm_1'", "0") })
        {
            var req = World.Unique("req");
            var err = await Assert.ThrowsAsync<PostgresException>(() => Sql.RunAsync(server.AdminConnection, $"""
                INSERT INTO usage_entries (tenant_id, project_id, api_key_id, request_id, attempt_no, kind, sequence, basis, outcome, alias, deployment_id, price_version,
                    policy_version, estimated_input_tokens, estimated_output_tokens, input_tokens, output_tokens, cost_micro_usd, month, occurred_at, recorded_at, prompt_id, prompt_version)
                VALUES ('t_p', 'p_1', 'k_1', '{req}', 1, 'settlement', 0, 'provider_reported', 'completed', 'chat', 'd_1', 1, 1, 10, 10, 10, 10, 5, '202612', now(), now(), {promptId}, {promptVersion})
                """));
            Assert.Equal(PostgresErrorCodes.CheckViolation, err.SqlState);
        }
    }

    [Fact]
    public async Task Prompt_crud_pagination_etag_and_200_per_project_limit()
    {
        var world = await World.CreateAsync(server.Api);
        var admin = server.Api.As(world.Admin);
        var viewer = server.Api.As(world.Viewer);
        var promptsPath = world.ProjectPath + "/prompts";

        // Invalid names refused.
        foreach (var bad in new[] { "", "-start", "Upper", "under_score", new string('a', 65) })
        {
            Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync(promptsPath, new { name = bad })).Status);
        }

        var created = await admin.PostAsync(promptsPath, new { name = "support-reply", description = "Helps customers", owner = "support-team" });
        Assert.Equal(HttpStatusCode.Created, created.Status);
        Assert.Equal("\"1\"", created.ETag);
        var promptId = created["id"];
        Assert.StartsWith("prm_", promptId, StringComparison.Ordinal);
        Assert.Equal("support-reply", created["name"]);
        Assert.Equal("Helps customers", created["description"]);
        Assert.Equal("support-team", created["owner"]);
        Assert.Equal(0, created.Json.GetProperty("latest_version").GetInt64());
        Assert.Equal(0, created.Json.GetProperty("tenant_prompt_bytes").GetInt64());
        Assert.Equal(1_048_576, created.Json.GetProperty("tenant_prompt_bytes_limit").GetInt64());
        Assert.Equal(3, created.Json.GetProperty("environments").GetArrayLength());

        // Duplicate name in same project -> 409, same name in another project -> 201.
        Assert.Equal(HttpStatusCode.Conflict, (await admin.PostAsync(promptsPath, new { name = "support-reply" })).Status);
        var secondProject = await admin.PostAsync(world.TenantPath + "/projects", new { name = "Second" });
        Assert.Equal(HttpStatusCode.Created, (await admin.PostAsync($"{world.TenantPath}/projects/{secondProject["id"]}/prompts", new { name = "support-reply" })).Status);

        // Create a second prompt and verify list pagination.
        var second = await admin.PostAsync(promptsPath, new { name = "billing-reply" });
        Assert.Equal(HttpStatusCode.Created, second.Status);
        var page1 = await viewer.GetAsync(promptsPath + "?limit=1");
        Assert.Equal(HttpStatusCode.OK, page1.Status);
        Assert.Single(page1.Json.GetProperty("items").EnumerateArray());
        Assert.Equal(1_048_576, page1.Json.GetProperty("tenant_prompt_bytes_limit").GetInt64());
        var cursor = page1["next_cursor"];
        Assert.NotEmpty(cursor);
        var page2 = await viewer.GetAsync($"{promptsPath}?limit=1&cursor={cursor}");
        Assert.Equal(HttpStatusCode.OK, page2.Status);
        Assert.Single(page2.Json.GetProperty("items").EnumerateArray());
        Assert.Equal(JsonValueKind.Null, page2.Json.GetProperty("next_cursor").ValueKind);

        // GET single + PATCH with ETag (428 / 412 / 200).
        var fetched = await viewer.GetAsync($"{promptsPath}/{promptId}");
        Assert.Equal(HttpStatusCode.OK, fetched.Status);
        Assert.Equal("\"1\"", fetched.ETag);
        Assert.Equal(HttpStatusCode.PreconditionRequired, (await admin.PatchAsync($"{promptsPath}/{promptId}", new { description = "New" }, null)).Status);
        Assert.Equal(HttpStatusCode.PreconditionFailed, (await admin.PatchAsync($"{promptsPath}/{promptId}", new { description = "New" }, "\"99\"")).Status);
        var updated = await admin.PatchAsync($"{promptsPath}/{promptId}", new { description = "Updated", owner = "" }, "\"1\"");
        Assert.Equal(HttpStatusCode.OK, updated.Status);
        Assert.Equal("\"2\"", updated.ETag);
        Assert.Equal("Updated", updated["description"]);
        Assert.Equal("", updated["owner"]);

        // 200 prompts per project cap: seed remaining 198 prompts, verify 201st returns 409.
        await Sql.RunAsync(server.AdminConnection, $"""
            INSERT INTO prompts (id, tenant_id, project_id, name, description, owner, created_at, updated_at, row_version)
            SELECT 'prm_cap_' || i || '_' || replace('{world.Project}', 'prj_', ''), '{world.Tenant}', '{world.Project}', 'p-' || i, '', '', now(), now(), 1
            FROM generate_series(1, 198) i
            """);
        var overCap = await admin.PostAsync(promptsPath, new { name = "over-cap" });
        Assert.Equal(HttpStatusCode.Conflict, overCap.Status);
    }

    [Fact]
    public async Task Prompt_versions_creation_concurrency_256kib_body_and_snapshot_bytes()
    {
        var world = await World.CreateAsync(isolated.Api);
        var admin = isolated.Api.As(world.Admin);
        var viewer = isolated.Api.As(world.Viewer);
        var prompt = await admin.PostAsync(world.ProjectPath + "/prompts", new { name = "versioned" });
        var promptId = prompt["id"];
        var versionsPath = $"{world.ProjectPath}/prompts/{promptId}/versions";

        // Concurrent creates serialize cleanly and assign consecutive versions 1..5.
        var concurrent = await Task.WhenAll(Enumerable.Range(1, 5).Select(i =>
            admin.PostAsync(versionsPath, new { messages = new[] { new { role = "user", content = $"Hello {{{{u_{i}}}}}" } }, note = $"v{i}" })));
        Assert.All(concurrent, r => Assert.Equal(HttpStatusCode.Created, r.Status));
        Assert.Equal([1L, 2L, 3L, 4L, 5L], concurrent.Select(r => r.Json.GetProperty("version").GetInt64()).Order());

        // > 64 KiB JSON request body (JSON-escaped quotes double 32 KiB text to > 64 KiB) succeeds via 256 KiB limit.
        var bigContent = new string('"', 32_768); // 32 KiB UTF-8, serializes to ~65.5 KiB JSON (> Kestrel 64 KiB default)
        var bigReply = await admin.PostAsync(versionsPath, new { messages = new[] { new { role = "system", content = bigContent } }, note = "big" });
        Assert.True(bigReply.Status == HttpStatusCode.Created, bigReply.Text);

        // Version with Vietnamese, emoji, and HTML markup: snapshot_bytes matches exact bytes in compiled snapshot.
        var specialContent = "Xin chào thế giới ế 😀 <script>&\"' {{customer_name}}";
        var special = await admin.PostAsync(versionsPath, new
        {
            messages = new[]
            {
                new { role = "system", content = specialContent },
                new { role = "user", content = "Product: {{product}}" },
            },
            note = "unicode",
        });
        Assert.Equal(HttpStatusCode.Created, special.Status);
        var specialVersion = special.Json.GetProperty("version").GetInt64();
        var recordedBytes = special.Json.GetProperty("snapshot_bytes").GetInt64();
        Assert.Equal(["customer_name", "product"], special.Json.GetProperty("variables").EnumerateArray().Select(e => e.GetString()));

        // List versions newest first + pagination.
        var page = await viewer.GetAsync(versionsPath + "?limit=2");
        Assert.Equal(HttpStatusCode.OK, page.Status);
        Assert.Equal([specialVersion, specialVersion - 1], page.Json.GetProperty("items").EnumerateArray().Select(v => v.GetProperty("version").GetInt64()));
        var next = await viewer.GetAsync($"{versionsPath}?limit=2&cursor={page["next_cursor"]}");
        Assert.Equal([specialVersion - 2, specialVersion - 3], next.Json.GetProperty("items").EnumerateArray().Select(v => v.GetProperty("version").GetInt64()));

        // Get single version includes messages; missing/invalid returns 404.
        var one = await viewer.GetAsync($"{versionsPath}/{specialVersion}");
        Assert.Equal(HttpStatusCode.OK, one.Status);
        Assert.Equal(specialContent, one.Json.GetProperty("messages")[0].GetProperty("content").GetString());
        foreach (var bad in new[] { "0", "999", "abc" })
        {
            Assert.Equal(HttpStatusCode.NotFound, (await viewer.GetAsync($"{versionsPath}/{bad}")).Status);
        }

        // Activate specialVersion in production and verify snapshot_bytes == actual bytes inside compiled snapshot JSON.
        var rolled = await admin.SendAsync("PUT", $"{world.ProjectPath}/prompts/{promptId}/environments/production",
            new { stable_version = specialVersion }, "\"0\"");
        Assert.True(rolled.Status == HttpStatusCode.OK, rolled.Text);

        var snapshotJson = (await isolated.Compile()).ToJson();
        using var doc = JsonDocument.Parse(snapshotJson);
        var promptNode = doc.RootElement.GetProperty("prompts").EnumerateArray().Single(p => p.GetProperty("id").GetString() == promptId);
        var versionRaw = promptNode.GetProperty("versions").EnumerateArray().Single(v => v.GetProperty("version").GetInt64() == specialVersion).GetRawText();
        Assert.Equal(recordedBytes, Encoding.UTF8.GetByteCount(versionRaw));
        Assert.Contains("ế", versionRaw, StringComparison.Ordinal);
        Assert.Contains("<script>&", versionRaw, StringComparison.Ordinal);

        // Clean up active rollout so other isolated tests see 0 bytes.
        var cleared = await admin.SendAsync("PUT", $"{world.ProjectPath}/prompts/{promptId}/environments/production",
            new { stable_version = (long?)null }, rolled.ETag);
        Assert.Equal(HttpStatusCode.OK, cleared.Status);
    }

    [Fact]
    public async Task Rollouts_concurrency_idempotency_rollback_and_history()
    {
        var world = await World.CreateAsync(isolated.Api);
        var admin = isolated.Api.As(world.Admin);
        var viewer = isolated.Api.As(world.Viewer);
        var prompt = await admin.PostAsync(world.ProjectPath + "/prompts", new { name = "rollout-test" });
        var promptPath = $"{world.ProjectPath}/prompts/{prompt["id"]}";
        await admin.PostAsync(promptPath + "/versions", new { messages = new[] { new { role = "system", content = "v1" } } });
        await admin.PostAsync(promptPath + "/versions", new { messages = new[] { new { role = "system", content = "v2" } } });
        var prodPath = promptPath + "/environments/production";

        // Invalid environment -> 404; missing/bad If-Match -> 428/412.
        Assert.Equal(HttpStatusCode.NotFound, (await admin.SendAsync("PUT", promptPath + "/environments/qa", new { stable_version = 1 }, "\"0\"")).Status);
        Assert.Equal(HttpStatusCode.PreconditionRequired, (await admin.SendAsync("PUT", prodPath, new { stable_version = 1 }, null)).Status);
        Assert.Equal(HttpStatusCode.PreconditionFailed, (await admin.SendAsync("PUT", prodPath, new { stable_version = 1 }, "\"5\"")).Status);

        // Invalid rollout bodies -> 400.
        foreach (var bad in new object[]
        {
            new { stable_version = (long?)null, new_version = (long?)1, percent = (int?)10 },
            new { stable_version = (long?)1, new_version = (long?)1, percent = (int?)10 },
            new { stable_version = (long?)1, new_version = (long?)2, percent = (int?)100 },
            new { stable_version = (long?)1, new_version = (long?)2, percent = (int?)-1 },
            new { stable_version = (long?)1, new_version = (long?)2 },
            new { stable_version = (long?)1, percent = (int?)10 },
            new { stable_version = (long?)99 },
            new { stable_version = (long?)1, new_version = (long?)99, percent = (int?)10 },
        })
        {
            Assert.Equal(HttpStatusCode.BadRequest, (await admin.SendAsync("PUT", prodPath, bad, "\"0\"")).Status);
        }

        // Concurrent first rollouts: exactly 1 succeeds, others get 412.
        var race = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ =>
            admin.SendAsync("PUT", prodPath, new { stable_version = 1 }, "\"0\"")));
        Assert.Single(race, r => r.Status == HttpStatusCode.OK);
        Assert.Equal(3, race.Count(r => r.Status == HttpStatusCode.PreconditionFailed));
        var etag = race.Single(r => r.Status == HttpStatusCode.OK).ETag!;
        Assert.Equal("\"1\"", etag);

        // Idempotent same-state PUT changes nothing and does not advance policy.
        var policyBefore = (await isolated.Compile()).Version;
        var same = await admin.SendAsync("PUT", prodPath, new { stable_version = 1 }, etag);
        Assert.Equal(HttpStatusCode.OK, same.Status);
        Assert.Equal(etag, same.ETag);
        Assert.Equal(policyBefore, (await isolated.Compile()).Version);

        // Rollout 10% -> 50% -> rollback to v1 -> verify exact v1 stable (not 10%!).
        var r10 = await admin.SendAsync("PUT", prodPath, new { stable_version = 1, new_version = 2, percent = 10 }, etag);
        Assert.Equal("\"2\"", r10.ETag);
        var r50 = await admin.SendAsync("PUT", prodPath, new { stable_version = 1, new_version = 2, percent = 50 }, r10.ETag);
        Assert.Equal("\"3\"", r50.ETag);
        var rb1 = await admin.SendAsync("PUT", prodPath, new { stable_version = 1 }, r50.ETag);
        Assert.Equal("\"4\"", rb1.ETag);
        Assert.Equal(1, rb1.Json.GetProperty("stable_version").GetInt64());
        Assert.Equal(JsonValueKind.Null, rb1.Json.GetProperty("new_version").ValueKind);

        // Promote v2 -> rollback to v1 -> rollback again (idempotent).
        var promoted = await admin.SendAsync("PUT", prodPath, new { stable_version = 2 }, rb1.ETag);
        var rb2 = await admin.SendAsync("PUT", prodPath, new { stable_version = 1 }, promoted.ETag);
        Assert.Equal("\"6\"", rb2.ETag);
        var rb2Again = await admin.SendAsync("PUT", prodPath, new { stable_version = 1 }, rb2.ETag);
        Assert.Equal("\"6\"", rb2Again.ETag);

        // History is newest sequence first with pagination.
        var history = await viewer.GetAsync(prodPath + "/history?limit=2");
        Assert.Equal(HttpStatusCode.OK, history.Status);
        Assert.Equal([6L, 5L], history.Json.GetProperty("items").EnumerateArray().Select(h => h.GetProperty("sequence").GetInt64()));
        var historyPage2 = await viewer.GetAsync($"{prodPath}/history?limit=2&cursor={history["next_cursor"]}");
        Assert.Equal([4L, 3L], historyPage2.Json.GetProperty("items").EnumerateArray().Select(h => h.GetProperty("sequence").GetInt64()));

        // Clean up active rollout.
        await admin.SendAsync("PUT", prodPath, new { stable_version = (long?)null }, rb2.ETag);
    }

    [Fact]
    public async Task Size_limits_1mib_tenant_16mib_global_dedup_disabled_and_shrink_always_allowed()
    {
        var world = await World.CreateAsync(isolated.Api);
        var admin = isolated.Api.As(world.Admin);
        var platform = isolated.Api.As(ControlPlaneApi.Platform);

        // Create a prompt with a ~32 KiB version filled with multi-byte text (ế, <script>&).
        var p1 = await admin.PostAsync(world.ProjectPath + "/prompts", new { name = "big-1" });
        var p1Path = $"{world.ProjectPath}/prompts/{p1["id"]}";
        var bigText = string.Concat(Enumerable.Repeat("ế<script>&", 2700)); // ~32,400 UTF-8 bytes
        var v1 = await admin.PostAsync(p1Path + "/versions", new { messages = new[] { new { role = "system", content = bigText } } });
        Assert.Equal(HttpStatusCode.Created, v1.Status);
        var v1Bytes = v1.Json.GetProperty("snapshot_bytes").GetInt64();

        // Activating v1 in both staging and production counts v1 ONCE.
        var stg = await admin.SendAsync("PUT", p1Path + "/environments/staging", new { stable_version = 1 }, "\"0\"");
        var prd = await admin.SendAsync("PUT", p1Path + "/environments/production", new { stable_version = 1 }, "\"0\"");
        Assert.Equal(HttpStatusCode.OK, stg.Status);
        Assert.Equal(HttpStatusCode.OK, prd.Status);
        var info = await admin.GetAsync(p1Path);
        Assert.Equal(v1Bytes, info.Json.GetProperty("tenant_prompt_bytes").GetInt64());

        // Disabled project still counts toward tenant_prompt_bytes, but is excluded from snapshot.
        var proj = await admin.GetAsync(world.ProjectPath);
        await admin.PatchAsync(world.ProjectPath, new { status = "disabled" }, proj.ETag);
        Assert.Equal(v1Bytes, (await admin.GetAsync(p1Path)).Json.GetProperty("tenant_prompt_bytes").GetInt64());
        Assert.Null((await isolated.Compile()).Prompts);
        proj = await admin.GetAsync(world.ProjectPath);
        await admin.PatchAsync(world.ProjectPath, new { status = "active" }, proj.ETag);
        Assert.NotNull((await isolated.Compile()).Prompts);

        // Push tenant right up to 1 MiB using additional prompts (fast DB seed for bulk versions/rollouts + real API rollout at boundary).
        var targetSeedBytes = 1_048_576 - v1Bytes - 10;
        var hash = new string('b', 64);
        await Sql.RunAsync(isolated.AdminConnection, $$"""
            INSERT INTO prompts (id, tenant_id, project_id, name, description, owner, created_at, updated_at, row_version)
            VALUES ('prm_fill_tenant', '{{world.Tenant}}', '{{world.Project}}', 'fill-tenant', '', '', now(), now(), 1);
            INSERT INTO prompt_versions (prompt_id, version, tenant_id, messages, variables, note, content_sha256, snapshot_bytes, author_issuer, author_subject, created_at)
            VALUES ('prm_fill_tenant', 1, '{{world.Tenant}}', '[{"role":"user","content":"x"}]'::jsonb, ARRAY[]::text[], NULL, '{{hash}}', {{targetSeedBytes}}, 'i', 's', now());
            INSERT INTO prompt_rollouts (prompt_id, environment, sequence, tenant_id, stable_version, new_version, percent, author_issuer, author_subject, created_at)
            VALUES ('prm_fill_tenant', 'production', 1, '{{world.Tenant}}', 1, NULL, NULL, 'i', 's', now());
            UPDATE policy_counter SET prompt_bytes = prompt_bytes + {{targetSeedBytes}} WHERE id = 1;
            """);

        // Adding another version (> 10 bytes) hits 1 MiB tenant cap -> 409 with numbers.
        var v2 = await admin.PostAsync(p1Path + "/versions", new { messages = new[] { new { role = "system", content = "short" } } });
        Assert.Equal(HttpStatusCode.Created, v2.Status);
        var overTenant = await admin.SendAsync("PUT", p1Path + "/environments/development", new { stable_version = 2 }, "\"0\"");
        Assert.Equal(HttpStatusCode.Conflict, overTenant.Status);
        Assert.Contains("1048576", overTenant.Text, StringComparison.Ordinal);

        // Shrinking / taking out of use is ALWAYS allowed even at cap, and frees bytes!
        var dropFill = await admin.SendAsync("PUT", $"{world.ProjectPath}/prompts/prm_fill_tenant/environments/production",
            new { stable_version = (long?)null }, "\"1\"");
        Assert.True(dropFill.Status == HttpStatusCode.OK, dropFill.Text);
        var nowAllowed = await admin.SendAsync("PUT", p1Path + "/environments/development", new { stable_version = 2 }, "\"0\"");
        Assert.Equal(HttpStatusCode.OK, nowAllowed.Status);

        // Global 16 MiB cap: simulate other tenants holding almost 16 MiB in policy_counter.prompt_bytes.
        var savedGlobal = long.Parse((await Sql.ReadAsync(isolated.AdminConnection, "SELECT prompt_bytes FROM policy_counter WHERE id = 1")).Single(), null);
        await Sql.RunAsync(isolated.AdminConnection, "UPDATE policy_counter SET prompt_bytes = 16777206 WHERE id = 1");
        var v3 = await admin.PostAsync(p1Path + "/versions", new { messages = new[] { new { role = "system", content = "this version is well over ten bytes longer than short" } } });
        var overGlobal = await admin.SendAsync("PUT", p1Path + "/environments/development", new { stable_version = 3 }, nowAllowed.ETag);
        Assert.Equal(HttpStatusCode.Conflict, overGlobal.Status);
        Assert.Contains("16777216", overGlobal.Text, StringComparison.Ordinal);

        // Taking out of use still succeeds even near 16 MiB global cap!
        var shrinkDev = await admin.SendAsync("PUT", p1Path + "/environments/development", new { stable_version = (long?)null }, nowAllowed.ETag);
        Assert.Equal(HttpStatusCode.OK, shrinkDev.Status);

        // Clean up active rollouts and restore counter.
        await admin.SendAsync("PUT", p1Path + "/environments/staging", new { stable_version = (long?)null }, stg.ETag);
        await admin.SendAsync("PUT", p1Path + "/environments/production", new { stable_version = (long?)null }, prd.ETag);
        await Sql.RunAsync(isolated.AdminConnection, $"UPDATE policy_counter SET prompt_bytes = {savedGlobal - v1Bytes - v2.Json.GetProperty("snapshot_bytes").GetInt64()} WHERE id = 1");
        _ = platform;
    }

    [Fact]
    public async Task Audit_events_have_hashes_and_zero_template_text()
    {
        const string canary = "CANARY_SECRET_TEMPLATE_TEXT_999";
        var world = await World.CreateAsync(server.Api);
        var admin = server.Api.As(world.Admin);

        var prompt = await admin.PostAsync(world.ProjectPath + "/prompts", new { name = "audited-prompt" });
        var promptPath = $"{world.ProjectPath}/prompts/{prompt["id"]}";
        var version = await admin.PostAsync(promptPath + "/versions", new
        {
            messages = new[] { new { role = "system", content = $"Secret {canary} {{{{user_name}}}}" } },
            note = "initial",
        });
        var sha = version["content_sha256"];
        var rolled = await admin.SendAsync("PUT", promptPath + "/environments/production", new { stable_version = 1 }, "\"0\"");
        Assert.Equal(HttpStatusCode.OK, rolled.Status);

        var rows = await Sql.ReadAsync(server.AdminConnection,
            $"SELECT action || ' ' || changes::text FROM audit_events WHERE tenant_id = '{world.Tenant}' AND action LIKE 'prompt.%' ORDER BY id");
        Assert.Contains(rows, r => r.StartsWith("prompt.created ", StringComparison.Ordinal));
        Assert.Contains(rows, r => r.StartsWith("prompt.version_created ", StringComparison.Ordinal) && r.Contains(sha, StringComparison.Ordinal));
        Assert.Contains(rows, r => r.StartsWith("prompt.rollout_updated ", StringComparison.Ordinal) && r.Contains(sha, StringComparison.Ordinal));
        Assert.All(rows, r => Assert.DoesNotContain(canary, r, StringComparison.Ordinal));
    }

    [Fact]
    public async Task Compiled_snapshot_omits_prompts_when_unused_and_keeps_key_revocation_on_rollback()
    {
        var world = await World.CreateAsync(isolated.Api);
        var admin = isolated.Api.As(world.Admin);

        // Without active prompts, "prompts" property is omitted completely.
        var emptySnap = await isolated.Compile();
        Assert.Null(emptySnap.Prompts);
        Assert.DoesNotContain("\"prompts\"", emptySnap.ToJson(), StringComparison.Ordinal);

        var prompt = await admin.PostAsync(world.ProjectPath + "/prompts", new { name = "snap-prompt" });
        var promptId = prompt["id"];
        var promptPath = $"{world.ProjectPath}/prompts/{promptId}";
        await admin.PostAsync(promptPath + "/versions", new { messages = new[] { new { role = "system", content = "one" } } });
        await admin.PostAsync(promptPath + "/versions", new { messages = new[] { new { role = "system", content = "two" } } });
        await admin.PostAsync(promptPath + "/versions", new { messages = new[] { new { role = "system", content = "unused-three" } } });

        var r1 = await admin.SendAsync("PUT", promptPath + "/environments/production", new { stable_version = 1, new_version = 2, percent = 20 }, "\"0\"");
        Assert.Equal(HttpStatusCode.OK, r1.Status);

        var withPrompts = await isolated.Compile();
        var compiled = Assert.Single(withPrompts.Prompts!, p => p.Id == promptId);
        Assert.Equal((world.Tenant, world.Project, "snap-prompt"), (compiled.TenantId, compiled.ProjectId, compiled.Name));
        var env = Assert.Single(compiled.Environments);
        Assert.Equal(("production", 1L, 2L, 20), (env.Name, env.StableVersion, env.NewVersion, env.Percent));
        // Only referenced versions (1 and 2, NOT unused 3) are in the snapshot.
        Assert.Equal([1L, 2L], compiled.Versions.Select(v => v.Version));

        // Verify exact JSON shape against contracts/snapshot/snapshot.schema.json (additionalProperties: false).
        using (var doc = JsonDocument.Parse(withPrompts.ToJson()))
        {
            var promptEl = doc.RootElement.GetProperty("prompts").EnumerateArray().Single(p => p.GetProperty("id").GetString() == promptId);
            Assert.Equal(["environments", "id", "name", "project_id", "tenant_id", "versions"],
                promptEl.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
            var envEl = Assert.Single(promptEl.GetProperty("environments").EnumerateArray());
            Assert.Equal(["name", "new_version", "percent", "stable_version"],
                envEl.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
            var verEl = promptEl.GetProperty("versions")[0];
            Assert.Equal(["messages", "version"], verEl.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
            var msgEl = verEl.GetProperty("messages")[0];
            Assert.Equal(["content", "role"], msgEl.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
        }

        // INV-03: Revoke a key, then roll back the prompt -> revoked key stays revoked!
        Assert.Equal(HttpStatusCode.OK, (await admin.PostAsync(world.KeyPath + "/revoke")).Status);
        var rb = await admin.SendAsync("PUT", promptPath + "/environments/production", new { stable_version = 1 }, r1.ETag);
        Assert.Equal(HttpStatusCode.OK, rb.Status);
        var afterRollback = await isolated.Compile();
        Assert.DoesNotContain(afterRollback.Keys, k => k.Id == world.Key);
        var envAfter = Assert.Single(afterRollback.Prompts!.Single(p => p.Id == promptId).Environments);
        Assert.Equal((1L, (long?)null, (int?)null), (envAfter.StableVersion, envAfter.NewVersion, envAfter.Percent));

        // Routing publish + rollback does NOT touch active prompts.
        var platform = isolated.Api.As(ControlPlaneApi.Platform);
        async Task<long> PublishRouting(string deploymentId)
        {
            var draft = await platform.GetAsync("/routing/draft");
            var body = new
            {
                deployments = new[]
                {
                    new
                    {
                        id = deploymentId, provider = "openai", region = "eu", base_url = "https://api.openai.com",
                        upstream_model = "m", credential_ref = "openai", retention = "zero", context_tokens = 1000,
                        capabilities = Array.Empty<string>(),
                        price = new { input_micro_usd_per_mtok = 1, output_micro_usd_per_mtok = 1 },
                    },
                },
                aliases = Array.Empty<object>(),
            };
            Assert.Equal(HttpStatusCode.OK, (await platform.SendAsync("PUT", "/routing/draft", body, draft.ETag)).Status);
            var changes = await platform.GetAsync("/routing/draft/changes");
            var cur = changes.Json.GetProperty("current_version") is { ValueKind: JsonValueKind.Number } v ? (long?)v.GetInt64() : null;
            var pub = await platform.SendAsync("POST", "/routing/draft/publish", new { current_version = cur }, changes.ETag);
            Assert.Equal(HttpStatusCode.Created, pub.Status);
            return pub.Json.GetProperty("version").GetInt64();
        }
        var oldRouting = await PublishRouting("d_prompt_r1");
        var newRouting = await PublishRouting("d_prompt_r2");
        Assert.Equal(HttpStatusCode.Created, (await platform.PostAsync($"/routing/versions/{oldRouting}/rollback", new { current_version = newRouting })).Status);
        var afterRoutingRollback = await isolated.Compile();
        var envStillThere = Assert.Single(afterRoutingRollback.Prompts!.Single(p => p.Id == promptId).Environments);
        Assert.Equal(1L, envStillThere.StableVersion);

        // Taking out of use removes prompt from snapshot.
        await admin.SendAsync("PUT", promptPath + "/environments/production", new { stable_version = (long?)null }, rb.ETag);
        Assert.Null((await isolated.Compile()).Prompts);
    }

    [Fact]
    public async Task Snapshot_reader_loads_only_referenced_prompt_versions_from_postgres()
    {
        var world = await World.CreateAsync(isolated.Api);
        var admin = isolated.Api.As(world.Admin);

        var prompt = await admin.PostAsync(world.ProjectPath + "/prompts", new { name = "only-active-version" });
        var promptId = prompt["id"];
        var promptPath = $"{world.ProjectPath}/prompts/{promptId}";
        await admin.PostAsync(promptPath + "/versions", new { messages = new[] { new { role = "system", content = "historical-v1" } } });
        await admin.PostAsync(promptPath + "/versions", new { messages = new[] { new { role = "system", content = "historical-v2" } } });
        await admin.PostAsync(promptPath + "/versions", new { messages = new[] { new { role = "system", content = "active-v3" } } });

        var rolled = await admin.SendAsync("PUT", promptPath + "/environments/production", new { stable_version = 3 }, "\"0\"");
        Assert.Equal(HttpStatusCode.OK, rolled.Status);

        try
        {
            var counter = new PromptVersionReadCounter();
            await using var db = new ControlPlaneDb(new DbContextOptionsBuilder<ControlPlaneDb>()
                .UseNpgsql(isolated.AppConnection)
                .AddInterceptors(counter)
                .Options);
            var input = await SnapshotReader.ReadAsync(db, CancellationToken.None);

            var version = Assert.Single(input.PromptVersions!);
            Assert.Equal((promptId, 3L), (version.PromptId, version.Version));
            Assert.Equal(1, counter.RowsRead);
        }
        finally
        {
            await admin.SendAsync("PUT", promptPath + "/environments/production", new { stable_version = (long?)null }, rolled.ETag);
        }
    }

    private sealed class PromptVersionReadCounter : DbCommandInterceptor
    {
        public int RowsRead { get; private set; }

        public override InterceptionResult DataReaderDisposing(DbCommand command, DataReaderDisposingEventData eventData, InterceptionResult result)
        {
            if (command.CommandText.Contains("prompt_versions", StringComparison.Ordinal))
            {
                // ReadCount counts DbDataReader.Read/ReadAsync calls: N rows returned plus 1 EOF call returning false.
                RowsRead += Math.Max(0, eventData.ReadCount - 1);
            }
            return result;
        }
    }
}
