using Microsoft.EntityFrameworkCore;

namespace Tollgate.ControlPlane.Data;

/// <summary>Runs as a separate command with the owner role, never when the application starts.</summary>
public static class Migrator
{
    public static async Task RunAsync(string ownerConnection, CancellationToken cancel)
    {
        await using var db = new ControlPlaneDb(new DbContextOptionsBuilder<ControlPlaneDb>().UseNpgsql(ownerConnection).Options);
        db.Database.SetCommandTimeout(TimeSpan.FromMinutes(30)); // one that reads a large ledger needs more than the default of 30 seconds
        await db.Database.MigrateAsync(cancel);
    }
}
