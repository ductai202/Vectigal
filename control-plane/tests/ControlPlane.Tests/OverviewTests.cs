using System.Net;
using System.Text.Json;

namespace Tollgate.ControlPlane.Tests;

/// <summary>What the console asks first: who am I, and how are my projects doing.</summary>
public sealed class OverviewTests(PostgresServer server)
{
    [Fact]
    public async Task Me_shows_only_my_own_tenants()
    {
        World first = await World.CreateAsync(server.Api), second = await World.CreateAsync(server.Api);
        await server.Api.As(ControlPlaneApi.Platform).PostAsync(second.TenantPath + "/members",
            new { issuer = ControlPlaneApi.Issuer, subject = first.Admin, role = "tenant_viewer" });
        await server.Api.As(ControlPlaneApi.Platform).PostAsync(second.TenantPath + "/members",
            new { issuer = "https://other.test", subject = first.Viewer, role = "tenant_admin" });

        var me = await server.Api.As(first.Admin).GetAsync("/me");
        Assert.Equal((ControlPlaneApi.Issuer, first.Admin, "False"), (me["issuer"], me["subject"], me["platform_administrator"]));
        Assert.Equal(new[] { (first.Tenant, "tenant_admin"), (second.Tenant, "tenant_viewer") }.Order(), Tenants(me).Order());
        // The same subject of another issuer is another person.
        Assert.Equal([(first.Tenant, "tenant_viewer")], Tenants(await server.Api.As(first.Viewer).GetAsync("/me")));
    }

    private static List<(string, string)> Tenants(Reply me) => me.Json.GetProperty("tenants").EnumerateArray()
        .Select(t => (t.GetProperty("id").GetString()!, t.GetProperty("role").GetString()!)).ToList();

    [Fact]
    public async Task A_stranger_sees_only_their_own_subject()
    {
        var stranger = World.Unique("stranger");
        var me = await server.Api.As(stranger).GetAsync("/me");
        Assert.Equal((HttpStatusCode.OK, stranger, 0), (me.Status, me["subject"], Tenants(me).Count));
        Assert.Equal("True", (await server.Api.As(ControlPlaneApi.Platform).GetAsync("/me"))["platform_administrator"]);
    }

    [Fact]
    public async Task The_setting_for_me_opens_nothing_else()
    {
        World mine = await World.CreateAsync(server.Api), other = await World.CreateAsync(server.Api);
        await using var source = Npgsql.NpgsqlDataSource.Create(server.AppConnection);
        await using var connection = await source.OpenConnectionAsync();
        async Task<object?> Scalar(string sql) => await new Npgsql.NpgsqlCommand(sql, connection).ExecuteScalarAsync();
        await Scalar($"SELECT set_config('app.caller_issuer', '{ControlPlaneApi.Issuer}', false), set_config('app.caller_subject', '{mine.Admin}', false)");
        Assert.Equal(mine.Tenant, await Scalar("SELECT string_agg(id, ',') FROM tenants"));
        Assert.Equal(1L, await Scalar("SELECT count(*) FROM memberships"));
        Assert.Equal(0L, await Scalar("SELECT count(*) FROM projects"));
        await using var write = new Npgsql.NpgsqlCommand($"UPDATE memberships SET role = 'tenant_admin'; DELETE FROM memberships", connection);
        Assert.Equal(0, await write.ExecuteNonQueryAsync());
    }

    [Fact]
    public async Task The_overview_adds_up_each_project()
    {
        var world = await World.CreateAsync(server.Api);
        var admin = server.Api.As(world.Admin);
        var empty = await admin.PostAsync(world.TenantPath + "/projects", new { name = "Empty" });
        var gone = await admin.PostAsync(world.ProjectPath + "/keys", new { name = "gone" });
        await admin.PostAsync($"{world.ProjectPath}/keys/{gone["id"]}/revoke");
        await admin.SendAsync("PUT", world.ProjectPath + "/limits", new { monthly_budget_micro_usd = 900 }, "\"0\"");
        var month = DateTime.UtcNow.ToString("yyyyMM", System.Globalization.CultureInfo.InvariantCulture);
        foreach (var (project, cost, when) in new[] { (world.Project, 5, month), (world.Project, 7, month), (world.Project, 100, "202001") })
        {
            await Ledger.AddAsync(server.AdminConnection, world.Tenant, "req_" + Guid.NewGuid().ToString("N"), cost, project: project, month: when);
        }

        var reply = await server.Api.As(world.Viewer).GetAsync(world.TenantPath + "/overview");
        var projects = reply.Json.GetProperty("items").EnumerateArray().ToDictionary(p => p.GetProperty("id").GetString()!);
        Assert.Equal((12L, 900L, 1L), (Number(projects[world.Project], "cost_micro_usd"), Number(projects[world.Project], "monthly_budget_micro_usd"), Number(projects[world.Project], "active_keys")));
        Assert.Equal((0L, null, 0L), (Number(projects[empty["id"]], "cost_micro_usd"), Number(projects[empty["id"]], "monthly_budget_micro_usd"), Number(projects[empty["id"]], "active_keys")));
    }

    private static long? Number(JsonElement item, string name) => item.GetProperty(name) is { ValueKind: JsonValueKind.Number } n ? n.GetInt64() : null;
}
