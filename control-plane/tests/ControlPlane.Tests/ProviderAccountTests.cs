using System.Globalization;
using System.Net;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using StackExchange.Redis;
using Tollgate.ControlPlane.Data;
using Tollgate.ControlPlane.Snapshots;

namespace Tollgate.ControlPlane.Tests;

/// <summary>Phase 11 Track B: provider accounts, append-only credits, live Redis health, snapshot pause, and atomic rotate.</summary>
public sealed class ProviderAccountTests(PostgresServer server)
{
    private async Task<ControlPlaneApi> NewApiAsync(string redis = "")
    {
        var (app, _) = await server.NewDatabaseAsync($"providers_{Guid.NewGuid():N}");
        return new ControlPlaneApi(app, redis: redis);
    }

    private static async Task<long> PublishRoutingAsync(Client platform, object routing)
    {
        var draft = await platform.GetAsync("/routing/draft");
        var saved = await platform.SendAsync("PUT", "/routing/draft", routing, draft.ETag);
        Assert.True(saved.Status == HttpStatusCode.OK, saved.Text);
        var changes = await platform.GetAsync("/routing/draft/changes");
        var current = changes.Json.GetProperty("current_version").ValueKind == JsonValueKind.Number
            ? changes.Json.GetProperty("current_version").GetInt64()
            : (long?)null;
        var published = await platform.SendAsync("POST", "/routing/draft/publish", new { current_version = current }, changes.ETag);
        Assert.True(published.Status == HttpStatusCode.Created, published.Text);
        return published.Json.GetProperty("version").GetInt64();
    }

    [Fact]
    public async Task Crud_credits_spend_subtraction_and_if_match_work()
    {
        var (app, admin) = await server.NewDatabaseAsync($"prov_crud_{Guid.NewGuid():N}");
        await using var api = new ControlPlaneApi(app);
        var platform = api.As(ControlPlaneApi.Platform);
        var credRef = "openrouter-main-" + Guid.NewGuid().ToString("N")[..6];

        await PublishRoutingAsync(platform, new
        {
            deployments = new[]
            {
                new
                {
                    id = "d_or_1",
                    provider = "openrouter",
                    region = "eu",
                    base_url = "https://openrouter.ai/api/v1",
                    upstream_model = "openai/gpt-4o-mini",
                    credential_ref = credRef,
                    retention = "zero",
                    context_tokens = 128_000,
                    capabilities = new[] { "tools" },
                    headers = new Dictionary<string, string> { ["X-Title"] = "Tollgate" },
                    price = new { input_micro_usd_per_mtok = 100_000, output_micro_usd_per_mtok = 400_000 },
                },
            },
            aliases = new[]
            {
                new
                {
                    name = "chat",
                    strategy = "priority",
                    default_max_output_tokens = 1024,
                    retry_uncertain = false,
                    deployments = new[] { new { id = "d_or_1", priority = 1 } },
                },
            },
        });

        // Initially credential_ref shows up as unlinked.
        var initialOverview = await platform.GetAsync("/providers/overview");
        Assert.Equal(HttpStatusCode.OK, initialOverview.Status);
        Assert.Contains(credRef, initialOverview.Json.GetProperty("unlinked_credential_refs").EnumerateArray().Select(e => e.GetString()));

        // Create account.
        var created = await platform.PostAsync("/providers", new
        {
            name = "OpenRouter Prod",
            provider = "openrouter",
            credential_ref = credRef,
            billing_mode = "tracked_ledger",
            low_balance_threshold_micro_usd = 5_000_000,
        });
        Assert.True(created.Status == HttpStatusCode.Created, created.Text);
        var id = created["id"];
        Assert.StartsWith("pac_", id, StringComparison.Ordinal);

        // Record top_up and adjustment.
        var topUp = await platform.PostAsync($"/providers/{id}/credits", new { entry_type = "top_up", amount_micro_usd = 20_000_000, note = "Invoice 1" });
        Assert.Equal(HttpStatusCode.Created, topUp.Status);
        Assert.StartsWith("pcr_", topUp["id"], StringComparison.Ordinal);
        var adj = await platform.PostAsync($"/providers/{id}/credits", new { entry_type = "adjustment", amount_micro_usd = -2_000_000, note = "Fee" });
        Assert.Equal(HttpStatusCode.Created, adj.Status);

        // Add live usage entry for d_or_1.
        var month = DateTimeOffset.UtcNow.ToString("yyyyMM", CultureInfo.InvariantCulture);
        await Sql.RunAsync(admin, $"""
            SELECT set_config('app.ledger', 'on', false);
            INSERT INTO usage_entries (
                tenant_id, project_id, api_key_id, request_id, attempt_no, kind, sequence, basis, outcome, alias, deployment_id,
                price_version, policy_version, estimated_input_tokens, estimated_output_tokens, input_tokens, output_tokens, cost_micro_usd,
                month, occurred_at, recorded_at)
            VALUES (
                'ten_test', 'prj_test', 'key_test', '{World.Unique("req")}', 1, 'settlement', 0, 'provider_reported', 'completed', 'chat', 'd_or_1',
                1, 1, 100, 50, 120, 80, 3_000_000, '{month}', now(), now());
            """);

        // Overview subtracts live spend: 20M - 2M - 3M = 15M.
        var overview = await platform.GetAsync("/providers/overview");
        Assert.Equal(HttpStatusCode.OK, overview.Status);
        Assert.DoesNotContain(credRef, overview.Json.GetProperty("unlinked_credential_refs").EnumerateArray().Select(e => e.GetString()));
        var acct = overview.Json.GetProperty("accounts").EnumerateArray().Single(a => a.GetProperty("id").GetString() == id);
        Assert.Equal(18_000_000L, acct.GetProperty("funded_micro_usd").GetInt64());
        Assert.Equal(3_000_000L, acct.GetProperty("ledger_spent_micro_usd").GetInt64());
        Assert.Equal(15_000_000L, acct.GetProperty("remaining_micro_usd").GetInt64());
        Assert.Equal(200L, acct.GetProperty("month_tokens").GetInt64());
        Assert.Equal("idle", acct.GetProperty("live_status").GetString());

        // Detail includes append-only history.
        var detail = await platform.GetAsync($"/providers/{id}");
        Assert.Equal(HttpStatusCode.OK, detail.Status);
        Assert.Equal(2, detail.Json.GetProperty("history").GetArrayLength());

        // If-Match protection: missing -> 428, stale -> 412, matching -> 200.
        Assert.Equal(HttpStatusCode.PreconditionRequired, (await platform.PatchAsync($"/providers/{id}", new { name = "Nope" }, null)).Status);
        Assert.Equal(HttpStatusCode.PreconditionFailed, (await platform.PatchAsync($"/providers/{id}", new { name = "Nope" }, "\"99\"")).Status);
        var updated = await platform.PatchAsync($"/providers/{id}", new { name = "OpenRouter Primary" }, detail.ETag);
        Assert.Equal(HttpStatusCode.OK, updated.Status);
        Assert.Equal("OpenRouter Primary", updated["name"]);
        Assert.Equal(3_000_000L, updated.Json.GetProperty("ledger_spent_micro_usd").GetInt64());
        Assert.Equal(15_000_000L, updated.Json.GetProperty("remaining_micro_usd").GetInt64());
        Assert.Equal(1, updated.Json.GetProperty("deployments_count").GetInt32());
        Assert.Equal(200L, updated.Json.GetProperty("month_tokens").GetInt64());
        Assert.Equal("idle", updated.Json.GetProperty("live_status").GetString());

        // External balance sync appends balance_synced and updates remaining for external_synced mode.
        var synced = await platform.PostAsync($"/providers/{id}/balance", new { remaining_micro_usd = 42_000_000, limit_micro_usd = 100_000_000, source = "console" });
        Assert.Equal(HttpStatusCode.OK, synced.Status);
        Assert.Equal(42_000_000L, synced.Json.GetProperty("external_remaining_micro_usd").GetInt64());
        Assert.Equal(3_000_000L, synced.Json.GetProperty("ledger_spent_micro_usd").GetInt64());
        Assert.Equal(15_000_000L, synced.Json.GetProperty("remaining_micro_usd").GetInt64());
        Assert.Equal(1, synced.Json.GetProperty("deployments_count").GetInt32());
        Assert.Equal(200L, synced.Json.GetProperty("month_tokens").GetInt64());
        Assert.Equal("idle", synced.Json.GetProperty("live_status").GetString());
        Assert.Equal(3, (await platform.GetAsync($"/providers/{id}")).Json.GetProperty("history").GetArrayLength());

        // Append-only SQL enforcement: tollgate_app cannot UPDATE or DELETE provider_account_credits.
        await using var conn = new NpgsqlConnection(app);
        await conn.OpenAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await using (var set = new NpgsqlCommand("SELECT set_config('app.platform', 'on', true)", conn, tx))
        {
            await set.ExecuteNonQueryAsync();
        }
        var updErr = await Assert.ThrowsAsync<PostgresException>(async () =>
        {
            await using var cmd = new NpgsqlCommand("UPDATE provider_account_credits SET amount_micro_usd = 0", conn, tx);
            await cmd.ExecuteNonQueryAsync();
        });
        Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, updErr.SqlState);
        await tx.RollbackAsync();

        await using var conn2 = new NpgsqlConnection(app);
        await conn2.OpenAsync();
        await using var tx2 = await conn2.BeginTransactionAsync();
        await using (var set = new NpgsqlCommand("SELECT set_config('app.platform', 'on', true)", conn2, tx2))
        {
            await set.ExecuteNonQueryAsync();
        }
        var delErr = await Assert.ThrowsAsync<PostgresException>(async () =>
        {
            await using var cmd = new NpgsqlCommand("DELETE FROM provider_account_credits", conn2, tx2);
            await cmd.ExecuteNonQueryAsync();
        });
        Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, delErr.SqlState);
        await tx2.RollbackAsync();

        // Audit events exist.
        var audits = (await platform.GetAsync("/audit-events")).Json.GetProperty("items").EnumerateArray()
            .Select(e => e.GetProperty("action").GetString())
            .ToList();
        Assert.Contains("provider_account.created", audits);
        Assert.Contains("provider_account.updated", audits);
        Assert.Contains("provider_account.credit_recorded", audits);
        Assert.Contains("provider_account.balance_synced", audits);
    }

    [Fact]
    public async Task Pausing_account_propagates_enabled_false_into_compiled_snapshot()
    {
        var (app, _) = await server.NewDatabaseAsync($"prov_pause_{Guid.NewGuid():N}");
        await using var api = new ControlPlaneApi(app);
        var platform = api.As(ControlPlaneApi.Platform);

        await PublishRoutingAsync(platform, new
        {
            deployments = new[]
            {
                new
                {
                    id = "d_gem_1",
                    provider = "gemini",
                    region = "us",
                    base_url = "https://generativelanguage.googleapis.com/v1beta",
                    upstream_model = "gemini-2.0-flash",
                    credential_ref = "gemini-main",
                    retention = "zero",
                    context_tokens = 128_000,
                    capabilities = new[] { "tools" },
                    price = new { input_micro_usd_per_mtok = 0, output_micro_usd_per_mtok = 0 },
                },
            },
            aliases = new[]
            {
                new
                {
                    name = "fast",
                    strategy = "static",
                    default_max_output_tokens = 1024,
                    retry_uncertain = false,
                    deployments = new[] { new { id = "d_gem_1", priority = 1 } },
                },
            },
        });

        var created = await platform.PostAsync("/providers", new
        {
            name = "Gemini Free",
            provider = "gemini",
            credential_ref = "gemini-main",
            billing_mode = "free",
        });
        Assert.Equal(HttpStatusCode.Created, created.Status);

        async Task<Snapshot> CompileAsync()
        {
            await using var scope = api.Services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<ControlPlaneDb>();
            return SnapshotCompiler.Compile(await SnapshotReader.ReadAsync(db, CancellationToken.None), DateTimeOffset.UtcNow);
        }

        var before = await CompileAsync();
        Assert.Null(before.Deployments.Single().Enabled);

        var paused = await platform.PatchAsync($"/providers/{created["id"]}", new { enabled = false }, created.ETag);
        Assert.Equal(HttpStatusCode.OK, paused.Status);

        var after = await CompileAsync();
        Assert.True(after.Version > before.Version);
        Assert.False(after.Deployments.Single().Enabled);
    }

    [Fact]
    public async Task Atomic_rotate_publishes_new_policy_version_with_if_match_protection()
    {
        var (app, _) = await server.NewDatabaseAsync($"prov_rot_{Guid.NewGuid():N}");
        await using var api = new ControlPlaneApi(app);
        var platform = api.As(ControlPlaneApi.Platform);

        var initialVersion = await PublishRoutingAsync(platform, new
        {
            deployments = new[]
            {
                new
                {
                    id = "d_1",
                    provider = "openai",
                    region = "eu",
                    base_url = "https://api.openai.com",
                    upstream_model = "gpt-4o-mini",
                    credential_ref = "openai-1",
                    retention = "zero",
                    context_tokens = 128_000,
                    capabilities = new[] { "tools" },
                    price = new { input_micro_usd_per_mtok = 100_000, output_micro_usd_per_mtok = 400_000 },
                },
                new
                {
                    id = "d_2",
                    provider = "openai",
                    region = "us",
                    base_url = "https://api.openai.com",
                    upstream_model = "gpt-4o-mini",
                    credential_ref = "openai-2",
                    retention = "zero",
                    context_tokens = 128_000,
                    capabilities = new[] { "tools" },
                    price = new { input_micro_usd_per_mtok = 100_000, output_micro_usd_per_mtok = 400_000 },
                },
            },
            aliases = new[]
            {
                new
                {
                    name = "chat",
                    strategy = "priority",
                    default_max_output_tokens = 1024,
                    retry_uncertain = false,
                    deployments = new[]
                    {
                        new { id = "d_1", priority = 1 },
                        new { id = "d_2", priority = 2 },
                    },
                },
            },
        });

        var overview = await platform.GetAsync("/providers/overview");
        var draftEtag = overview["draft_etag"];

        // Stale ETag -> 412, missing -> 428.
        Assert.Equal(HttpStatusCode.PreconditionRequired, (await platform.SendAsync("POST", "/providers/rotate",
            new { alias = "chat", priorities = new[] { new { id = "d_1", priority = 2 }, new { id = "d_2", priority = 1 } } })).Status);
        Assert.Equal(HttpStatusCode.PreconditionFailed, (await platform.SendAsync("POST", "/providers/rotate",
            new { alias = "chat", priorities = new[] { new { id = "d_1", priority = 2 }, new { id = "d_2", priority = 1 } } }, "\"999\"")).Status);

        // Swap priorities atomically.
        var rotated = await platform.SendAsync("POST", "/providers/rotate",
            new { alias = "chat", priorities = new[] { new { id = "d_1", priority = 2 }, new { id = "d_2", priority = 1 } } }, draftEtag);
        Assert.True(rotated.Status == HttpStatusCode.Created, rotated.Text);
        Assert.True(rotated.Json.GetProperty("version").GetInt64() > initialVersion);

        var afterOverview = await platform.GetAsync("/providers/overview");
        var deps = afterOverview.Json.GetProperty("aliases")[0].GetProperty("deployments").EnumerateArray().ToList();
        Assert.Equal("d_2", deps[0].GetProperty("id").GetString());
        Assert.Equal("d_1", deps[1].GetProperty("id").GetString());

        // Toggle deployment enabled atomically.
        var toggled = await platform.SendAsync("POST", "/providers/rotate",
            new { deployment_id = "d_1", enabled = false }, afterOverview["draft_etag"]);
        Assert.True(toggled.Status == HttpStatusCode.Created, toggled.Text);
    }

    [Fact]
    public async Task Rotate_rejects_duplicate_priority_ids_and_diverged_draft()
    {
        var (app, _) = await server.NewDatabaseAsync($"prov_rot_err_{Guid.NewGuid():N}");
        await using var api = new ControlPlaneApi(app);
        var platform = api.As(ControlPlaneApi.Platform);

        await PublishRoutingAsync(platform, new
        {
            deployments = new[]
            {
                new
                {
                    id = "d_1",
                    provider = "openai",
                    region = "eu",
                    base_url = "https://api.openai.com",
                    upstream_model = "gpt-4o-mini",
                    credential_ref = "openai-1",
                    retention = "zero",
                    context_tokens = 128_000,
                    capabilities = new[] { "tools" },
                    price = new { input_micro_usd_per_mtok = 100_000, output_micro_usd_per_mtok = 400_000 },
                },
                new
                {
                    id = "d_2",
                    provider = "openai",
                    region = "us",
                    base_url = "https://api.openai.com",
                    upstream_model = "gpt-4o-mini",
                    credential_ref = "openai-2",
                    retention = "zero",
                    context_tokens = 128_000,
                    capabilities = new[] { "tools" },
                    price = new { input_micro_usd_per_mtok = 100_000, output_micro_usd_per_mtok = 400_000 },
                },
            },
            aliases = new[]
            {
                new
                {
                    name = "chat",
                    strategy = "priority",
                    default_max_output_tokens = 1024,
                    retry_uncertain = false,
                    deployments = new[]
                    {
                        new { id = "d_1", priority = 1 },
                        new { id = "d_2", priority = 2 },
                    },
                },
            },
        });

        var overview = await platform.GetAsync("/providers/overview");
        var draftEtag = overview["draft_etag"];

        // Duplicate priority IDs must return 400 ValidationProblem, not 500.
        var dup = await platform.SendAsync("POST", "/providers/rotate",
            new { alias = "chat", priorities = new[] { new { id = "d_1", priority = 1 }, new { id = "d_1", priority = 2 } } }, draftEtag);
        Assert.Equal(HttpStatusCode.BadRequest, dup.Status);

        // Save unrelated draft edit without publishing.
        var draft = await platform.GetAsync("/routing/draft");
        var saved = await platform.SendAsync("PUT", "/routing/draft", new
        {
            deployments = new[]
            {
                new
                {
                    id = "d_1",
                    provider = "openai",
                    region = "eu",
                    base_url = "https://api.openai.com",
                    upstream_model = "gpt-4o-mini",
                    credential_ref = "openai-1",
                    retention = "zero",
                    context_tokens = 128_000,
                    capabilities = new[] { "tools" },
                    price = new { input_micro_usd_per_mtok = 100_000, output_micro_usd_per_mtok = 400_000 },
                },
                new
                {
                    id = "d_2",
                    provider = "openai",
                    region = "us",
                    base_url = "https://api.openai.com",
                    upstream_model = "gpt-4o-mini",
                    credential_ref = "openai-2",
                    retention = "zero",
                    context_tokens = 128_000,
                    capabilities = new[] { "tools" },
                    price = new { input_micro_usd_per_mtok = 100_000, output_micro_usd_per_mtok = 400_000 },
                },
                new
                {
                    id = "d_3",
                    provider = "openai",
                    region = "us",
                    base_url = "https://api.openai.com",
                    upstream_model = "gpt-4o-mini",
                    credential_ref = "openai-3",
                    retention = "zero",
                    context_tokens = 128_000,
                    capabilities = new[] { "tools" },
                    price = new { input_micro_usd_per_mtok = 100_000, output_micro_usd_per_mtok = 400_000 },
                },
            },
            aliases = new[]
            {
                new
                {
                    name = "chat",
                    strategy = "priority",
                    default_max_output_tokens = 1024,
                    retry_uncertain = false,
                    deployments = new[]
                    {
                        new { id = "d_1", priority = 1 },
                        new { id = "d_2", priority = 2 },
                    },
                },
            },
        }, draft.ETag);
        Assert.Equal(HttpStatusCode.OK, saved.Status);

        // Rotate must return 409 Conflict instead of silently publishing unrelated draft edits.
        var diverged = await platform.SendAsync("POST", "/providers/rotate",
            new { alias = "chat", priorities = new[] { new { id = "d_1", priority = 2 }, new { id = "d_2", priority = 1 } } }, saved.ETag);
        Assert.Equal(HttpStatusCode.Conflict, diverged.Status);
    }

    [Fact]
    public void Health_severity_treats_usable_as_healthy()
    {
        Assert.Equal(1, Tollgate.ControlPlane.Providers.ProviderHealthReader.Severity("usable"));
        Assert.Equal(1, Tollgate.ControlPlane.Providers.ProviderHealthReader.Severity("ok"));
        Assert.Equal(1, Tollgate.ControlPlane.Providers.ProviderHealthReader.Severity("healthy"));
        Assert.True(Tollgate.ControlPlane.Providers.ProviderHealthReader.Severity("usable") > Tollgate.ControlPlane.Providers.ProviderHealthReader.Severity("idle"));
    }

    [Fact]
    public async Task Overview_merges_live_redis_health_when_available()
    {
        var redisPort = Environment.GetEnvironmentVariable("TOLLGATE_TEST_REDIS");
        if (string.IsNullOrEmpty(redisPort))
        {
            return;
        }
        await using var api = await NewApiAsync(redisPort);
        var platform = api.As(ControlPlaneApi.Platform);
        await PublishRoutingAsync(platform, new
        {
            deployments = new[]
            {
                new
                {
                    id = "d_redis_1",
                    provider = "openai",
                    region = "eu",
                    base_url = "https://api.openai.com",
                    upstream_model = "gpt-4o-mini",
                    credential_ref = "openai-redis",
                    retention = "zero",
                    context_tokens = 128_000,
                    capabilities = new[] { "tools" },
                    price = new { input_micro_usd_per_mtok = 100_000, output_micro_usd_per_mtok = 400_000 },
                },
            },
            aliases = new[]
            {
                new
                {
                    name = "chat",
                    strategy = "static",
                    default_max_output_tokens = 1024,
                    retry_uncertain = false,
                    deployments = new[] { new { id = "d_redis_1", priority = 1 } },
                },
            },
        });
        var created = await platform.PostAsync("/providers", new
        {
            name = "OpenAI Redis",
            provider = "openai",
            credential_ref = "openai-redis",
            billing_mode = "tracked_ledger",
        });
        Assert.Equal(HttpStatusCode.Created, created.Status);
        var unixNow = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
        await using var mux = await ConnectionMultiplexer.ConnectAsync(redisPort);
        await mux.GetDatabase().HashSetAsync("tollgate:provider_status:d_redis_1",
        [
            new HashEntry("status", "usable"),
            new HashEntry("remaining_requests", "99"),
            new HashEntry("limit_requests", "100"),
            new HashEntry("last_seen_unix", unixNow),
        ]);
        var overview = await platform.GetAsync("/providers/overview");
        Assert.Equal(HttpStatusCode.OK, overview.Status);
        Assert.Equal(1, overview.Json.GetProperty("summary").GetProperty("gateways_reporting").GetInt32());
        Assert.Equal(1, overview.Json.GetProperty("summary").GetProperty("usable_deployments").GetInt32());
        var acct = overview.Json.GetProperty("accounts").EnumerateArray().Single(a => a.GetProperty("id").GetString() == created["id"]);
        Assert.Equal("usable", acct.GetProperty("live_status").GetString());
        Assert.True(acct.GetProperty("last_seen_at").ValueKind == JsonValueKind.String);
    }
}
