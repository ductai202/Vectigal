using System.Globalization;
using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using Tollgate.ControlPlane.Access;
using Tollgate.ControlPlane.Data;

namespace Tollgate.ControlPlane.Console;

public sealed record OwnTenant(string Id, string Name, Status Status, TenantRole Role);

public sealed record OwnAccount(string? Name, string Issuer, string Subject, bool PlatformAdministrator, IReadOnlyList<OwnTenant> Tenants);

public sealed record ProjectOverview(string Id, string Name, Status Status, long? MonthlyBudgetMicroUsd, long CostMicroUsd, int ActiveKeys);

public static class OverviewEndpoints
{
    public static void MapOverview(this IEndpointRouteBuilder admin)
    {
        admin.MapGet("/me", MeAsync).RequireOwnAccount()
            .Produces<OwnAccount>().WithSummary("Who is calling, and which tenants they belong to");
        admin.MapGet("/tenants/{tenant}/overview", OverviewAsync).RequireRole(TenantRole.TenantViewer)
            .Produces<Page<ProjectOverview>>().ProducesValidationProblem().Refuses(404)
            .WithSummary("List projects with their budget, their cost in the current month in UTC, and the number of keys that work");
    }

    private static async Task<IResult> MeAsync(ClaimsPrincipal user, PlatformAdministrators platform, ControlPlaneDb db, CancellationToken cancel)
    {
        var caller = Caller.From(user)!;
        // The filter is for one tenant, and this is about one person. Row-level security limits it to them too.
        var tenants = await db.Memberships.IgnoreQueryFilters().Where(m => m.Issuer == caller.Issuer && m.Subject == caller.Subject)
            .Join(db.Tenants, m => m.TenantId, t => t.Id, (m, t) => new { t.Id, t.Name, t.Status, m.Role })
            .OrderBy(t => t.Name).ToListAsync(cancel);
        return TypedResults.Ok(new OwnAccount(user.FindFirstValue("name"), caller.Issuer, caller.Subject, platform.Contains(caller),
            tenants.ConvertAll(t => new OwnTenant(t.Id, t.Name, t.Status, t.Role))));
    }

    private static async Task<IResult> OverviewAsync(string tenant, [AsParameters] PageRequest page, ControlPlaneDb db, CancellationToken cancel)
    {
        var rows = db.Projects.AsNoTracking().Where(p => p.TenantId == tenant);
        if (page.Cursor is { } cursor)
        {
            rows = rows.Where(p => string.Compare(p.Id, cursor) > 0);
        }
        return await page.ReadAsync(rows.OrderBy(p => p.Id), p => p.Id, async found =>
        {
            var ids = found.ConvertAll(p => p.Id);
            var (now, month) = (Clock.Now, DateTime.UtcNow.ToString("yyyyMM", CultureInfo.InvariantCulture));
            var budgets = await db.Limits.Where(l => l.ScopeType == Scope.Project && ids.Contains(l.ScopeId))
                .ToDictionaryAsync(l => l.ScopeId, l => l.MonthlyBudgetMicroUsd, cancel);
            var costs = await db.UsageEntries.Where(e => e.Month == month && ids.Contains(e.ProjectId))
                .GroupBy(e => e.ProjectId).Select(g => new { g.Key, Cost = g.Sum(e => e.CostMicroUsd) }).ToDictionaryAsync(g => g.Key, g => g.Cost, cancel);
            var keys = await db.ApiKeys.Where(k => ids.Contains(k.ProjectId) && k.RevokedAt == null && k.ExpiresAt > now)
                .GroupBy(k => k.ProjectId).Select(g => new { g.Key, Count = g.Count() }).ToDictionaryAsync(g => g.Key, g => g.Count, cancel);
            return found.ConvertAll(p => new ProjectOverview(p.Id, p.Name, p.Status,
                budgets.GetValueOrDefault(p.Id), costs.GetValueOrDefault(p.Id), keys.GetValueOrDefault(p.Id)));
        }, cancel);
    }
}
