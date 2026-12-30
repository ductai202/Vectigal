using System.Net;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.Tokens;

namespace Tollgate.ControlPlane.Tests;

/// <summary>INV-01: a caller reaches only what their role in that tenant allows.</summary>
public sealed class AccessTests(PostgresServer server)
{
    private const string T = "/tenants/{tenant}";
    private const string P = T + "/projects/{project}";
    private const string K = P + "/keys/{key}";
    private const string M = P + "/prompts/{prompt}";
    private const string E = P + "/evaluations/{evaluation}";

    private static readonly object EvaluationUpload = new
    {
        schema_version = 1,
        test_set_name = "access-golden",
        test_set_sha256 = new string('a', 64),
        model = "chat",
        repeat = 1,
        incomplete = false,
        started_at = "2026-12-28T08:00:00Z",
        finished_at = "2026-12-28T08:00:01Z",
        cases = new[]
        {
            new
            {
                id = "c1",
                status = "passed",
                passed_runs = 1,
                failed_runs = 0,
                error_runs = 0,
                median_latency_ms = 50,
                runs = new[]
                {
                    new
                    {
                        attempt = 1,
                        status = "passed",
                        latency_ms = 50,
                        checks = new[] { new { kind = "contains", passed = true } },
                    },
                },
            },
        },
    };

    /// <summary>The table of the design. Lowest caller allowed: platform, admin, or viewer.</summary>
    private static readonly Dictionary<string, (string Lowest, object? Body)> Operations = new()
    {
        ["GET /me"] = ("viewer", null),
        ["GET /tenants"] = ("platform", null),
        ["POST /tenants"] = ("platform", new { name = "?", allowed_regions = new[] { "eu" }, allowed_retention = new[] { "zero" } }),
        [$"GET {T}"] = ("viewer", null),
        [$"GET {T}/overview"] = ("viewer", null),
        [$"PATCH {T}"] = ("platform", new { status = "disabled" }),
        [$"GET {T}/members"] = ("admin", null),
        [$"POST {T}/members"] = ("admin", new { issuer = "https://idp.test/realm", subject = "someone", role = "tenant_viewer" }),
        [$"PATCH {T}/members/{{member}}"] = ("admin", new { role = "tenant_admin" }),
        [$"DELETE {T}/members/{{member}}"] = ("admin", null),
        [$"GET {T}/projects"] = ("viewer", null),
        [$"POST {T}/projects"] = ("admin", new { name = "Another" }),
        [$"GET {P}"] = ("viewer", null),
        [$"PATCH {P}"] = ("admin", new { status = "disabled" }),
        [$"GET {P}/keys"] = ("viewer", null),
        [$"POST {P}/keys"] = ("admin", new { name = "another" }),
        [$"POST {K}/rotate"] = ("admin", new { }),
        [$"POST {K}/revoke"] = ("admin", null),
        [$"PATCH {K}"] = ("admin", new { aliases = Array.Empty<string>() }),
        [$"GET {P}/prompts"] = ("viewer", null),
        [$"POST {P}/prompts"] = ("admin", new { name = "another-prompt" }),
        [$"GET {M}"] = ("viewer", null),
        [$"PATCH {M}"] = ("admin", new { description = "Updated" }),
        [$"GET {M}/versions"] = ("viewer", null),
        [$"POST {M}/versions"] = ("admin", new { messages = new[] { new { role = "user", content = "hi" } } }),
        [$"GET {M}/versions/{{version}}"] = ("viewer", null),
        [$"PUT {M}/environments/{{environment}}"] = ("admin", new { stable_version = 1 }),
        [$"GET {M}/environments/{{environment}}/history"] = ("viewer", null),
        [$"GET {P}/evaluations"] = ("viewer", null),
        [$"POST {P}/evaluations"] = ("admin", EvaluationUpload),
        [$"GET {E}"] = ("viewer", null),
        [$"GET {E}/compare/{{other}}"] = ("viewer", null),
        [$"GET {T}/limits"] = ("viewer", null),
        [$"PUT {T}/limits"] = ("platform", new { rpm = 10 }),
        [$"GET {P}/limits"] = ("viewer", null),
        [$"PUT {P}/limits"] = ("admin", new { rpm = 10 }),
        [$"GET {K}/limits"] = ("viewer", null),
        [$"PUT {K}/limits"] = ("admin", new { rpm = 10 }),
        [$"GET {T}/usage"] = ("viewer", null),
        [$"GET {T}/requests/{{request}}"] = ("viewer", null),
        [$"GET {T}/usage/uncertain"] = ("platform", null),
        [$"POST {T}/usage/corrections"] = ("platform", null),
        [$"GET {T}/audit-events"] = ("admin", null),
        ["GET /audit-events"] = ("platform", null),
        ["GET /routing/draft"] = ("platform", null),
        ["PUT /routing/draft"] = ("platform", null),
        ["GET /routing/draft/changes"] = ("platform", null),
        ["POST /routing/draft/publish"] = ("platform", null),
        ["GET /routing/versions"] = ("platform", null),
        ["GET /routing/versions/{version}"] = ("platform", null),
        ["GET /routing/versions/{version}/changes"] = ("platform", null),
        ["POST /routing/versions/{version}/rollback"] = ("platform", null),
        ["GET /providers/overview"] = ("platform", null),
        ["GET /providers/{id}"] = ("platform", null),
        ["POST /providers"] = ("platform", null),
        ["PATCH /providers/{id}"] = ("platform", null),
        ["POST /providers/{id}/credits"] = ("platform", null),
        ["POST /providers/{id}/balance"] = ("platform", null),
        ["POST /providers/rotate"] = ("platform", null),
    };

    public static TheoryData<string> AllOperations => new(Operations.Keys);
    public static TheoryData<string> TenantOperations => new(Operations.Keys.Where(o => o.Contains(T, StringComparison.Ordinal)));

    /// <summary>The routing is shared, so a call needs what is in force at that moment.</summary>
    private async Task<Reply> CallRouting(Client client, string method, string path)
    {
        var platform = server.Api.As(ControlPlaneApi.Platform);
        async Task<Reply> Save() => await platform.SendAsync("PUT", "/routing/draft", RandomRouting(), (await platform.GetAsync("/routing/draft")).ETag);
        async Task<(Reply Seen, object Body)> Look()
        {
            var seen = await platform.GetAsync("/routing/draft/changes");
            return (seen, new { current_version = seen.Json.GetProperty("current_version") });
        }
        async Task<string> Publish()
        {
            await Save();
            var (seen, body) = await Look();
            return (await platform.SendAsync("POST", "/routing/draft/publish", body, seen.ETag))["version"];
        }
        if (path.Contains("{version}", StringComparison.Ordinal))
        {
            path = path.Replace("{version}", await Publish(), StringComparison.Ordinal);
            await Publish(); // a newer one, so there is something to roll back
        }
        if (method == "PUT")
        {
            return await client.SendAsync(method, path, RandomRouting(), (await platform.GetAsync("/routing/draft")).ETag);
        }
        if (method == "POST")
        {
            await Save();
            var (seen, publish) = await Look();
            return await client.SendAsync(method, path, publish, seen.ETag);
        }
        return await client.SendAsync(method, path);
    }

    private async Task<Reply> CallProviders(Client client, string method, string path)
    {
        var platform = server.Api.As(ControlPlaneApi.Platform);
        if (path == "/providers/overview")
        {
            return await client.SendAsync(method, path);
        }
        if (path == "/providers/rotate")
        {
            var depId = "d_" + Guid.NewGuid().ToString("N")[..12];
            var draft = await platform.GetAsync("/routing/draft");
            await platform.SendAsync("PUT", "/routing/draft", new
            {
                deployments = new[]
                {
                    new
                    {
                        id = depId,
                        provider = "openai",
                        region = "eu",
                        base_url = "https://api.openai.com",
                        upstream_model = "m",
                        credential_ref = "openai",
                        retention = "zero",
                        context_tokens = 1000,
                        capabilities = Array.Empty<string>(),
                        price = new { input_micro_usd_per_mtok = 1, output_micro_usd_per_mtok = 1 },
                    },
                },
                aliases = Array.Empty<object>(),
            }, draft.ETag);
            var etag = (await platform.GetAsync("/routing/draft")).ETag;
            var seen = await platform.GetAsync("/routing/draft/changes");
            var published = await platform.SendAsync("POST", "/routing/draft/publish", new { current_version = seen.Json.GetProperty("current_version") }, seen.ETag);
            Assert.True(published.Status == HttpStatusCode.Created, published.Text);
            return await client.SendAsync(method, path, new { deployment_id = depId, enabled = false }, etag);
        }
        if (method == "POST" && path == "/providers")
        {
            return await client.SendAsync(method, path, new
            {
                name = World.Unique("Provider"),
                provider = "openai",
                credential_ref = "cred_" + Guid.NewGuid().ToString("N")[..12],
                billing_mode = "tracked_ledger",
            });
        }
        var created = await platform.PostAsync("/providers", new
        {
            name = World.Unique("Provider"),
            provider = "openai",
            credential_ref = "cred_" + Guid.NewGuid().ToString("N")[..12],
            billing_mode = "tracked_ledger",
        });
        Assert.True(created.Status == HttpStatusCode.Created, created.Text);
        var resolved = path.Replace("{id}", created["id"], StringComparison.Ordinal);
        return (method, path) switch
        {
            ("PATCH", _) => await client.SendAsync(method, resolved, new { name = World.Unique("Updated") }, created.ETag),
            ("POST", var p) when p.EndsWith("/credits", StringComparison.Ordinal) =>
                await client.SendAsync(method, resolved, new { entry_type = "top_up", amount_micro_usd = 1000 }),
            ("POST", var p) when p.EndsWith("/balance", StringComparison.Ordinal) =>
                await client.SendAsync(method, resolved, new { remaining_micro_usd = 1000 }),
            _ => await client.SendAsync(method, resolved),
        };
    }

    private static object RandomRouting() => new
    {
        deployments = new[]
        {
            new
            {
                id = "d_" + Guid.NewGuid().ToString("N"), provider = "openai", region = "eu", base_url = "https://api.openai.com", upstream_model = "m",
                credential_ref = "openai", retention = "zero", context_tokens = 1000, capabilities = Array.Empty<string>(),
                price = new { input_micro_usd_per_mtok = 1, output_micro_usd_per_mtok = 1 },
            },
        },
        aliases = Array.Empty<object>(),
    };

    private async Task<string> CreatePromptAsync(World world)
    {
        var owner = server.Api.As(world.Admin);
        var created = await owner.PostAsync(world.ProjectPath + "/prompts", new { name = "p-" + Guid.NewGuid().ToString("N")[..12] });
        Assert.True(created.Status == HttpStatusCode.Created, created.Text);
        var promptId = created["id"];
        var version = await owner.PostAsync($"{world.ProjectPath}/prompts/{promptId}/versions",
            new { messages = new[] { new { role = "system", content = "hello" } } });
        Assert.True(version.Status == HttpStatusCode.Created, version.Text);
        return promptId;
    }

    private async Task<string> CreateEvaluationAsync(World world)
    {
        var owner = server.Api.As(world.Admin);
        var created = await owner.PostAsync(world.ProjectPath + "/evaluations", EvaluationUpload);
        Assert.True(created.Status == HttpStatusCode.Created, created.Text);
        return created["id"];
    }

    private async Task<Reply> Call(Client client, string operation, World tenant, World? inner = null, string? promptId = null,
        string? evaluationId = null, string? otherEvaluationId = null)
    {
        inner ??= tenant;
        var (method, pattern) = (operation.Split(' ')[0], operation.Split(' ')[1]);
        if (pattern.StartsWith("/routing", StringComparison.Ordinal))
        {
            return await CallRouting(client, method, pattern);
        }
        if (pattern.StartsWith("/providers", StringComparison.Ordinal))
        {
            return await CallProviders(client, method, pattern);
        }
        var path = pattern.Replace("{tenant}", tenant.Tenant, StringComparison.Ordinal)
            .Replace("{project}", inner.Project, StringComparison.Ordinal)
            .Replace("{member}", inner.Member, StringComparison.Ordinal)
            .Replace("{key}", inner.Key, StringComparison.Ordinal);
        if (path.Contains("{prompt}", StringComparison.Ordinal))
        {
            path = path.Replace("{prompt}", promptId ?? await CreatePromptAsync(inner), StringComparison.Ordinal)
                .Replace("{version}", "1", StringComparison.Ordinal)
                .Replace("{environment}", "production", StringComparison.Ordinal);
        }
        if (path.Contains("{evaluation}", StringComparison.Ordinal))
        {
            path = path.Replace("{evaluation}", evaluationId ?? await CreateEvaluationAsync(inner), StringComparison.Ordinal);
        }
        if (path.Contains("{other}", StringComparison.Ordinal))
        {
            path = path.Replace("{other}", otherEvaluationId ?? await CreateEvaluationAsync(inner), StringComparison.Ordinal);
        }
        if (path.Contains("{request}", StringComparison.Ordinal))
        {
            var request = "req_" + Guid.NewGuid().ToString("N");
            await Ledger.AddAsync(server.AdminConnection, inner.Tenant, request, 5);
            path = path.Replace("{request}", request, StringComparison.Ordinal);
        }
        if (operation.EndsWith("/corrections", StringComparison.Ordinal))
        {
            var request = "req_" + Guid.NewGuid().ToString("N");
            await Ledger.AddAsync(server.AdminConnection, inner.Tenant, request, 5);
            return await client.SendAsync(method, path, new { request_id = request, attempt_no = 1, cost_micro_usd = 4, reason = "Invoice" });
        }
        var body = operation == "POST /tenants"
            ? new { name = World.Unique("Tenant"), allowed_regions = new[] { "eu" }, allowed_retention = new[] { "zero" } }
            : Operations[operation].Body;
        return await client.SendAsync(method, path, body, method switch { "PATCH" => "\"1\"", "PUT" => "\"0\"", _ => null });
    }

    [Fact]
    public void Every_endpoint_has_a_case()
    {
        var routes = server.Api.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Where(e => e.RoutePattern.RawText!.StartsWith("/admin", StringComparison.Ordinal))
            .Select(e => $"{e.Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods.Single()} " +
                e.RoutePattern.RawText!["/admin/v1".Length..].TrimEnd('/'));
        Assert.Equal(Operations.Keys.Order(), routes.Order());
    }

    [Theory, MemberData(nameof(AllOperations))]
    public async Task Each_role_can_do_what_the_design_says(string operation)
    {
        string[] order = ["viewer", "admin", "platform"];
        foreach (var caller in order)
        {
            var world = await World.CreateAsync(server.Api);
            var subject = caller switch { "viewer" => world.Viewer, "admin" => world.Admin, _ => ControlPlaneApi.Platform };
            var reply = await Call(server.Api.As(subject), operation, world);
            if (Array.IndexOf(order, caller) >= Array.IndexOf(order, Operations[operation].Lowest))
            {
                Assert.True((int)reply.Status is >= 200 and < 300, $"{caller}: {reply.Status} {reply.Text}");
            }
            else
            {
                Assert.Equal(HttpStatusCode.Forbidden, reply.Status);
            }
        }
    }

    [Theory, MemberData(nameof(TenantOperations))]
    public async Task Another_tenant_looks_like_nothing(string operation)
    {
        World mine = await World.CreateAsync(server.Api), other = await World.CreateAsync(server.Api);
        var otherPrompt = operation.Contains("{prompt}", StringComparison.Ordinal) ? await CreatePromptAsync(other) : null;
        var otherEval = operation.Contains("{evaluation}", StringComparison.Ordinal) ? await CreateEvaluationAsync(other) : null;
        var otherEval2 = operation.Contains("{other}", StringComparison.Ordinal) ? await CreateEvaluationAsync(other) : null;
        var before = await Rows(other);
        var client = server.Api.As(mine.Admin);

        var foreign = await Call(client, operation, other, promptId: otherPrompt, evaluationId: otherEval, otherEvaluationId: otherEval2);
        var missing = await Call(client, operation, other with { Tenant = "ten_missing" }, promptId: otherPrompt, evaluationId: otherEval, otherEvaluationId: otherEval2);
        Assert.Equal(HttpStatusCode.NotFound, foreign.Status);
        Assert.Equal(HttpStatusCode.NotFound, missing.Status);
        Assert.Equal(WithoutTrace(missing.Text), WithoutTrace(foreign.Text));

        if (operation.Split(' ')[1].Count(c => c == '{') > 1)
        {
            // My tenant in the URL, with the other tenant's project, member, key, prompt, or evaluation.
            Assert.Equal(HttpStatusCode.NotFound, (await Call(client, operation, mine, other, promptId: otherPrompt, evaluationId: otherEval, otherEvaluationId: otherEval2)).Status);
            Assert.Equal(HttpStatusCode.NotFound, (await Call(server.Api.As(ControlPlaneApi.Platform), operation, mine, other, promptId: otherPrompt, evaluationId: otherEval, otherEvaluationId: otherEval2)).Status);
        }
        Assert.Equal(before, await Rows(other));
    }

    [Fact]
    public async Task A_key_is_found_only_under_its_own_project()
    {
        var world = await World.CreateAsync(server.Api);
        var admin = server.Api.As(world.Admin);
        var second = await admin.PostAsync(world.TenantPath + "/projects", new { name = "Second" });
        var path = $"{world.TenantPath}/projects/{second["id"]}/keys/{world.Key}";
        Assert.Equal(HttpStatusCode.NotFound, (await admin.PostAsync(path + "/revoke")).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.PostAsync(path + "/rotate", new { })).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync(path + "/limits")).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.SendAsync("PUT", path + "/limits", new { rpm = 1 }, "\"0\"")).Status);
    }

    [Fact]
    public async Task A_prompt_is_found_only_under_its_own_project()
    {
        var world = await World.CreateAsync(server.Api);
        var admin = server.Api.As(world.Admin);
        var created = await admin.PostAsync(world.ProjectPath + "/prompts", new { name = "scoped-prompt" });
        await admin.PostAsync($"{world.ProjectPath}/prompts/{created["id"]}/versions",
            new { messages = new[] { new { role = "system", content = "hi" } } });
        var second = await admin.PostAsync(world.TenantPath + "/projects", new { name = "Second" });
        var wrong = $"{world.TenantPath}/projects/{second["id"]}/prompts/{created["id"]}";
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync(wrong)).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.PatchAsync(wrong, new { description = "x" }, "\"1\"")).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync(wrong + "/versions")).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.PostAsync(wrong + "/versions", new { messages = new[] { new { role = "user", content = "x" } } })).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync(wrong + "/versions/1")).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.SendAsync("PUT", wrong + "/environments/production", new { stable_version = 1 }, "\"0\"")).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync(wrong + "/environments/production/history")).Status);
    }

    [Fact]
    public async Task An_evaluation_is_found_only_under_its_own_project()
    {
        var world = await World.CreateAsync(server.Api);
        var admin = server.Api.As(world.Admin);
        var first = await CreateEvaluationAsync(world);
        var secondEval = await CreateEvaluationAsync(world);
        var secondProject = await admin.PostAsync(world.TenantPath + "/projects", new { name = "Second" });
        var otherProjEval = await admin.PostAsync($"{world.TenantPath}/projects/{secondProject["id"]}/evaluations", EvaluationUpload);
        Assert.Equal(HttpStatusCode.Created, otherProjEval.Status);

        var wrong = $"{world.TenantPath}/projects/{secondProject["id"]}/evaluations/{first}";
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync(wrong)).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync($"{wrong}/compare/{secondEval}")).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync($"{world.ProjectPath}/evaluations/{first}/compare/{otherProjEval["id"]}")).Status);
    }

    [Fact]
    public async Task A_removed_member_loses_access_at_once()
    {
        var world = await World.CreateAsync(server.Api);
        Assert.Equal(HttpStatusCode.OK, (await server.Api.As(world.Viewer).GetAsync(world.TenantPath)).Status);
        await server.Api.As(world.Admin).SendAsync("DELETE", $"{world.TenantPath}/members/{world.Member}");
        Assert.Equal(HttpStatusCode.NotFound, (await server.Api.As(world.Viewer).GetAsync(world.TenantPath)).Status);
    }

    [Fact]
    public async Task The_same_subject_from_another_issuer_is_another_person()
    {
        var world = await World.CreateAsync(server.Api);
        var stranger = World.Unique("person");
        await server.Api.As(world.Admin).PostAsync(world.TenantPath + "/members",
            new { issuer = "https://other.test", subject = stranger, role = "tenant_admin" });
        Assert.Equal(HttpStatusCode.NotFound, (await server.Api.As(stranger).GetAsync(world.TenantPath)).Status);
    }

    [Fact]
    public async Task An_administrator_removed_during_a_request_cannot_finish_it()
    {
        var world = await World.CreateAsync(server.Api);
        await using var other = await OpenTransaction.StartAsync(server.AdminConnection,
            $"DELETE FROM memberships WHERE tenant_id = '{world.Tenant}' AND subject = '{world.Admin}'");
        var call = server.Api.As(world.Admin).PostAsync(world.TenantPath + "/members",
            new { issuer = ControlPlaneApi.Issuer, subject = "accomplice", role = "tenant_admin" });
        await other.CommitAfterAsync(call);
        Assert.Equal(HttpStatusCode.NotFound, (await call).Status);
    }

    [Fact]
    public async Task Two_administrators_who_change_each_other_get_clear_answers()
    {
        for (var round = 0; round < 5; round++)
        {
            var world = await World.CreateAsync(server.Api);
            Client first = server.Api.As(world.Admin), second = server.Api.As(world.Viewer);
            await first.PatchAsync($"{world.TenantPath}/members/{world.Member}", new { role = "tenant_admin" }, "\"1\"");
            var members = (await first.GetAsync(world.TenantPath + "/members")).Json.GetProperty("items").EnumerateArray();
            var firstId = members.Single(m => m.GetProperty("subject").GetString() == world.Admin).GetProperty("id").GetString();
            var replies = await Task.WhenAll(
                first.PatchAsync($"{world.TenantPath}/members/{world.Member}", new { role = "tenant_viewer" }, "\"2\""),
                second.PatchAsync($"{world.TenantPath}/members/{firstId}", new { role = "tenant_viewer" }, "\"1\""));
            Assert.Single(replies, r => r.Status == HttpStatusCode.OK);
            Assert.All(replies, r => Assert.True((int)r.Status < 500, r.Text));
        }
    }

    public static TheoryData<string> BadTokens =>
        ["none at all", "garbage", "wrong issuer", "wrong audience", "wrong key", "expired", "alg none", "other algorithm", "no expiry", "no subject"];

    [Theory, MemberData(nameof(BadTokens))]
    public async Task A_bad_token_gets_401(string kind)
    {
        const string who = ControlPlaneApi.Platform;
        var right = new SymmetricSecurityKey(ControlPlaneApi.SigningKey);
        var token = kind switch
        {
            "none at all" => null,
            "garbage" => "garbage",
            "wrong issuer" => ControlPlaneApi.Token(who, issuer: "https://evil.test"),
            "wrong audience" => ControlPlaneApi.Token(who, audience: "something-else"),
            "wrong key" => ControlPlaneApi.Token(who, credentials: new SigningCredentials(
                new SymmetricSecurityKey(new byte[32]), SecurityAlgorithms.HmacSha256)),
            "expired" => ControlPlaneApi.Token(who, expires: DateTime.UtcNow.AddMinutes(-10)),
            "alg none" => Base64UrlEncoder.Encode("""{"alg":"none","typ":"JWT"}""") + "." +
                ControlPlaneApi.Token(who).Split('.')[1] + ".",
            "other algorithm" => ControlPlaneApi.Token(who, credentials: new SigningCredentials(right, SecurityAlgorithms.HmacSha512)),
            "no expiry" => ControlPlaneApi.Token(who, noExpiry: true),
            _ => ControlPlaneApi.Token(""),
        };
        Assert.Equal(HttpStatusCode.Unauthorized, (await server.Api.WithToken(token).GetAsync("/tenants")).Status);
        Assert.Equal(HttpStatusCode.OK, (await server.Api.As(who).GetAsync("/tenants")).Status);
    }

    private static string WithoutTrace(string text) =>
        System.Text.RegularExpressions.Regex.Replace(text, "\"trace_id\":\"[^\"]*\"", "");

    private async Task<List<string>> Rows(World world)
    {
        var rows = await Sql.ReadAsync(server.AdminConnection, $"SELECT row_to_json(t)::text FROM tenants t WHERE id = '{world.Tenant}'");
        foreach (var table in new[] { "memberships", "projects", "api_keys", "limits", "prompts", "prompt_versions", "prompt_rollouts", "evaluations", "audit_events" })
        {
            rows.AddRange(await Sql.ReadAsync(server.AdminConnection,
                $"SELECT row_to_json(t)::text FROM {table} t WHERE tenant_id = '{world.Tenant}' ORDER BY t::text"));
        }
        return rows;
    }
}
