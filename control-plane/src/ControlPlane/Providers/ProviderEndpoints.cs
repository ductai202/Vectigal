using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Tollgate.ControlPlane.Access;
using Tollgate.ControlPlane.Audit;
using Tollgate.ControlPlane.Data;
using Tollgate.ControlPlane.Routing;

namespace Tollgate.ControlPlane.Providers;

public sealed record ProviderOverviewSummary(
    int UsableDeployments,
    int TotalDeployments,
    int NeedsAttention,
    int OutOfFunds,
    int RateLimited,
    int Paused,
    long TotalRemainingMicroUsd,
    long MonthTokensUsed,
    double FreeTokensSharePercent,
    int GatewaysReporting);

public sealed record ProviderAccountSummary(
    string Id,
    string Name,
    string Provider,
    string? CredentialRef,
    string BillingMode,
    bool Enabled,
    long? LowBalanceThresholdMicroUsd,
    long? MonthlyTokenQuota,
    long FundedMicroUsd,
    long LedgerSpentMicroUsd,
    long RemainingMicroUsd,
    long? ExternalRemainingMicroUsd,
    long? ExternalLimitMicroUsd,
    DateTimeOffset? ExternalSyncedAt,
    long MonthTokens,
    long CachedTokens,
    int DeploymentsCount,
    string LiveStatus,
    long? RemainingRequests,
    long? LimitRequests,
    long? RemainingTokens,
    long? LimitTokens,
    string? ResetRequests,
    string? ResetTokens,
    DateTimeOffset? LastSeenAt,
    string? Notes,
    long RowVersion,
    DateTimeOffset UpdatedAt);

public sealed record ProviderDeploymentView(
    string Id,
    string Provider,
    string UpstreamModel,
    string Region,
    string Retention,
    int Priority,
    bool Enabled,
    long InputMicroUsdPerMtok,
    long OutputMicroUsdPerMtok,
    string LiveStatus,
    long? RemainingRequests,
    long? RemainingTokens,
    string? AccountId,
    string? AccountName,
    long? RemainingMicroUsd);

public sealed record ProviderAliasView(
    string Name,
    string Strategy,
    IReadOnlyList<ProviderDeploymentView> Deployments);

public sealed record ProviderOverview(
    long? PolicyVersion,
    string DraftEtag,
    ProviderOverviewSummary Summary,
    IReadOnlyList<ProviderAccountSummary> Accounts,
    IReadOnlyList<string> UnlinkedCredentialRefs,
    IReadOnlyList<ProviderAliasView> Aliases);

public sealed record ProviderCreditEntry(
    string Id,
    string AccountId,
    string EntryType,
    long AmountMicroUsd,
    string? Note,
    string AuthorIssuer,
    string AuthorSubject,
    DateTimeOffset CreatedAt)
{
    public static ProviderCreditEntry Of(ProviderAccountCredit c) =>
        new(c.Id, c.AccountId, c.EntryType, c.AmountMicroUsd, c.Note, c.AuthorIssuer, c.AuthorSubject, c.CreatedAt);
}

public sealed record ProviderAccountDetail(
    ProviderAccountSummary Account,
    IReadOnlyList<ProviderDeploymentView> Deployments,
    IReadOnlyList<ProviderCreditEntry> History);

public sealed record CreateProviderAccount(
    string Name,
    string Provider,
    string? CredentialRef,
    string BillingMode,
    bool? Enabled = null,
    long? LowBalanceThresholdMicroUsd = null,
    long? MonthlyTokenQuota = null,
    string? Notes = null);

public sealed record UpdateProviderAccount(
    string? Name = null,
    string? BillingMode = null,
    bool? Enabled = null,
    long? LowBalanceThresholdMicroUsd = null,
    long? MonthlyTokenQuota = null,
    string? Notes = null);

public sealed record RecordProviderCredit(
    string EntryType,
    long AmountMicroUsd,
    string? Note = null);

public sealed record SyncProviderBalance(
    long RemainingMicroUsd,
    long? LimitMicroUsd = null,
    string? Source = null);

public sealed record RotatePriority(string Id, int Priority);

public sealed record RotateProvider(
    string? Alias = null,
    IReadOnlyList<RotatePriority>? Priorities = null,
    string? DeploymentId = null,
    bool? Enabled = null);

public static class ProviderEndpoints
{
    private static readonly string[] BillingModes = [ProviderAccount.TrackedLedger, ProviderAccount.Free, ProviderAccount.ExternalSynced];
    private static readonly string[] ManualCreditTypes = [ProviderAccountCredit.TopUp, ProviderAccountCredit.Adjustment];

    public static void MapProviders(this IEndpointRouteBuilder admin)
    {
        var group = admin.MapGroup("/providers");
        group.MapGet("/overview", OverviewAsync).RequirePlatform()
            .Produces<ProviderOverview>()
            .WithSummary("Unified overview of provider accounts, credits, live Redis health, and routing aliases");
        group.MapGet("/{id}", DetailAsync).RequirePlatform()
            .Produces<ProviderAccountDetail>().Refuses(404)
            .WithSummary("Get a provider account with linked deployments and append-only credit history");
        group.MapPost("", CreateAsync).RequirePlatform()
            .Produces<ProviderAccountSummary>(201).ProducesValidationProblem().Refuses(409)
            .WithSummary("Create a provider account (never stores raw API keys)");
        group.MapPatch("/{id}", UpdateAsync).RequirePlatform()
            .Produces<ProviderAccountSummary>().ProducesValidationProblem().Refuses(404, 412, 428)
            .WithSummary("Update a provider account; toggling enabled bumps the policy version");
        group.MapPost("/{id}/credits", RecordCreditAsync).RequirePlatform()
            .Produces<ProviderCreditEntry>(201).ProducesValidationProblem().Refuses(404)
            .WithSummary("Record an append-only top-up or adjustment on a provider account");
        group.MapPost("/{id}/balance", SyncBalanceAsync).RequirePlatform()
            .Produces<ProviderAccountSummary>().ProducesValidationProblem().Refuses(404)
            .WithSummary("Record an external balance sync and append a balance_synced entry");
        group.MapPost("/rotate", RotateAsync).RequirePlatform()
            .Produces<PolicyVersionSummary>(201).ProducesValidationProblem().Refuses(404, 409, 412, 428)
            .WithSummary("Atomically update routing draft priorities or deployment enabled state and publish a new PolicyVersion");
    }

    private sealed record DeploymentUsageAgg(string DeploymentId, long TotalCost, long MonthTokens, long CachedTokens);

    private static async Task<Dictionary<string, DeploymentUsageAgg>> ReadUsageByDeploymentAsync(
        ControlPlaneDb db, string month, CancellationToken cancel) =>
        await db.ReadLedgerAggregateAsync(async () =>
        {
            var rows = await db.UsageEntries.IgnoreQueryFilters().AsNoTracking()
                .GroupBy(e => e.DeploymentId)
                .Select(g => new DeploymentUsageAgg(
                    g.Key,
                    g.Sum(e => e.CostMicroUsd),
                    g.Where(e => e.Month == month).Sum(e => e.InputTokens + e.OutputTokens),
                    g.Where(e => e.Month == month).Sum(e => e.CachedInputTokens)))
                .ToListAsync(cancel);
            return rows.ToDictionary(r => r.DeploymentId, StringComparer.Ordinal);
        }, cancel);

    private static async Task<Dictionary<string, long>> ReadFundedByAccountAsync(ControlPlaneDb db, CancellationToken cancel)
    {
        var rows = await db.ProviderAccountCredits.AsNoTracking()
            .Where(c => c.EntryType == ProviderAccountCredit.TopUp || c.EntryType == ProviderAccountCredit.Adjustment)
            .GroupBy(c => c.AccountId)
            .Select(g => new { AccountId = g.Key, Funded = g.Sum(c => c.AmountMicroUsd) })
            .ToListAsync(cancel);
        return rows.ToDictionary(r => r.AccountId, r => r.Funded, StringComparer.Ordinal);
    }

    private static string CurrentMonth() => Clock.Now.ToString("yyyyMM", CultureInfo.InvariantCulture);

    private static ProviderAccountSummary BuildAccountSummary(
        ProviderAccount account,
        long funded,
        IReadOnlyList<Deployment> allDeployments,
        Dictionary<string, DeploymentUsageAgg> usageByDeployment,
        Dictionary<string, DeploymentHealth> healthByDeployment)
    {
        var linked = string.IsNullOrEmpty(account.CredentialRef)
            ? []
            : allDeployments.Where(d => d.CredentialRef == account.CredentialRef).ToList();

        long spent = 0, monthTokens = 0, cachedTokens = 0;
        var healths = new List<DeploymentHealth>(linked.Count);
        foreach (var d in linked)
        {
            if (usageByDeployment.TryGetValue(d.Id, out var u))
            {
                spent += u.TotalCost;
                monthTokens += u.MonthTokens;
                cachedTokens += u.CachedTokens;
            }
            if (healthByDeployment.TryGetValue(d.Id, out var h))
            {
                healths.Add(h);
            }
        }
        var aggHealth = ProviderHealthReader.Aggregate(healths);
        var remaining = account.BillingMode switch
        {
            ProviderAccount.ExternalSynced when account.ExternalRemainingMicroUsd is { } ext => ext,
            ProviderAccount.Free => 0L,
            _ => funded - spent,
        };
        var liveStatus = !account.Enabled ? "paused" : aggHealth.Status;
        return new ProviderAccountSummary(
            account.Id,
            account.Name,
            account.Provider,
            account.CredentialRef,
            account.BillingMode,
            account.Enabled,
            account.LowBalanceThresholdMicroUsd,
            account.MonthlyTokenQuota,
            funded,
            spent,
            remaining,
            account.ExternalRemainingMicroUsd,
            account.ExternalLimitMicroUsd,
            account.ExternalSyncedAt,
            monthTokens,
            cachedTokens,
            linked.Count,
            liveStatus,
            aggHealth.RemainingRequests,
            aggHealth.LimitRequests,
            aggHealth.RemainingTokens,
            aggHealth.LimitTokens,
            aggHealth.ResetRequests,
            aggHealth.ResetTokens,
            aggHealth.LastSeenAt,
            account.Notes,
            account.RowVersion,
            account.UpdatedAt);
    }

    private static async Task<IResult> OverviewAsync(
        ControlPlaneDb db, ProviderHealthReader healthReader, CancellationToken cancel)
    {
        var draft = await db.RoutingDrafts.AsNoTracking().SingleAsync(cancel);
        var currentVersion = await PolicyVersions.CurrentAsync(db, cancel);
        var routing = currentVersion is not null ? PolicyVersions.Routing(currentVersion) : RoutingDocument.From(draft.Content);
        var accounts = await db.ProviderAccounts.AsNoTracking().OrderBy(a => a.Name).ThenBy(a => a.Id).ToListAsync(cancel);
        var fundedByAccount = await ReadFundedByAccountAsync(db, cancel);
        var month = CurrentMonth();
        var usageByDeployment = await ReadUsageByDeploymentAsync(db, month, cancel);
        var deploymentIds = routing.Deployments.Select(d => d.Id).ToList();
        var healthByDeployment = await healthReader.ReadAsync(deploymentIds, cancel);

        var accountSummaries = accounts
            .Select(a => BuildAccountSummary(a, fundedByAccount.GetValueOrDefault(a.Id), routing.Deployments, usageByDeployment, healthByDeployment))
            .ToList();
        var summaryByRef = accountSummaries
            .Where(a => !string.IsNullOrEmpty(a.CredentialRef))
            .ToDictionary(a => a.CredentialRef!, StringComparer.Ordinal);
        var linkedRefs = summaryByRef.Keys.ToHashSet(StringComparer.Ordinal);
        var unlinkedRefs = routing.Deployments
            .Select(d => d.CredentialRef)
            .Where(r => !string.IsNullOrEmpty(r) && !linkedRefs.Contains(r))
            .Distinct(StringComparer.Ordinal)
            .Order(StringComparer.Ordinal)
            .ToList();

        var deploymentsById = routing.Deployments.ToDictionary(d => d.Id, StringComparer.Ordinal);
        var aliases = routing.Aliases
            .OrderBy(a => a.Name, StringComparer.Ordinal)
            .Select(a => new ProviderAliasView(
                a.Name,
                a.Strategy,
                [.. a.Deployments
                    .OrderBy(t => t.Priority)
                    .Where(t => deploymentsById.ContainsKey(t.Id))
                    .Select(t =>
                    {
                        var d = deploymentsById[t.Id];
                        var acct = !string.IsNullOrEmpty(d.CredentialRef) ? summaryByRef.GetValueOrDefault(d.CredentialRef) : null;
                        var enabled = (d.Enabled ?? true) && (acct?.Enabled ?? true);
                        var health = healthByDeployment.GetValueOrDefault(d.Id) ?? DeploymentHealth.Idle;
                        var status = !enabled ? "paused" : health.Status;
                        return new ProviderDeploymentView(
                            d.Id, d.Provider, d.UpstreamModel, d.Region, d.Retention, t.Priority, enabled,
                            d.Price.InputMicroUsdPerMtok, d.Price.OutputMicroUsdPerMtok,
                            status, health.RemainingRequests, health.RemainingTokens,
                            acct?.Id, acct?.Name, acct?.RemainingMicroUsd);
                    })]))
            .ToList();

        int usable = 0, outOfFunds = 0, rateLimited = 0, paused = 0, needsAttention = 0;
        foreach (var d in routing.Deployments)
        {
            var acct = !string.IsNullOrEmpty(d.CredentialRef) ? summaryByRef.GetValueOrDefault(d.CredentialRef) : null;
            var enabled = (d.Enabled ?? true) && (acct?.Enabled ?? true);
            var health = healthByDeployment.GetValueOrDefault(d.Id) ?? DeploymentHealth.Idle;
            if (!enabled)
            {
                paused++;
                continue;
            }
            var st = health.Status.ToLowerInvariant();
            if (st is "out_of_funds" or "insufficient_quota")
            {
                outOfFunds++;
                needsAttention++;
            }
            else if (st == "rate_limited")
            {
                rateLimited++;
                needsAttention++;
            }
            else if (st is "auth_error" or "invalid_key" or "error" or "degraded")
            {
                needsAttention++;
            }
            else
            {
                usable++;
            }
        }
        foreach (var acct in accountSummaries.Where(a => a.Enabled && a.LowBalanceThresholdMicroUsd is { } th && a.BillingMode != ProviderAccount.Free && a.RemainingMicroUsd <= th))
        {
            if (acct.LiveStatus is not ("out_of_funds" or "insufficient_quota" or "rate_limited" or "auth_error" or "invalid_key" or "error" or "degraded"))
            {
                needsAttention++;
            }
        }

        var freeRefs = accountSummaries
            .Where(a => a.BillingMode == ProviderAccount.Free && !string.IsNullOrEmpty(a.CredentialRef))
            .Select(a => a.CredentialRef!)
            .ToHashSet(StringComparer.Ordinal);
        long totalMonthTokens = 0, freeMonthTokens = 0;
        foreach (var d in routing.Deployments)
        {
            if (usageByDeployment.TryGetValue(d.Id, out var u))
            {
                totalMonthTokens += u.MonthTokens;
                if (freeRefs.Contains(d.CredentialRef) || d.Price.InputMicroUsdPerMtok == 0 && d.Price.OutputMicroUsdPerMtok == 0)
                {
                    freeMonthTokens += u.MonthTokens;
                }
            }
        }
        var freeShare = totalMonthTokens == 0 ? 0.0 : Math.Round(freeMonthTokens * 100.0 / totalMonthTokens, 2);
        var gatewaysReporting = healthByDeployment.Values
            .Where(h => h.LastSeenAt.HasValue)
            .Select(h => h.GatewayId ?? "default")
            .Distinct(StringComparer.Ordinal)
            .Count();

        var totalRemaining = accountSummaries
            .Where(a => a.BillingMode != ProviderAccount.Free && a.RemainingMicroUsd > 0)
            .Sum(a => a.RemainingMicroUsd);

        var summary = new ProviderOverviewSummary(
            usable, routing.Deployments.Count, needsAttention, outOfFunds, rateLimited, paused,
            totalRemaining, totalMonthTokens, freeShare, gatewaysReporting);

        return TypedResults.Ok(new ProviderOverview(
            currentVersion?.Version,
            Answers.Tag(draft),
            summary,
            accountSummaries,
            unlinkedRefs,
            aliases));
    }

    private static async Task<(ProviderAccountSummary Summary, List<Deployment> Linked, Dictionary<string, DeploymentHealth> HealthByDeployment)>
        BuildAccountContextAsync(ProviderAccount account, ControlPlaneDb db, ProviderHealthReader healthReader, CancellationToken cancel)
    {
        var draft = await db.RoutingDrafts.AsNoTracking().SingleAsync(cancel);
        var currentVersion = await PolicyVersions.CurrentAsync(db, cancel);
        var routing = currentVersion is not null ? PolicyVersions.Routing(currentVersion) : RoutingDocument.From(draft.Content);
        var linked = string.IsNullOrEmpty(account.CredentialRef)
            ? []
            : routing.Deployments.Where(d => d.CredentialRef == account.CredentialRef).ToList();

        var funded = await db.ProviderAccountCredits.AsNoTracking()
            .Where(c => c.AccountId == account.Id && (c.EntryType == ProviderAccountCredit.TopUp || c.EntryType == ProviderAccountCredit.Adjustment))
            .SumAsync(c => c.AmountMicroUsd, cancel);
        var usageByDeployment = await ReadUsageByDeploymentAsync(db, CurrentMonth(), cancel);
        var healthByDeployment = await healthReader.ReadAsync([.. linked.Select(d => d.Id)], cancel);
        var summary = BuildAccountSummary(account, funded, routing.Deployments, usageByDeployment, healthByDeployment);
        return (summary, linked, healthByDeployment);
    }

    private static async Task<IResult> DetailAsync(
        string id, ControlPlaneDb db, ProviderHealthReader healthReader, HttpResponse response, CancellationToken cancel)
    {
        var account = await db.ProviderAccounts.AsNoTracking().SingleOrDefaultAsync(a => a.Id == id, cancel);
        if (account is null)
        {
            return Answers.NotFound();
        }
        var (summary, linked, healthByDeployment) = await BuildAccountContextAsync(account, db, healthReader, cancel);

        var deployments = linked.Select(d =>
        {
            var enabled = (d.Enabled ?? true) && account.Enabled;
            var health = healthByDeployment.GetValueOrDefault(d.Id) ?? DeploymentHealth.Idle;
            return new ProviderDeploymentView(
                d.Id, d.Provider, d.UpstreamModel, d.Region, d.Retention, 1, enabled,
                d.Price.InputMicroUsdPerMtok, d.Price.OutputMicroUsdPerMtok,
                !enabled ? "paused" : health.Status,
                health.RemainingRequests, health.RemainingTokens,
                account.Id, account.Name, summary.RemainingMicroUsd);
        }).ToList();

        var history = await db.ProviderAccountCredits.AsNoTracking()
            .Where(c => c.AccountId == id)
            .OrderByDescending(c => c.CreatedAt).ThenByDescending(c => c.Id)
            .Take(200)
            .Select(c => ProviderCreditEntry.Of(c))
            .ToListAsync(cancel);

        return Answers.WithVersion(response, account, new ProviderAccountDetail(summary, deployments, history));
    }

    private static async Task<IResult> CreateAsync(
        CreateProviderAccount body, ControlPlaneDb db, AuditLog audit, HttpResponse response, CancellationToken cancel)
    {
        var input = new Input()
            .Text("name", body.Name, 128)
            .Check("provider", RoutingRules.Capabilities.ContainsKey(body.Provider), $"Use {string.Join(", ", RoutingRules.Capabilities.Keys)}.")
            .Check("billing_mode", BillingModes.Contains(body.BillingMode), $"Use {string.Join(", ", BillingModes)}.")
            .Check("low_balance_threshold_micro_usd", body.LowBalanceThresholdMicroUsd is null or >= 0, "Use 0 or more.")
            .Check("monthly_token_quota", body.MonthlyTokenQuota is null or >= 0, "Use 0 or more.")
            .Check("notes", body.Notes is null || body.Notes.Length <= 500, "Use at most 500 characters.");
        if (!string.IsNullOrEmpty(body.CredentialRef))
        {
            input.Check("credential_ref", RoutingRules.IsValidCredentialRef(body.CredentialRef, body.Provider),
                "Use the plain name of a secret on the gateway, never the secret.");
        }
        else if (RoutingRules.RequiresCredential(body.Provider))
        {
            input.Check("credential_ref", false, $"Provider {body.Provider} requires a credential_ref.");
        }
        if (input.Problem is { } problem)
        {
            return problem;
        }
        var normalizedRef = string.IsNullOrEmpty(body.CredentialRef) ? null : body.CredentialRef;
        if (normalizedRef is not null && await db.ProviderAccounts.AnyAsync(a => a.CredentialRef == normalizedRef, cancel))
        {
            return Answers.Conflict("A provider account with this credential_ref already exists.");
        }
        var now = Clock.Now;
        var account = new ProviderAccount
        {
            Id = Ids.New("pac"),
            Name = body.Name.Trim(),
            Provider = body.Provider,
            CredentialRef = normalizedRef,
            BillingMode = body.BillingMode,
            Enabled = body.Enabled ?? true,
            LowBalanceThresholdMicroUsd = body.LowBalanceThresholdMicroUsd,
            MonthlyTokenQuota = body.MonthlyTokenQuota,
            Notes = body.Notes,
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.ProviderAccounts.Add(account);
        audit.Record(null, "provider_account.created", account.Id, new Changes()
            .Set("name", account.Name)
            .Set("provider", account.Provider)
            .Set("credential_ref", account.CredentialRef)
            .Set("billing_mode", account.BillingMode)
            .Set("enabled", account.Enabled));
        await db.SaveChangesAsync(cancel);
        if (!account.Enabled)
        {
            await db.AdvancePolicyAsync(cancel);
        }
        var summary = BuildAccountSummary(account, 0, [], [], []);
        return Answers.CreatedWithVersion(response, account, summary);
    }

    private static async Task<IResult> UpdateAsync(
        string id, UpdateProviderAccount body, ControlPlaneDb db, ProviderHealthReader healthReader, AuditLog audit, HttpContext http, CancellationToken cancel)
    {
        var input = new Input();
        if (body.Name is not null)
        {
            input.Text("name", body.Name, 128);
        }
        if (body.BillingMode is not null)
        {
            input.Check("billing_mode", BillingModes.Contains(body.BillingMode), $"Use {string.Join(", ", BillingModes)}.");
        }
        if (body.LowBalanceThresholdMicroUsd is < 0)
        {
            input.Check("low_balance_threshold_micro_usd", false, "Use 0 or more.");
        }
        if (body.MonthlyTokenQuota is < 0)
        {
            input.Check("monthly_token_quota", false, "Use 0 or more.");
        }
        if (body.Notes is { Length: > 500 })
        {
            input.Check("notes", false, "Use at most 500 characters.");
        }
        if (input.Problem is { } problem)
        {
            return problem;
        }
        var account = await db.ProviderAccounts.SingleOrDefaultAsync(a => a.Id == id, cancel);
        if (account is null)
        {
            return Answers.NotFound();
        }
        if (Answers.CheckVersion(http.Request, account) is { } refusal)
        {
            return refusal;
        }
        var changes = new Changes();
        var enabledChanged = false;
        if (body.Name is not null && body.Name.Trim() != account.Name)
        {
            changes.Set("name", body.Name.Trim(), account.Name);
            account.Name = body.Name.Trim();
        }
        if (body.BillingMode is not null && body.BillingMode != account.BillingMode)
        {
            changes.Set("billing_mode", body.BillingMode, account.BillingMode);
            account.BillingMode = body.BillingMode;
        }
        if (body.Enabled is { } nextEnabled && nextEnabled != account.Enabled)
        {
            changes.Set("enabled", nextEnabled, account.Enabled);
            account.Enabled = nextEnabled;
            enabledChanged = true;
        }
        if (body.LowBalanceThresholdMicroUsd is not null && body.LowBalanceThresholdMicroUsd != account.LowBalanceThresholdMicroUsd)
        {
            changes.Set("low_balance_threshold_micro_usd", body.LowBalanceThresholdMicroUsd, account.LowBalanceThresholdMicroUsd);
            account.LowBalanceThresholdMicroUsd = body.LowBalanceThresholdMicroUsd;
        }
        if (body.MonthlyTokenQuota is not null && body.MonthlyTokenQuota != account.MonthlyTokenQuota)
        {
            changes.Set("monthly_token_quota", body.MonthlyTokenQuota, account.MonthlyTokenQuota);
            account.MonthlyTokenQuota = body.MonthlyTokenQuota;
        }
        if (body.Notes is not null && body.Notes != account.Notes)
        {
            changes.Set("notes", body.Notes, account.Notes);
            account.Notes = body.Notes;
        }
        if (changes.Any)
        {
            account.UpdatedAt = Clock.Now;
            audit.Record(null, "provider_account.updated", account.Id, changes);
            await db.SaveChangesAsync(cancel);
            if (enabledChanged)
            {
                await db.AdvancePolicyAsync(cancel);
            }
        }
        var (summary, _, _) = await BuildAccountContextAsync(account, db, healthReader, cancel);
        return Answers.WithVersion(http.Response, account, summary);
    }

    private static async Task<IResult> RecordCreditAsync(
        string id, RecordProviderCredit body, ControlPlaneDb db, AuditLog audit, HttpContext http, CancellationToken cancel)
    {
        var input = new Input()
            .Check("entry_type", ManualCreditTypes.Contains(body.EntryType), $"Use {string.Join(", ", ManualCreditTypes)}.")
            .Check("amount_micro_usd", body.EntryType != ProviderAccountCredit.TopUp || body.AmountMicroUsd > 0, "A top_up must be positive.")
            .Check("note", body.Note is null || body.Note.Length <= 300, "Use at most 300 characters.");
        if (input.Problem is { } problem)
        {
            return problem;
        }
        var account = await db.ProviderAccounts.AsNoTracking().SingleOrDefaultAsync(a => a.Id == id, cancel);
        if (account is null)
        {
            return Answers.NotFound();
        }
        var caller = Caller.From(http.User)!;
        var entry = new ProviderAccountCredit
        {
            Id = Ids.New("pcr"),
            AccountId = id,
            EntryType = body.EntryType,
            AmountMicroUsd = body.AmountMicroUsd,
            Note = body.Note,
            AuthorIssuer = caller.Issuer,
            AuthorSubject = caller.Subject,
            CreatedAt = Clock.Now,
        };
        db.ProviderAccountCredits.Add(entry);
        audit.Record(null, "provider_account.credit_recorded", id, new Changes()
            .Set("credit_id", entry.Id)
            .Set("entry_type", entry.EntryType)
            .Set("amount_micro_usd", entry.AmountMicroUsd));
        await db.SaveChangesAsync(cancel);
        return TypedResults.Created((string?)null, ProviderCreditEntry.Of(entry));
    }

    private static async Task<IResult> SyncBalanceAsync(
        string id, SyncProviderBalance body, ControlPlaneDb db, ProviderHealthReader healthReader, AuditLog audit, HttpContext http, CancellationToken cancel)
    {
        var input = new Input()
            .Check("remaining_micro_usd", body.RemainingMicroUsd >= 0, "Use 0 or more.")
            .Check("limit_micro_usd", body.LimitMicroUsd is null or >= 0, "Use 0 or more.")
            .Check("source", body.Source is null || body.Source.Length <= 300, "Use at most 300 characters.");
        if (input.Problem is { } problem)
        {
            return problem;
        }
        var account = await db.ProviderAccounts.SingleOrDefaultAsync(a => a.Id == id, cancel);
        if (account is null)
        {
            return Answers.NotFound();
        }
        var now = Clock.Now;
        var caller = Caller.From(http.User)!;
        var changes = new Changes()
            .Set("external_remaining_micro_usd", body.RemainingMicroUsd, account.ExternalRemainingMicroUsd);
        account.ExternalRemainingMicroUsd = body.RemainingMicroUsd;
        if (body.LimitMicroUsd is not null)
        {
            changes.Set("external_limit_micro_usd", body.LimitMicroUsd, account.ExternalLimitMicroUsd);
            account.ExternalLimitMicroUsd = body.LimitMicroUsd;
        }
        account.ExternalSyncedAt = now;
        account.UpdatedAt = now;

        var entry = new ProviderAccountCredit
        {
            Id = Ids.New("pcr"),
            AccountId = id,
            EntryType = ProviderAccountCredit.BalanceSynced,
            AmountMicroUsd = body.RemainingMicroUsd,
            Note = body.Source,
            AuthorIssuer = caller.Issuer,
            AuthorSubject = caller.Subject,
            CreatedAt = now,
        };
        db.ProviderAccountCredits.Add(entry);
        audit.Record(null, "provider_account.balance_synced", id, changes);
        await db.SaveChangesAsync(cancel);

        var (summary, _, _) = await BuildAccountContextAsync(account, db, healthReader, cancel);
        return Answers.WithVersion(http.Response, account, summary);
    }

    private static async Task<IResult> RotateAsync(
        RotateProvider body, ControlPlaneDb db, AuditLog audit, HttpContext http, CancellationToken cancel)
    {
        var isAliasMode = !string.IsNullOrEmpty(body.Alias) && body.Priorities is { Count: > 0 };
        var isDeploymentMode = !string.IsNullOrEmpty(body.DeploymentId) && body.Enabled is not null;
        if (isAliasMode == isDeploymentMode)
        {
            return TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                ["rotate"] = ["Provide either (alias + priorities) or (deployment_id + enabled), not both."],
            });
        }
        if (isAliasMode && body.Priorities!.Select(p => p.Id).Distinct(StringComparer.Ordinal).Count() != body.Priorities!.Count)
        {
            return TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                ["priorities"] = ["Duplicate deployment id in priorities."],
            });
        }

        var draftRow = await db.RoutingDrafts.SingleAsync(cancel);
        if (Answers.CheckVersion(http.Request, draftRow) is { } refusal)
        {
            return refusal;
        }

        // First, because it makes other publishers wait. What is read after it cannot change any more.
        var version = await db.AdvancePolicyAsync(cancel);
        var current = await PolicyVersions.CurrentAsync(db, cancel);
        var currentDoc = PolicyVersions.Routing(current);
        var draftDoc = RoutingDocument.From(draftRow.Content);
        if (RoutingDiff.Between(currentDoc, draftDoc).Count > 0)
        {
            return Answers.Conflict("There are unpublished routing draft edits. Publish or discard them before rotating providers.");
        }
        RoutingDocument nextDoc;

        if (isAliasMode)
        {
            var aliasIndex = -1;
            for (var i = 0; i < draftDoc.Aliases.Count; i++)
            {
                if (draftDoc.Aliases[i].Name == body.Alias)
                {
                    aliasIndex = i;
                    break;
                }
            }
            if (aliasIndex < 0)
            {
                return Answers.NotFound();
            }
            var targetAlias = draftDoc.Aliases[aliasIndex];
            var priorityMap = body.Priorities!.ToDictionary(p => p.Id, p => p.Priority, StringComparer.Ordinal);
            if (body.Priorities!.Count != targetAlias.Deployments.Count
                || targetAlias.Deployments.Any(t => !priorityMap.ContainsKey(t.Id))
                || priorityMap.Values.Any(p => p < 1))
            {
                return TypedResults.ValidationProblem(new Dictionary<string, string[]>
                {
                    ["priorities"] = ["Provide every existing deployment id in the alias with a priority of 1 or more."],
                });
            }
            var updatedTargets = targetAlias.Deployments
                .Select(t => t with { Priority = priorityMap[t.Id] })
                .OrderBy(t => t.Priority)
                .ToList();
            var updatedAliases = draftDoc.Aliases.ToList();
            updatedAliases[aliasIndex] = targetAlias with { Deployments = updatedTargets };
            nextDoc = draftDoc with { Aliases = updatedAliases };
        }
        else
        {
            var depIndex = -1;
            for (var i = 0; i < draftDoc.Deployments.Count; i++)
            {
                if (draftDoc.Deployments[i].Id == body.DeploymentId)
                {
                    depIndex = i;
                    break;
                }
            }
            if (depIndex < 0)
            {
                return Answers.NotFound();
            }
            var updatedDeps = draftDoc.Deployments.ToList();
            var dep = updatedDeps[depIndex];
            updatedDeps[depIndex] = dep with { Enabled = body.Enabled!.Value ? null : false };
            nextDoc = draftDoc with { Deployments = updatedDeps };
        }

        if (RoutingRules.Check(nextDoc with { Deployments = [.. nextDoc.Deployments.Select(RoutingDiff.WithoutPriceVersion)] }).Problem is { } problem)
        {
            return problem;
        }

        var changes = RoutingDiff.Between(currentDoc, nextDoc);
        if (changes.Count == 0)
        {
            return Answers.Conflict("This is already the routing in force.");
        }

        var now = Clock.Now;
        var caller = Caller.From(http.User)!;
        draftRow.Content = nextDoc.ToJson();
        draftRow.UpdatedAt = now;

        var policyRow = new PolicyVersion
        {
            Version = version,
            Content = RoutingDiff.WithPriceVersions(nextDoc, currentDoc, version).ToJson(),
            PublisherIssuer = caller.Issuer,
            PublisherSubject = caller.Subject,
            PublishedAt = now,
            RolledBackFrom = null,
        };
        db.PolicyVersions.Add(policyRow);
        audit.Record(null, "routing.published", version.ToString(CultureInfo.InvariantCulture),
            changes.Aggregate(new Changes(), (all, c) => all.Set($"{c.Kind}.{c.Id}", c.To, c.From)));
        await db.SaveChangesAsync(cancel);
        return TypedResults.Created((string?)null, PolicyVersionSummary.Of(policyRow));
    }
}
