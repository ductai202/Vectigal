using Microsoft.EntityFrameworkCore;
using Npgsql;
using Tollgate.ControlPlane.Access;
using Tollgate.ControlPlane.Data;

namespace Tollgate.ControlPlane.Console;

/// <summary>Removes sessions that are over, once an hour. They are useless already, so it does not matter when.</summary>
public sealed partial class SessionCleaner(IConfiguration configuration, ILogger<SessionCleaner> log) : BackgroundService
{
    // Without the application's logger, because EF Core would log the error with the SQL.
    private readonly DbContextOptions<ControlPlaneDb> database = (DbContextOptions<ControlPlaneDb>)new DbContextOptionsBuilder<ControlPlaneDb>()
        .UseTollgate(configuration.GetConnectionString("ControlPlane")).Options;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var hours = new PeriodicTimer(TimeSpan.FromHours(1));
        while (await hours.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await using var db = new ControlPlaneDb(database);
                // Row-level security lets this role delete only sessions that are over.
                await db.Database.ExecuteSqlAsync($"DELETE FROM sessions", stoppingToken);
            }
            catch (Exception error) when (!stoppingToken.IsCancellationRequested)
            {
                LogFailed(log, TenantTransaction.Find<PostgresException>(error)?.SqlState ?? error.GetType().Name);
            }
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "Old sessions could not be removed: {Reason}")]
    private static partial void LogFailed(ILogger logger, string reason);
}
