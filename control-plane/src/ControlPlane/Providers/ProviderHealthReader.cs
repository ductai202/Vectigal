using System.Globalization;
using StackExchange.Redis;
using Tollgate.ControlPlane.Revocation;

namespace Tollgate.ControlPlane.Providers;

/// <summary>Live rate-limit and health data reported by gateways for one deployment in Redis.</summary>
public sealed record DeploymentHealth(
    string Status,
    long? RemainingRequests,
    long? LimitRequests,
    long? RemainingTokens,
    long? LimitTokens,
    string? ResetRequests,
    string? ResetTokens,
    DateTimeOffset? LastSeenAt,
    string? GatewayId = null)
{
    public static readonly DeploymentHealth Idle = new("idle", null, null, null, null, null, null, null);
}

/// <summary>
/// Reads best-effort live provider status hashes (<c>tollgate:provider_status:{deployment_id}</c>) from Redis.
/// Never throws: when Redis is unconfigured or unavailable, every deployment gracefully reports <c>idle</c>.
/// </summary>
public sealed class ProviderHealthReader : IAsyncDisposable
{
    private const string KeyPrefix = "tollgate:provider_status:";
    private readonly IConnectionMultiplexer? injected;
    private readonly string? connectionString;
    private readonly Lock connectLock = new();
    private ConnectionMultiplexer? lazy;

    public ProviderHealthReader(IConfiguration configuration, IServiceProvider services)
    {
        injected = services.GetService<IConnectionMultiplexer>();
        connectionString = configuration.GetConnectionString(RedisSettings.Name);
    }

    public async Task<Dictionary<string, DeploymentHealth>> ReadAsync(IReadOnlyCollection<string> deploymentIds, CancellationToken cancel)
    {
        var result = new Dictionary<string, DeploymentHealth>(deploymentIds.Count, StringComparer.Ordinal);
        if (deploymentIds.Count == 0)
        {
            return result;
        }
        var multiplexer = GetMultiplexer();
        if (multiplexer is null || !multiplexer.IsConnected)
        {
            return result;
        }
        try
        {
            var db = multiplexer.GetDatabase();
            var tasks = deploymentIds
                .Distinct(StringComparer.Ordinal)
                .Select(async id =>
                {
                    var entries = await db.HashGetAllAsync(KeyPrefix + id).WaitAsync(cancel);
                    return (id, entries);
                })
                .ToList();
            var rows = await Task.WhenAll(tasks);
            foreach (var (id, entries) in rows)
            {
                if (entries.Length == 0)
                {
                    continue;
                }
                result[id] = Parse(entries);
            }
        }
        catch (Exception)
        {
            // Best-effort health read: never fail /admin/v1/providers/overview because of Redis.
        }
        return result;
    }

    private IConnectionMultiplexer? GetMultiplexer()
    {
        if (injected is not null)
        {
            return injected;
        }
        if (string.IsNullOrEmpty(connectionString))
        {
            return null;
        }
        lock (connectLock)
        {
            if (lazy is not null)
            {
                return lazy;
            }
            var options = RedisSettings.TryParse(connectionString);
            if (options is null)
            {
                return null;
            }
            try
            {
                lazy = ConnectionMultiplexer.Connect(options);
                return lazy;
            }
            catch (Exception)
            {
                return null;
            }
        }
    }

    public static DeploymentHealth Aggregate(IEnumerable<DeploymentHealth> items)
    {
        var list = items.ToList();
        if (list.Count == 0)
        {
            return DeploymentHealth.Idle;
        }
        var worst = list.OrderByDescending(h => Severity(h.Status)).First();
        var latestSeen = list.Select(h => h.LastSeenAt).Where(t => t.HasValue).Max();
        var withReq = list.Where(h => h.RemainingRequests.HasValue).OrderBy(h => h.RemainingRequests!.Value).FirstOrDefault();
        var withTok = list.Where(h => h.RemainingTokens.HasValue).OrderBy(h => h.RemainingTokens!.Value).FirstOrDefault();
        return new DeploymentHealth(
            worst.Status,
            withReq?.RemainingRequests,
            withReq?.LimitRequests ?? list.FirstOrDefault(h => h.LimitRequests.HasValue)?.LimitRequests,
            withTok?.RemainingTokens,
            withTok?.LimitTokens ?? list.FirstOrDefault(h => h.LimitTokens.HasValue)?.LimitTokens,
            withReq?.ResetRequests ?? worst.ResetRequests,
            withTok?.ResetTokens ?? worst.ResetTokens,
            latestSeen,
            worst.GatewayId);
    }

    public static int Severity(string? status) => (status ?? "idle").ToLowerInvariant() switch
    {
        "out_of_funds" or "insufficient_quota" => 5,
        "auth_error" or "invalid_key" => 4,
        "rate_limited" => 3,
        "error" or "degraded" => 2,
        "ok" or "healthy" or "usable" => 1,
        _ => 0,
    };

    private static DeploymentHealth Parse(HashEntry[] entries)
    {
        var map = new Dictionary<string, string>(entries.Length, StringComparer.OrdinalIgnoreCase);
        foreach (var entry in entries)
        {
            if (!entry.Name.IsNullOrEmpty && !entry.Value.IsNullOrEmpty)
            {
                map[entry.Name.ToString()] = entry.Value.ToString();
            }
        }
        var status = map.GetValueOrDefault("status") ?? "idle";
        var lastSeen = ParseTime(
            map.GetValueOrDefault("last_seen_unix")
            ?? map.GetValueOrDefault("last_seen_at")
            ?? map.GetValueOrDefault("updated_at"));
        return new DeploymentHealth(
            status,
            ParseLong(map.GetValueOrDefault("remaining_requests")),
            ParseLong(map.GetValueOrDefault("limit_requests")),
            ParseLong(map.GetValueOrDefault("remaining_tokens")),
            ParseLong(map.GetValueOrDefault("limit_tokens")),
            map.GetValueOrDefault("reset_requests"),
            map.GetValueOrDefault("reset_tokens"),
            lastSeen,
            map.GetValueOrDefault("gateway_id") ?? map.GetValueOrDefault("instance_id"));
    }

    private static long? ParseLong(string? text) =>
        long.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value) ? value : null;

    private static DateTimeOffset? ParseTime(string? text)
    {
        if (string.IsNullOrEmpty(text))
        {
            return null;
        }
        if (long.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out var unix))
        {
            return unix > 1_000_000_000_000L
                ? DateTimeOffset.FromUnixTimeMilliseconds(unix)
                : DateTimeOffset.FromUnixTimeSeconds(unix);
        }
        return DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var dt)
            ? dt
            : null;
    }

    public async ValueTask DisposeAsync()
    {
        if (lazy is not null)
        {
            await lazy.DisposeAsync();
            lazy = null;
        }
    }
}
