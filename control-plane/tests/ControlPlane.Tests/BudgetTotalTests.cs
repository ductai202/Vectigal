using System.Diagnostics.Metrics;
using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.Logging;
using Npgsql;
using Tollgate.ControlPlane.Data;
using Tollgate.ControlPlane.Usage;
using static Tollgate.ControlPlane.Tests.Waiting;

namespace Tollgate.ControlPlane.Tests;

/// <summary>The totals of a month are always the sum of its ledger, whoever adds to it. A PostgreSQL database of its own.</summary>
public sealed class BudgetTotalTests(PostgresServer server, RoutingDatabase database) : IClassFixture<RoutingDatabase>, IAsyncLifetime
{
    private static readonly string Month = DateTime.UtcNow.ToString("yyyyMM", CultureInfo.InvariantCulture);

    public async ValueTask InitializeAsync() => await Sql.RunAsync(database.AdminConnection, "TRUNCATE usage_entries, budget_totals");

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    private static string Request() => "req_" + Guid.NewGuid().ToString("N");

    private sealed class Check(string database, Telemetry telemetry, TimeSpan pause)
        : RunningWorker<TotalsCheck>(database, null, (settings, log) => new(settings, log, telemetry) { FirstPause = pause, Pause = pause, RetryPause = pause });

    private Task<List<string>> Totals() => Read("SELECT month || ' ' || scope || ' ' || spent FROM budget_totals ORDER BY month, scope");

    private Task<List<string>> Read(string sql) => Sql.ReadAsync(database.AdminConnection, sql);

    private static string Values(string request, long cost, string tenant = "t1", string kind = "settlement", int sequence = 0, string? month = null) =>
        $"('{tenant}', 'p1', 'k1', '{request}', 1, '{kind}', {sequence}, 'estimated', 'completed', 'a', 'd', 1, 1, 0, 0, 0, 0, {cost}, '{month ?? Month}', now(), now())";

    /// <summary>Adds entries as a control plane of v0.1.0 does, with the same role and the same setting.</summary>
    private static Task<int> AddAsAppAsync(string connection, string rows) => Sql.RunAsync(connection,
        $"SELECT set_config('app.ledger', 'on', false); {Ledger.Insert("VALUES " + rows)} ON CONFLICT DO NOTHING");

    [Fact]
    public async Task Only_entries_that_were_really_added_count()
    {
        var (first, second) = (Request(), Request());
        await AddAsAppAsync(database.AppConnection, $"{Values(first, 100)}, {Values(second, 20)}, {Values(first, 100)}");
        await AddAsAppAsync(database.AppConnection, $"{Values(first, 100)}, {Values(Request(), 3, "t2")}, {Values(first, -40, kind: "adjustment", sequence: 1)}");
        await AddAsAppAsync(database.AppConnection, Values(second, 999));
        Assert.Equal([$"{Month} key:k1 83", $"{Month} project:p1 83", $"{Month} tenant:t1 80", $"{Month} tenant:t2 3"], await Totals());
        Assert.Empty(await Read(LedgerTotals.Wrong));
    }

    [Fact]
    public async Task An_entry_counts_in_its_own_month_and_a_large_sum_stays_exact()
    {
        await AddAsAppAsync(database.AppConnection, $"{Values(Request(), 5, month: "202001")}, {Values(Request(), 7)}");
        // Together more than 64 bits. A total that overflows would keep every new entry out of the ledger.
        await AddAsAppAsync(database.AppConnection, $"{Values(Request(), long.MaxValue, "big")}, {Values(Request(), long.MaxValue, "big")}");
        var totals = await Totals();
        Assert.Contains("202001 tenant:t1 5", totals);
        Assert.Contains($"{Month} tenant:t1 7", totals);
        Assert.Contains($"{Month} tenant:big 18446744073709551614", totals);
    }

    [Fact]
    public async Task An_entry_that_is_rolled_back_counts_nowhere()
    {
        await using var connection = new NpgsqlConnection(database.AdminConnection);
        await connection.OpenAsync(TestContext.Current.CancellationToken);
        await using (var transaction = await connection.BeginTransactionAsync(TestContext.Current.CancellationToken))
        {
            await using var command = new NpgsqlCommand(Ledger.Insert("VALUES " + Values(Request(), 5)), connection, transaction);
            await command.ExecuteNonQueryAsync(TestContext.Current.CancellationToken);
        }
        Assert.Empty(await Totals());
    }

    [Fact]
    public async Task Only_the_recorder_and_corrections_can_see_or_change_totals()
    {
        await AddAsAppAsync(database.AppConnection, Values(Request(), 5));
        const string others = "SELECT set_config('app.tenant_id', 't1', false), set_config('app.platform', 'on', false), set_config('app.compiler', 'on', false), set_config('app.relay', 'on', false); ";
        await Sql.RunAsync(database.AppConnection, others + "UPDATE budget_totals SET spent = 0");
        Assert.Equal(["0"], await Sql.ReadAsync(database.AppConnection, "SELECT count(*) FROM set_config('app.tenant_id', 't1', false) s CROSS JOIN budget_totals WHERE s IS NOT NULL"));
        Assert.Equal(3, (await Totals()).Count(t => t.EndsWith(" 5", StringComparison.Ordinal)));
        foreach (var sql in new[] { "DELETE FROM budget_totals", "TRUNCATE budget_totals" })
        {
            var error = await Assert.ThrowsAsync<PostgresException>(() => Sql.RunAsync(database.AppConnection, sql));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, error.SqlState);
        }
    }

    [Fact]
    public async Task The_migration_misses_no_entry_that_arrives_meanwhile_and_can_be_undone()
    {
        var owner = await server.CreateDatabaseAsync("upgrade_totals");
        var app = owner.Replace("tollgate_owner", "tollgate_app", StringComparison.Ordinal);
        async Task MigrateAsync(string target)
        {
            await using var db = new ControlPlaneDb(new DbContextOptionsBuilder<ControlPlaneDb>().UseNpgsql(owner).Options);
            await db.GetService<IMigrator>().MigrateAsync(target);
        }
        await MigrateAsync("Ledger");
        // Enough to make the first sum take a while.
        await Sql.RunAsync(app, "SELECT set_config('app.ledger', 'on', false);" + Ledger.Insert($"""
            SELECT 't' || i % 3, 'p' || i % 30, 'k' || i % 300, 'old_' || i, 1, 'settlement', 0, 'estimated', 'completed', 'a', 'd', 1, 1, 0, 0, 0, 0, i % 1000,
                CASE i % 2 WHEN 0 THEN '{Month}' ELSE '202001' END, now(), now() FROM generate_series(1, 50000) i
            """));
        using var stop = new CancellationTokenSource();
        var added = 0;
        var writers = Enumerable.Range(0, 4).Select(async _ =>
        {
            while (!stop.IsCancellationRequested)
            {
                await AddAsAppAsync(app, Values(Request(), 7));
                Interlocked.Increment(ref added);
            }
        }).ToList();
        await Until(() => Task.FromResult(added > 20), "the first entries");
        await MigrateAsync("BudgetTotals");
        var during = added;
        await Until(() => Task.FromResult(added > during + 20), "entries after the migration");
        await stop.CancelAsync();
        await Task.WhenAll(writers);

        const string ledger = "SELECT set_config('app.ledger', 'on', false);";
        async Task<long> Wrong()
        {
            await using var connection = new NpgsqlConnection(owner);
            await connection.OpenAsync();
            await using (var command = new NpgsqlCommand(ledger, connection))
            {
                await command.ExecuteNonQueryAsync();
            }
            await using var count = new NpgsqlCommand($"SELECT count(*) FROM ({LedgerTotals.Wrong}) w", connection);
            return (long)(await count.ExecuteScalarAsync())!;
        }
        Assert.Equal(0, await Wrong());

        await MigrateAsync("Ledger"); // back to v0.1.0, which goes on adding
        await AddAsAppAsync(app, Values(Request(), 7));
        await MigrateAsync("BudgetTotals");
        Assert.Equal(0, await Wrong());
    }

    [Fact]
    public async Task The_check_repairs_a_wrong_total_while_entries_arrive()
    {
        using var telemetry = new Telemetry();
        long repaired = 0;
        using var listener = new MeterListener();
        listener.InstrumentPublished = (i, l) =>
        {
            if (i.Meter == telemetry.Meter && i.Name == "tollgate.totals.repaired")
            {
                l.EnableMeasurementEvents(i);
            }
        };
        listener.SetMeasurementEventCallback<long>((_, value, _, _) => Interlocked.Add(ref repaired, value));
        listener.Start();

        var last = DateTime.UtcNow.AddMonths(-1).ToString("yyyyMM", CultureInfo.InvariantCulture);
        await AddAsAppAsync(database.AppConnection, $"{Values(Request(), 100)}, {Values(Request(), 30, month: last)}, {Values(Request(), 9, month: "202001")}");
        await using var check = new Check(database.AppConnection, telemetry, TimeSpan.FromMilliseconds(100));
        await Task.Delay(1000, TestContext.Current.CancellationToken);
        Assert.Empty(check.Logs); // nothing is wrong, so it is quiet

        using var stop = new CancellationTokenSource();
        var writers = Enumerable.Range(0, 3).Select(async _ =>
        {
            while (!stop.IsCancellationRequested)
            {
                await AddAsAppAsync(database.AppConnection, Values(Request(), 7));
            }
        }).ToList();
        await Sql.RunAsync(database.AdminConnection, $"""
            UPDATE budget_totals SET spent = spent - 50 WHERE scope = 'tenant:t1' AND month = '{Month}';
            DELETE FROM budget_totals WHERE scope = 'key:k1' AND month = '{last}';
            INSERT INTO budget_totals VALUES ('{Month}', 'tenant:ghost', 5);
            UPDATE budget_totals SET spent = 1 WHERE month = '202001'
            """);
        await Until(() => Task.FromResult(Interlocked.Read(ref repaired) >= 3), "the repair");
        await Task.Delay(500, TestContext.Current.CancellationToken);
        await stop.CancelAsync();
        await Task.WhenAll(writers);

        Assert.Equal(3, Interlocked.Read(ref repaired)); // each once, although entries arrived all the time
        var totals = await Totals();
        Assert.Contains($"{Month} tenant:ghost 0", totals);
        Assert.Contains($"{last} key:k1 30", totals);
        Assert.Contains("202001 tenant:t1 1", totals); // older months are closed, and are not read
        Assert.Empty(await Read(LedgerTotals.Wrong + $" WHERE month >= '{last}'"));
        var log = Assert.Single(check.Logs.Select(l => l.Level).Distinct());
        Assert.Equal(LogLevel.Error, log);
        Assert.All(check.Logs, l => Assert.DoesNotContain("t1", l.Text, StringComparison.Ordinal));
    }

    [Fact]
    public async Task The_check_tries_again_when_postgresql_was_away_and_leaves_the_work_to_one()
    {
        var target = new NpgsqlConnectionStringBuilder(database.AppConnection);
        using var cable = new Cable($"127.0.0.1:{target.Port}").Reserve();
        (target.Host, target.Port) = ("127.0.0.1", int.Parse(cable.Address.Split(':')[1], CultureInfo.InvariantCulture));
        using var telemetry = new Telemetry();
        await AddAsAppAsync(database.AppConnection, Values(Request(), 100));
        await Sql.RunAsync(database.AdminConnection, "UPDATE budget_totals SET spent = 1");
        await using var check = new Check(target.ConnectionString, telemetry, TimeSpan.FromMilliseconds(100));
        await Until(() => Task.FromResult(check.Problems > 0), "the first problem");
        Assert.DoesNotContain("127.0.0.1", check.Logs.First().Text, StringComparison.Ordinal);

        await using (var other = await OpenTransaction.StartAsync(database.AdminConnection, $"INSERT INTO usage_rejects SELECT '{Request()}', '[]', '', now() FROM pg_advisory_xact_lock({TotalsCheck.LockId})"))
        {
            cable.Connect();
            await Task.Delay(1000, TestContext.Current.CancellationToken);
            Assert.All(await Totals(), t => Assert.EndsWith(" 1", t, StringComparison.Ordinal));
        }
        await Until(async () => (await Totals()).TrueForAll(t => t.EndsWith(" 100", StringComparison.Ordinal)), "the repair");
        Assert.True(check.Running);
    }
}

public static class LedgerTotals
{
    /// <summary>Totals that are not the sum of their entries, by a query that is not the one of the product.</summary>
    public const string Wrong = """
        SELECT * FROM (
            SELECT month || ' ' || scope AS name, month FROM (
                SELECT month, scope, spent FROM budget_totals WHERE spent <> 0
                UNION ALL SELECT month, 'tenant:' || tenant_id, -cost_micro_usd FROM usage_entries
                UNION ALL SELECT month, 'project:' || project_id, -cost_micro_usd FROM usage_entries
                UNION ALL SELECT month, 'key:' || api_key_id, -cost_micro_usd FROM usage_entries
            ) parts GROUP BY month, scope HAVING sum(spent) <> 0) wrong
        """;
}
