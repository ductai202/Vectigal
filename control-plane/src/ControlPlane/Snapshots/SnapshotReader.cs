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
                .SelectMany(r => r.NewVersion is { } n
                    ? new[] { (r.PromptId, Version: r.StableVersion!.Value), (r.PromptId, Version: n) }
                    : [(r.PromptId, Version: r.StableVersion!.Value)])
                .Distinct()
                .ToArray();
            var refPromptIds = referenced.Select(x => x.PromptId).ToArray();
            var refVersions = referenced.Select(x => x.Version).ToArray();
            promptVersions = await db.PromptVersions
                .FromSql($"""
                    SELECT v.*
                    FROM prompt_versions v
                    JOIN unnest({refPromptIds}, {refVersions}) AS r(prompt_id, version)
                        ON v.prompt_id = r.prompt_id AND v.version = r.version
                    """)
                .IgnoreQueryFilters()
                .AsNoTracking()
                .ToListAsync(cancel);
        }

        var input = new SnapshotInput(counter.Version, counter.ChangedAt, await PolicyVersions.CurrentRoutingAsync(db, cancel),
            await db.Tenants.AsNoTracking().ToListAsync(cancel),
            await db.Projects.IgnoreQueryFilters().AsNoTracking().ToListAsync(cancel),
            await db.ApiKeys.IgnoreQueryFilters().AsNoTracking().Where(k => k.RevokedAt == null).ToListAsync(cancel),
            await db.Limits.IgnoreQueryFilters().AsNoTracking().ToListAsync(cancel),
            prompts, promptVersions, activeRollouts,
            await db.ProviderAccounts.AsNoTracking().ToListAsync(cancel));
        await transaction.CommitAsync(cancel);
        return input;
    }
}
