using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.DependencyInjection;

namespace Tollgate.ControlPlane.Tests;

/// <summary>The application with the console switched on, and an identity provider next to it.</summary>
public sealed class ConsoleApi : IAsyncDisposable
{
    public const string ClientSecret = "client-canary", Address = "https://console.test";
    private readonly WebApplicationFactory<Program> factory;

    public ConsoleApi(ControlPlaneApi inner, IdentityProvider? idp = null, string? files = null)
    {
        Idp = idp ?? new IdentityProvider();
        var secret = Path.GetTempFileName();
        File.WriteAllText(secret, ClientSecret + "\n");
        factory = inner.WithWebHostBuilder(host =>
        {
            host.UseSetting("Console:Authority", IdentityProvider.Issuer);
            host.UseSetting("Console:ClientId", IdentityProvider.Client);
            host.UseSetting("Console:ClientSecretFile", secret);
            host.UseSetting("Console:PublicAddress", Address);
            if (files is not null)
            {
                host.UseWebRoot(files);
            }
            host.ConfigureTestServices(services =>
                services.Configure<OpenIdConnectOptions>("signin", oidc => oidc.BackchannelHttpHandler = Idp));
        });
    }

    public IdentityProvider Idp { get; }

    public Browser Open() => new(factory.CreateClient(new() { BaseAddress = new Uri(Address), AllowAutoRedirect = false }), Idp);

    public ValueTask DisposeAsync() => factory.DisposeAsync();
}

/// <summary>Keeps cookies and follows no redirect by itself. It does not know SameSite, so Playwright tests that.</summary>
public sealed class Browser(HttpClient http, IdentityProvider idp)
{
    public const string Header = "X-Tollgate-Console";

    public async Task<HttpResponseMessage> SendAsync(string method, string path, object? body = null, bool header = true, string? bearer = null, string? cookie = null, string? origin = null)
    {
        using var request = new HttpRequestMessage(new HttpMethod(method), path);
        if (header)
        {
            request.Headers.Add(Header, "1");
        }
        if (bearer is not null)
        {
            request.Headers.Authorization = new("Bearer", bearer);
        }
        if (cookie is not null)
        {
            request.Headers.Add("Cookie", cookie);
        }
        if (origin is not null)
        {
            request.Headers.Add("Origin", origin);
            if (method == "OPTIONS")
            {
                request.Headers.Add("Access-Control-Request-Method", "POST");
                request.Headers.Add("Access-Control-Request-Headers", Header.ToLowerInvariant());
            }
        }
        if (body is not null)
        {
            request.Content = JsonContent.Create(body);
        }
        return await http.SendAsync(request);
    }

    public async Task<HttpResponseMessage> StartAsync(string signin = "/signin") => await SendAsync("GET", signin, header: false);

    public async Task<HttpResponseMessage> SignInAsync(string subject, string signin = "/signin", string fault = "")
    {
        var start = await StartAsync(signin);
        Assert.Equal(HttpStatusCode.Redirect, start.StatusCode);
        return await SendAsync("GET", idp.Approve(start.Headers.Location!, subject, fault), header: false);
    }

    public async Task<HttpStatusCode> StatusAsync(string path = "/admin/v1/me", string method = "GET", bool header = true, string? bearer = null, string? cookie = null) =>
        (await SendAsync(method, path, header: header, bearer: bearer, cookie: cookie)).StatusCode;

    public async Task<JsonElement> MeAsync() => await (await SendAsync("GET", "/admin/v1/me")).Content.ReadFromJsonAsync<JsonElement>();

    public static string? SessionCookie(HttpResponseMessage response) => response.Headers.TryGetValues("Set-Cookie", out var all)
        ? all.SingleOrDefault(c => c.StartsWith("__Host-tollgate=", StringComparison.Ordinal))
        : null;
}

/// <summary>INV-16, and the sessions of the console.</summary>
public sealed class SessionTests(PostgresServer server)
{
    private ConsoleApi Console(IdentityProvider? idp = null) => new(server.Api, idp);

    private static string Hash(string cookie) => Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(
        System.Text.Encoding.ASCII.GetBytes(cookie.Split('=', 2)[1].Split(';')[0])));

    private Task<int> Change(string subject, string set) => Sql.RunAsync(server.AdminConnection, $"UPDATE sessions SET {set} WHERE subject = '{subject}'");
    private async Task<int> Count(string subject) => (await Sql.ReadAsync(server.AdminConnection, $"SELECT id_sha256 FROM sessions WHERE subject = '{subject}'")).Count;

    [Fact]
    public async Task A_person_signs_in_and_works_with_a_cookie()
    {
        await using var api = Console();
        var (world, browser) = (await World.CreateAsync(server.Api), api.Open());
        var back = await browser.SignInAsync(world.Admin, "/signin?return=/tenants/x");
        Assert.Equal("/tenants/x", back.Headers.Location!.ToString());

        var cookie = Browser.SessionCookie(back)!;
        var parts = cookie.Split("; ").Skip(1).Select(p => p.ToLowerInvariant()).Order();
        Assert.Equal(["httponly", "path=/", "samesite=strict", "secure"], parts);

        var me = await browser.MeAsync();
        Assert.Equal(("Lan Nguyen", world.Admin), (me.GetProperty("name").GetString(), me.GetProperty("subject").GetString()));
        var made = await browser.SendAsync("POST", $"/admin/v1{world.TenantPath}/projects", new { name = "From the console" });
        Assert.Equal(HttpStatusCode.Created, made.StatusCode);
        Assert.Contains(world.Admin, await Sql.ReadAsync(server.AdminConnection,
            $"SELECT actor_subject FROM audit_events WHERE tenant_id = '{world.Tenant}' AND action = 'project.created'"));
    }

    [Fact]
    public async Task A_signed_in_administrator_can_upload_and_read_evaluations_only_with_the_header()
    {
        await using var api = Console();
        var (world, browser) = (await World.CreateAsync(server.Api), api.Open());
        await browser.SignInAsync(world.Admin);
        var path = $"/admin/v1{world.ProjectPath}/evaluations";
        var payload = new
        {
            schema_version = 1,
            test_set_name = "cookie-golden",
            test_set_sha256 = new string('c', 64),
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
                    median_latency_ms = 42,
                    runs = new[] { new { attempt = 1, status = "passed", latency_ms = 42, checks = Array.Empty<object>() } },
                },
            },
        };

        Assert.Equal(HttpStatusCode.Unauthorized, (await browser.SendAsync("POST", path, payload, header: false)).StatusCode);
        var created = await browser.SendAsync("POST", path, payload);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var id = (await created.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;

        Assert.Equal(HttpStatusCode.Unauthorized, (await browser.SendAsync("GET", $"{path}/{id}", header: false)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await browser.SendAsync("GET", $"{path}/{id}")).StatusCode);
    }

    [Fact]
    public async Task The_database_holds_only_a_hash()
    {
        await using var api = Console();
        var subject = World.Unique("person");
        var cookie = Browser.SessionCookie(await api.Open().SignInAsync(subject))!;
        var stored = Assert.Single(await Sql.ReadAsync(server.AdminConnection, $"SELECT id_sha256 FROM sessions WHERE subject = '{subject}'"));
        Assert.Equal(Hash(cookie), stored);
        Assert.Equal(HttpStatusCode.Unauthorized, await api.Open().StatusAsync(cookie: "__Host-tollgate=" + stored));
        Assert.Equal(HttpStatusCode.OK, await api.Open().StatusAsync(cookie: cookie.Split(';')[0]));
    }

    [Theory]
    [InlineData("GET", "/admin/v1/me")]
    [InlineData("POST", "/admin/v1/tenants")]
    [InlineData("PUT", "/admin/v1/routing/draft")]
    [InlineData("PATCH", "/admin/v1/tenants/ten_x")]
    [InlineData("DELETE", "/admin/v1/tenants/ten_x/members/mem_x")]
    [InlineData("POST", "/admin/v1/tenants/ten_x/projects/prj_x/evaluations")]
    [InlineData("GET", "/admin/v1/tenants/ten_x/projects/prj_x/evaluations")]
    [InlineData("GET", "/admin/v1/providers/overview")]
    [InlineData("POST", "/admin/v1/providers")]
    [InlineData("POST", "/signout")]
    public async Task The_cookie_counts_only_with_the_header(string method, string path)
    {
        await using var api = Console();
        var browser = api.Open();
        await browser.SignInAsync(ControlPlaneApi.Platform);
        Assert.Equal(HttpStatusCode.Unauthorized, await browser.StatusAsync(path, method, header: false));
        Assert.Equal(HttpStatusCode.OK, await browser.StatusAsync());
        Assert.NotEqual(HttpStatusCode.Unauthorized, await browser.StatusAsync(path, method));
    }

    [Fact]
    public async Task A_token_is_judged_alone()
    {
        await using var api = Console();
        var browser = api.Open();
        await browser.SignInAsync(ControlPlaneApi.Platform);
        Assert.Equal(HttpStatusCode.Unauthorized, await browser.StatusAsync(bearer: "garbage"));
        Assert.Equal(HttpStatusCode.OK, await browser.StatusAsync("/admin/v1/tenants"));
        Assert.Equal(HttpStatusCode.Forbidden, await browser.StatusAsync("/admin/v1/tenants", bearer: ControlPlaneApi.Token("someone")));
    }

    [Theory]
    [InlineData("last_seen_at = now() - interval '31 minutes'", HttpStatusCode.Unauthorized)]
    [InlineData("last_seen_at = now() - interval '29 minutes'", HttpStatusCode.OK)]
    [InlineData("created_at = now() - interval '481 minutes'", HttpStatusCode.Unauthorized)]
    [InlineData("created_at = now() - interval '479 minutes'", HttpStatusCode.OK)]
    public async Task A_session_ends_by_itself(string change, HttpStatusCode expected)
    {
        await using var api = Console();
        var (subject, browser) = (World.Unique("person"), api.Open());
        await browser.SignInAsync(subject);
        await Change(subject, change);
        Assert.Equal(expected, await browser.StatusAsync());
    }

    [Fact]
    public async Task Work_keeps_a_session_open_and_writes_at_most_once_a_minute()
    {
        await using var api = Console();
        var (subject, browser) = (World.Unique("person"), api.Open());
        await browser.SignInAsync(subject);
        async Task<string> Seen(string ago)
        {
            await Change(subject, $"last_seen_at = now() - interval '{ago}'");
            await browser.StatusAsync();
            return (await Sql.ReadAsync(server.AdminConnection, $"SELECT now() - last_seen_at < interval '10 seconds' FROM sessions WHERE subject = '{subject}'")).Single();
        }
        Assert.Equal("False", await Seen("40 seconds"));
        Assert.Equal("True", await Seen("70 seconds"));
    }

    [Fact]
    public async Task Signing_out_ends_only_this_session()
    {
        await using var api = Console();
        var subject = World.Unique("person");
        Browser first = api.Open(), second = api.Open();
        var cookie = Browser.SessionCookie(await first.SignInAsync(subject))!.Split(';')[0];
        await second.SignInAsync(subject);
        var reply = await first.SendAsync("POST", "/signout");
        Assert.Equal(HttpStatusCode.NoContent, reply.StatusCode);
        Assert.Contains("expires=Thu, 01 Jan 1970", Browser.SessionCookie(reply), StringComparison.Ordinal);
        Assert.Equal(HttpStatusCode.Unauthorized, await api.Open().StatusAsync(cookie: cookie));
        Assert.Equal(HttpStatusCode.OK, await second.StatusAsync());
        Assert.Equal(1, await Count(subject));
    }

    [Theory]
    [InlineData("state"), InlineData("nonce"), InlineData("signature"), InlineData("issuer"), InlineData("audience"), InlineData("expired"), InlineData("subject")]
    public async Task A_wrong_answer_of_the_identity_provider_opens_no_session(string fault)
    {
        await using var api = Console();
        var (subject, browser) = (World.Unique("person"), api.Open());
        var back = await browser.SignInAsync(subject, fault: fault);
        Assert.Equal("/?signin=failed", back.Headers.Location?.ToString());
        Assert.Null(Browser.SessionCookie(back));
        Assert.Equal(0, await Count(subject));
    }

    [Fact]
    public async Task A_code_that_belongs_to_another_browser_opens_no_session()
    {
        await using var api = Console();
        Browser attacker = api.Open(), victim = api.Open();
        var subject = World.Unique("person");
        var link = api.Idp.Approve((await attacker.StartAsync()).Headers.Location!, subject);
        var back = await victim.SendAsync("GET", link, header: false);
        Assert.Equal("/?signin=failed", back.Headers.Location?.ToString());
        Assert.Equal(0, await Count(subject));
    }

    [Theory]
    [InlineData("//evil.example"), InlineData("/\\evil.example"), InlineData("https://evil.example"), InlineData("\\\\evil.example")]
    [InlineData("javascript:alert(1)"), InlineData("/\t/evil.example"), InlineData("evil"), InlineData("")]
    public async Task Signing_in_never_leads_to_another_site(string address)
    {
        await using var api = Console();
        var back = await api.Open().SignInAsync(World.Unique("person"), "/signin?return=" + Uri.EscapeDataString(address));
        Assert.Equal("/", back.Headers.Location?.ToString());
    }

    [Fact]
    public async Task Without_the_identity_provider_open_sessions_go_on()
    {
        await using var api = Console();
        var browser = api.Open();
        await browser.SignInAsync(ControlPlaneApi.Platform);
        api.Idp.Down = true;
        Assert.Equal(HttpStatusCode.OK, await browser.StatusAsync());

        await using var second = Console(api.Idp); // it has not read the settings of the provider yet
        var start = await second.Open().StartAsync();
        Assert.Equal("/?signin=unavailable", start.Headers.Location?.ToString());
    }

    [Fact]
    public async Task Two_control_planes_share_sessions_and_unfinished_sign_ins()
    {
        var idp = new IdentityProvider();
        await using var first = Console(idp);
        await using var second = Console(idp);
        var (browser, subject) = (first.Open(), World.Unique("person"));
        var start = await browser.StartAsync();
        var cookies = string.Join("; ", start.Headers.GetValues("Set-Cookie").Select(c => c.Split(';')[0]));
        Assert.All(start.Headers.GetValues("Set-Cookie"), c => Assert.Contains("samesite=lax", c, StringComparison.Ordinal));
        var back = await second.Open().SendAsync("GET", idp.Approve(start.Headers.Location!, subject), header: false, cookie: cookies);
        var session = Browser.SessionCookie(back)!.Split(';')[0];
        Assert.Equal(HttpStatusCode.OK, await first.Open().StatusAsync(cookie: session));
    }

    /// <summary>A browser first asks if a foreign page may send the header. Without a permission in the answer, it does not.</summary>
    [Theory]
    [InlineData("OPTIONS")]
    [InlineData("GET")]
    public async Task No_other_site_gets_permission_to_call(string method)
    {
        await using var api = Console();
        var browser = api.Open();
        await browser.SignInAsync(World.Unique("person"));
        var answer = await browser.SendAsync(method, "/admin/v1/me", origin: "https://evil.example");
        Assert.DoesNotContain(answer.Headers, h => h.Key.StartsWith("Access-Control-Allow", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public async Task The_application_cannot_read_the_sessions_of_others()
    {
        await using var api = Console();
        var (subject, old) = (World.Unique("person"), World.Unique("person"));
        await api.Open().SignInAsync(subject);
        await api.Open().SignInAsync(old);
        await Change(old, "last_seen_at = now() - interval '1 hour'");
        Assert.Empty(await Sql.ReadAsync(server.AppConnection, "SELECT id_sha256 FROM sessions"));
        // This is the statement of the hourly job. Only sessions that are over disappear.
        await Sql.RunAsync(server.AppConnection, "DELETE FROM sessions");
        Assert.Equal((1, 0), (await Count(subject), await Count(old)));
    }

    [Fact]
    public async Task Nothing_secret_is_in_the_logs()
    {
        var inner = new ControlPlaneApi(server.AppConnection, captureLogs: true);
        await using var api = new ConsoleApi(inner);
        var browser = api.Open();
        var cookie = Browser.SessionCookie(await browser.SignInAsync(ControlPlaneApi.Platform))!;
        await browser.SignInAsync(ControlPlaneApi.Platform, fault: "nonce");
        await browser.StatusAsync();
        var logs = string.Join('\n', inner.Logs);
        Assert.NotEmpty(logs);
        foreach (var secret in new[] { cookie.Split('=', 2)[1].Split(';')[0], ConsoleApi.ClientSecret, "token-canary" })
        {
            Assert.DoesNotContain(secret, logs, StringComparison.Ordinal);
        }
        await inner.DisposeAsync();
    }

    [Fact]
    public async Task Without_a_database_a_session_gets_503()
    {
        await using var api = new ConsoleApi(new ControlPlaneApi("Host=127.0.0.1;Port=1;Username=x;Password=x;Database=x;Timeout=2"));
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await api.Open().StatusAsync(cookie: "__Host-tollgate=abc"));
    }

    [Fact]
    public async Task Without_its_settings_there_is_no_console()
    {
        using var http = server.Api.CreateClient(new() { AllowAutoRedirect = false });
        foreach (var path in new[] { "/", "/signin", "/signin/callback", "/tenants/x" })
        {
            Assert.Equal(HttpStatusCode.Unauthorized, (await http.GetAsync(path)).StatusCode);
        }
    }

    [Fact]
    public async Task The_page_is_the_same_for_every_screen_and_runs_only_its_own_scripts()
    {
        var files = Directory.CreateTempSubdirectory().FullName;
        await File.WriteAllTextAsync(Path.Combine(files, "index.html"), "<title>Console</title>");
        await File.WriteAllTextAsync(Path.Combine(files, "main-ABCDEF12.js"), "1");
        await using var api = new ConsoleApi(server.Api, files: files);
        var browser = api.Open();
        foreach (var path in new[]
        {
            "/",
            "/tenants/ten_1/projects",
            "/tenants/ten_1/projects/prj_1/prompts",
            "/tenants/ten_1/projects/prj_1/prompts/prm_1",
            "/tenants/ten_1/projects/prj_1/prompts/prm_1/versions/new",
            "/tenants/ten_1/projects/prj_1/evaluations",
            "/tenants/ten_1/projects/prj_1/evaluations/evl_1",
            "/tenants/ten_1/projects/prj_1/evaluations/evl_1/compare/evl_2",
            "/routing",
            "/providers",
            "/audit",
        })
        {
            var page = await browser.SendAsync("GET", path, header: false);
            Assert.Equal((HttpStatusCode.OK, "<title>Console</title>"), (page.StatusCode, await page.Content.ReadAsStringAsync()));
            var policy = page.Headers.GetValues("Content-Security-Policy").Single();
            Assert.Contains("default-src 'none'; script-src 'self'; style-src 'self';", policy, StringComparison.Ordinal);
            Assert.Contains("frame-ancestors 'none'", policy, StringComparison.Ordinal);
            Assert.True(page.Headers.CacheControl!.NoCache);
        }
        var script = await browser.SendAsync("GET", "/main-ABCDEF12.js", header: false);
        Assert.Contains("immutable", script.Headers.CacheControl!.ToString(), StringComparison.Ordinal);
        // A wrong address of the API is no page.
        Assert.NotEqual(HttpStatusCode.OK, await browser.StatusAsync("/admin/v1/typo"));
    }
}
