using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using Tollgate.ControlPlane.Access;
using Tollgate.ControlPlane.Data;

namespace Tollgate.ControlPlane.Console;

/// <summary>
/// The session of a browser (ADR-0024). The cookie has a random ID, and the table has only its hash.
/// The clock is the one of the database, so all control planes agree when a session is over.
/// </summary>
public sealed class SessionHandler(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder, ControlPlaneDb db)
    : SignInAuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    public const string Name = "session", Cookie = "__Host-tollgate", Header = "X-Tollgate-Console";
    private const int LongestName = 200;

    private static readonly CookieOptions CookieOptions = new() { HttpOnly = true, Secure = true, SameSite = SameSiteMode.Strict, Path = "/" };

    /// <summary>A foreign page can make the browser send the cookie, but not the header (INV-16).</summary>
    protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        if (Request.Cookies[Cookie] is not { Length: > 0 } id || !Request.Headers.ContainsKey(Header))
        {
            return AuthenticateResult.NoResult();
        }
        await using var transaction = await db.Database.BeginTransactionAsync(Context.RequestAborted);
        await db.UseSessionAsync(Hash(id), Context.RequestAborted);
        var found = await db.Database.SqlQuery<OpenSession>($"""
            SELECT issuer AS "Issuer", subject AS "Subject", display_name AS "DisplayName", last_seen_at < now() - interval '1 minute' AS "Stale"
            FROM sessions
            WHERE last_seen_at > now() - interval '30 minutes' AND created_at > now() - interval '8 hours'
            """).ToListAsync(Context.RequestAborted);
        if (found is not [var session])
        {
            return AuthenticateResult.Fail("The session is over.");
        }
        if (session.Stale)
        {
            await db.Database.ExecuteSqlAsync($"UPDATE sessions SET last_seen_at = now()", Context.RequestAborted);
        }
        await transaction.CommitAsync(Context.RequestAborted);

        var claims = new List<Claim> { new("iss", session.Issuer), new("sub", session.Subject) };
        if (session.DisplayName is { } name)
        {
            claims.Add(new Claim("name", name));
        }
        return AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(new ClaimsIdentity(claims, Name)), Scheme.Name));
    }

    protected override async Task HandleSignInAsync(ClaimsPrincipal user, AuthenticationProperties? properties)
    {
        var caller = Caller.From(user) ?? throw new InvalidOperationException("The identity provider gave no subject.");
        var name = user.FindFirstValue("name") ?? user.FindFirstValue("preferred_username");
        name = name is { Length: > LongestName } ? name[..LongestName] : name;
        var id = Base64UrlEncoder.Encode(RandomNumberGenerator.GetBytes(32));

        await using var transaction = await db.Database.BeginTransactionAsync(Context.RequestAborted);
        await db.UseSessionAsync(Hash(id), Context.RequestAborted);
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO sessions (id_sha256, issuer, subject, display_name, created_at, last_seen_at)
            VALUES ({Hash(id)}, {caller.Issuer}, {caller.Subject}, {name}, now(), now())
            """, Context.RequestAborted);
        await transaction.CommitAsync(Context.RequestAborted);
        Response.Cookies.Append(Cookie, id, CookieOptions);
    }

    protected override async Task HandleSignOutAsync(AuthenticationProperties? properties)
    {
        if (Request.Cookies[Cookie] is { Length: > 0 } id)
        {
            await using var transaction = await db.Database.BeginTransactionAsync(Context.RequestAborted);
            await db.UseSessionAsync(Hash(id), Context.RequestAborted);
            await db.Database.ExecuteSqlAsync($"DELETE FROM sessions WHERE id_sha256 = {Hash(id)}", Context.RequestAborted);
            await transaction.CommitAsync(Context.RequestAborted);
        }
        Response.Cookies.Delete(Cookie, CookieOptions);
    }

    private static string Hash(string id) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(id)));

    private sealed record OpenSession(string Issuer, string Subject, string? DisplayName, bool Stale);
}
