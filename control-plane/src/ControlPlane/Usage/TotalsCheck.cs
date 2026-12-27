using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Tollgate.ControlPlane.Access;
using Tollgate.ControlPlane.Data;

namespace Tollgate.ControlPlane.Usage;

/// <summary>
/// Compares the totals with the full sum of the ledger, once a day. A trigger keeps them equal, so a difference should
/// never happen, and is an error. Apart from the recorder, because a sum of the whole month would keep events waiting.
/// </summary>
public sealed partial class TotalsCheck(IConfiguration configuration, ILogger<TotalsCheck> log, Telemetry telemetry) : BackgroundService
{
    public const long LockId = 7_655_003; // the recorder has the one before

    // Without the application's logger, because EF Core would log the error with the SQL.
    private readonly DbContextOptions<ControlPlaneDb> database = (DbContextOptions<ControlPlaneDb>)new DbContextOptionsBuilder<ControlPlaneDb>()
        .UseTollgate(configuration.GetConnectionString("ControlPlane")).Options;

    /// <summary>Soon after a start too, or a control plane that restarts each day would never check.</summary>
    public TimeSpan FirstPause { get; init; } = TimeSpan.FromMinutes(1);
    public TimeSpan Pause { get; init; } = TimeSpan.FromDays(1);
    public TimeSpan RetryPause { get; init; } = TimeSpan.FromMinutes(10);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var pause = FirstPause;
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await Task.Delay(pause, stoppingToken);
                if (await RunAsync(stoppingToken) is { } wrong and > 0)
                {
                    telemetry.TotalsRepaired(wrong);
                    LogWrong(log, wrong);
                }
                pause = Pause;
            }
            catch (Exception) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception error)
            {
                // Every kind of error, because one that leaves this method would stop the whole control plane.
                // Its kind only. The message can hold addresses and names.
                LogFailed(log, TenantTransaction.Find<PostgresException>(error)?.SqlState ?? error.GetType().Name);
                pause = RetryPause;
            }
        }
    }

    /// <summary>Returns how many totals were wrong, or null if another control plane is checking.</summary>
    private async Task<int?> RunAsync(CancellationToken cancel)
    {
        await using var db = new ControlPlaneDb(database);
        await using var transaction = await db.Database.BeginTransactionAsync(cancel);
        if (!await db.TryLockAsync(LockId, cancel))
        {
            return null;
        }
        await db.UseLedgerAsync(cancel);
        db.Database.SetCommandTimeout(TimeSpan.FromMinutes(30));
        // The month before can still get corrections, and entries of its last requests.
        var now = DateTime.UtcNow;
        var months = new[] { now, now.AddDays(-now.Day) }.Select(m => m.ToString("yyyyMM", CultureInfo.InvariantCulture)).ToArray();
        // One statement sees one moment, in which an entry and its part of the total are both there or both not.
        // It adds the difference. Writing the sum itself would lose the entries that arrived meanwhile.
        var wrong = await db.Database.ExecuteSqlAsync($"""
            INSERT INTO budget_totals AS t (month, scope, spent)
            SELECT month, scope, coalesce(l.spent, 0) - coalesce(b.spent, 0)
            FROM (
                SELECT month, CASE WHEN GROUPING(tenant_id) = 0 THEN 'tenant:' || tenant_id WHEN GROUPING(project_id) = 0 THEN 'project:' || project_id
                    ELSE 'key:' || api_key_id END AS scope, sum(cost_micro_usd) AS spent
                FROM usage_entries WHERE month = ANY ({months}) GROUP BY month, GROUPING SETS (tenant_id, project_id, api_key_id)
            ) l FULL JOIN (SELECT * FROM budget_totals WHERE month = ANY ({months})) b USING (month, scope)
            WHERE coalesce(l.spent, 0) <> coalesce(b.spent, 0)
            ORDER BY month, scope
            ON CONFLICT (month, scope) DO UPDATE SET spent = t.spent + excluded.spent
            """, cancel);
        await transaction.CommitAsync(cancel);
        return wrong;
    }

    [LoggerMessage(Level = LogLevel.Error, Message = "{Count} budget totals did not match the ledger, and were repaired. This must not happen. Someone changed the database by hand, or there is a defect")]
    private static partial void LogWrong(ILogger logger, int count);

    [LoggerMessage(Level = LogLevel.Warning, Message = "The budget totals could not be compared with the ledger: {Problem}. It is tried again later")]
    private static partial void LogFailed(ILogger logger, string problem);
}
