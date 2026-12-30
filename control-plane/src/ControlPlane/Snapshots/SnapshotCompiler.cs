using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using Tollgate.ControlPlane.Data;
using Tollgate.ControlPlane.Prompts;
using Tollgate.ControlPlane.Routing;

namespace Tollgate.ControlPlane.Snapshots;

/// <summary>Everything a snapshot is made from, read at one moment.</summary>
public sealed record SnapshotInput(long Version, DateTimeOffset ChangedAt, RoutingDocument Routing,
    IReadOnlyList<Tenant> Tenants, IReadOnlyList<Project> Projects, IReadOnlyList<ApiKey> Keys, IReadOnlyList<Limit> Limits,
    IReadOnlyList<Prompt>? Prompts = null, IReadOnlyList<PromptVersion>? PromptVersions = null, IReadOnlyList<PromptRollout>? PromptRollouts = null,
    IReadOnlyList<ProviderAccount>? ProviderAccounts = null);

/// <summary>The document of contracts/snapshot/snapshot.schema.json.</summary>
public sealed record Snapshot(int SchemaVersion, long Version, DateTimeOffset IssuedAt, IReadOnlyList<SnapshotKey> Keys,
    IReadOnlyList<SnapshotLimit> Limits, IReadOnlyList<SnapshotTenant> Tenants, IReadOnlyList<ModelAlias> Aliases, IReadOnlyList<Deployment> Deployments,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<SnapshotPrompt>? Prompts = null)
{
    /// <summary>Keeps non-ASCII letters (such as Vietnamese) and markup unescaped so prompt sizes stay true.</summary>
    public static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    public string ToJson() => JsonSerializer.Serialize(this, Json);
}

public sealed record SnapshotPrompt(string Id, string TenantId, string ProjectId, string Name,
    IReadOnlyList<SnapshotPromptEnvironment> Environments, IReadOnlyList<SnapshotPromptVersion> Versions);

public sealed record SnapshotPromptEnvironment(string Name, long StableVersion,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? NewVersion = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? Percent = null);

public sealed record SnapshotPromptVersion(long Version, IReadOnlyList<PromptMessage> Messages);

public sealed record SnapshotKey(string Id, string SecretSha256, string TenantId, string ProjectId, DateTimeOffset ExpiresAt, IReadOnlyList<string> Aliases);

/// <summary>A missing value is no limit of that kind. The contract has no null here.</summary>
public sealed record SnapshotLimit(string Scope, string Id,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? Rpm,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? Burst,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? Tpm,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? Concurrency,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? MonthlyBudgetMicroUsd);

public sealed record SnapshotTenant(string Id, IReadOnlyList<string> AllowedRegions, IReadOnlyList<string> AllowedRetention);

public static class SnapshotCompiler
{
    /// <summary>
    /// Leaves out everything that must not work. Expired keys depend on the time and not on the version,
    /// but the gateway refuses them anyway, so two snapshots with one version still act the same.
    /// </summary>
    public static Snapshot Compile(SnapshotInput input, DateTimeOffset now)
    {
        var tenants = input.Tenants.Where(t => t.Status == Status.Active).ToDictionary(t => t.Id);
        var projects = input.Projects.Where(p => p.Status == Status.Active).Select(p => (p.TenantId, p.Id)).ToHashSet();
        var published = input.Routing.Aliases.Select(a => a.Name).ToHashSet();
        SnapshotKey[] keys =
        [..
            from key in input.Keys
            where key.RevokedAt is null && key.ExpiresAt > now
                && tenants.ContainsKey(key.TenantId) && projects.Contains((key.TenantId, key.ProjectId))
            orderby key.Id
            select new SnapshotKey(key.Id, key.SecretSha256, key.TenantId, key.ProjectId, key.ExpiresAt,
                [.. key.Aliases.Where(a => published.Contains(a) && tenants[key.TenantId].AllowedAliases.Contains(a))]),
        ];
        var usable = keys.Select(k => (k.TenantId, k.Id)).ToHashSet();
        var limits =
            from limit in input.Limits
            where (limit.Rpm ?? limit.Burst ?? limit.Tpm ?? limit.Concurrency ?? limit.MonthlyBudgetMicroUsd) is not null
                && tenants.ContainsKey(limit.TenantId)
                && limit.ScopeType switch
                {
                    Scope.Project => projects.Contains((limit.TenantId, limit.ScopeId)),
                    Scope.Key => usable.Contains((limit.TenantId, limit.ScopeId)),
                    _ => limit.ScopeId == limit.TenantId,
                }
            orderby limit.ScopeType, limit.ScopeId
            select new SnapshotLimit(SnakeCase.From(limit.ScopeType.ToString()), limit.ScopeId, limit.Rpm, limit.Burst, limit.Tpm,
                limit.Concurrency, limit.MonthlyBudgetMicroUsd);

        var disabledRefs = input.ProviderAccounts is { Count: > 0 } accounts
            ? accounts.Where(a => !a.Enabled && !string.IsNullOrEmpty(a.CredentialRef))
                .Select(a => a.CredentialRef!)
                .ToHashSet(StringComparer.Ordinal)
            : [];
        var deployments = input.Routing.Deployments.Select(d =>
        {
            var disabledByAccount = !string.IsNullOrEmpty(d.CredentialRef) && disabledRefs.Contains(d.CredentialRef);
            var enabled = disabledByAccount ? (bool?)false : d.Enabled == true ? null : d.Enabled;
            var headers = d.Headers is { Count: > 0 } ? d.Headers : null;
            return enabled == d.Enabled && ReferenceEquals(headers, d.Headers)
                ? d
                : d with { Enabled = enabled, Headers = headers };
        }).ToList();

        var prompts = CompilePrompts(input, tenants, projects);
        return new Snapshot(1, input.Version, input.ChangedAt, keys, [.. limits],
            [.. tenants.Values.OrderBy(t => t.Id).Select(t => new SnapshotTenant(t.Id, t.AllowedRegions, t.AllowedRetention))],
            input.Routing.Aliases, deployments, prompts.Count == 0 ? null : prompts);
    }

    private static List<SnapshotPrompt> CompilePrompts(SnapshotInput input, Dictionary<string, Tenant> tenants, HashSet<(string TenantId, string Id)> projects)
    {
        if (input.Prompts is not { Count: > 0 } || input.PromptRollouts is not { Count: > 0 } || input.PromptVersions is not { Count: > 0 })
        {
            return [];
        }

        var rolloutsByPrompt = input.PromptRollouts
            .GroupBy(r => r.PromptId, StringComparer.Ordinal)
            .ToDictionary(
                g => g.Key,
                g => g.GroupBy(r => r.Environment, StringComparer.Ordinal)
                    .Select(env => env.OrderByDescending(r => r.Sequence).First())
                    .Where(r => r.StableVersion is not null)
                    .OrderBy(r => r.Environment, StringComparer.Ordinal)
                    .ToList(),
                StringComparer.Ordinal);

        var versionsByKey = input.PromptVersions.ToDictionary(v => (v.PromptId, v.Version));
        var compiled = new List<SnapshotPrompt>();

        foreach (var prompt in input.Prompts
            .Where(p => tenants.ContainsKey(p.TenantId) && projects.Contains((p.TenantId, p.ProjectId)))
            .OrderBy(p => p.Id, StringComparer.Ordinal))
        {
            if (!rolloutsByPrompt.TryGetValue(prompt.Id, out var active) || active.Count == 0)
            {
                continue;
            }
            var environments = active
                .Select(r => new SnapshotPromptEnvironment(r.Environment, r.StableVersion!.Value, r.NewVersion, r.Percent))
                .ToList();
            var versionNumbers = new SortedSet<long>();
            foreach (var r in active)
            {
                versionNumbers.Add(r.StableVersion!.Value);
                if (r.NewVersion is { } next)
                {
                    versionNumbers.Add(next);
                }
            }
            var versions = versionNumbers
                .Select(num => versionsByKey[(prompt.Id, num)])
                .Select(v => new SnapshotPromptVersion(v.Version, JsonSerializer.Deserialize<PromptMessage[]>(v.Messages, Snapshot.Json)!))
                .ToList();
            compiled.Add(new SnapshotPrompt(prompt.Id, prompt.TenantId, prompt.ProjectId, prompt.Name, environments, versions));
        }

        return compiled;
    }
}
