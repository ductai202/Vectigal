using System.Data;
using Microsoft.EntityFrameworkCore;
using Tollgate.ControlPlane.Data;
using Tollgate.ControlPlane.Routing;

namespace Tollgate.ControlPlane.Snapshots;

public static class SnapshotReader
{
    /// <summary>
    /// Repeatable read shows all queries the same moment. Each change commits together with its version,
    /// so the number always belongs to the content.
    /// </summary>
    public static async Task<SnapshotInput> ReadAsync(ControlPlaneDb db, CancellationToken cancel)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancel);
        await db.UseCompilerAsync(cancel);
        var counter = await db.PolicyCounters.AsNoTracking().SingleAsync(cancel);
        var activeRollouts = await db.PromptRollouts
            .FromSqlRaw("""
                SELECT * FROM (
                    SELECT DISTINCT ON (prompt_id, environment) *
                    FROM prompt_rollouts
                    ORDER BY prompt_id, environment, sequence DESC
                ) latest
                WHERE stable_version IS NOT NULL
                """)
            .IgnoreQueryFilters()
            .AsNoTracking()
            .ToListAsync(cancel);

        List<Prompt> prompts = [];
        List<PromptVersion> promptVersions = [];
        if (activeRollouts.Count > 0)
        {
            var promptIds = activeRollouts.Select(r => r.PromptId).Distinct(StringComparer.Ordinal).ToArray();
            prompts = await db.Prompts.IgnoreQueryFilters().AsNoTracking()
                .Where(p => promptIds.Contains(p.Id))
                .ToListAsync(cancel);
            var referenced = activeRollouts
                .SelectMany(r => r.NewVersion is { } n ? new[] { (r.PromptId, r.StableVersion!.Value), (r.PromptId, n) } : [(r.PromptId, r.StableVersion!.Value)])
                .ToHashSet();
            promptVersions = (await db.PromptVersions.IgnoreQueryFilters().AsNoTracking()
                .Where(v => promptIds.Contains(v.PromptId))
                .ToListAsync(cancel))
                .Where(v => referenced.Contains((v.PromptId, v.Version)))
                .ToList();
        }

        var input = new SnapshotInput(counter.Version, counter.ChangedAt, await PolicyVersions.CurrentRoutingAsync(db, cancel),
            await db.Tenants.AsNoTracking().ToListAsync(cancel),
            await db.Projects.IgnoreQueryFilters().AsNoTracking().ToListAsync(cancel),
            await db.ApiKeys.IgnoreQueryFilters().AsNoTracking().Where(k => k.RevokedAt == null).ToListAsync(cancel),
            await db.Limits.IgnoreQueryFilters().AsNoTracking().ToListAsync(cancel),
            prompts, promptVersions, activeRollouts);
        await transaction.CommitAsync(cancel);
        return input;
    }
}
