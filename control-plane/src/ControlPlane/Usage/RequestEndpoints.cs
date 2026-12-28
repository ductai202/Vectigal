using Microsoft.EntityFrameworkCore;
using Tollgate.ControlPlane.Access;
using Tollgate.ControlPlane.Data;

namespace Tollgate.ControlPlane.Usage;

/// <summary>One attempt that was charged. Cost and tokens include every correction.</summary>
/// <param name="Uncertain">It is charged with its estimate, because nobody knows what the provider did.</param>
/// <param name="Corrected">The first charge was replaced later.</param>
public sealed record ChargedAttempt(int AttemptNo, string DeploymentId, string Outcome, string Basis, bool Uncertain, bool Corrected,
    long InputTokens, long OutputTokens, long EstimatedInputTokens, long EstimatedOutputTokens, long CostMicroUsd, long PriceVersion, DateTimeOffset OccurredAt);

public sealed record RequestView(string RequestId, string ProjectId, string ApiKeyId, string Alias, long PolicyVersion, string? TraceId,
    string? PromptId, long? PromptVersion, long CostMicroUsd, IReadOnlyList<ChargedAttempt> Attempts);

public static class RequestEndpoints
{
    public static void MapRequests(this IEndpointRouteBuilder admin) =>
        admin.MapGet("/tenants/{tenant}/requests/{request}", GetAsync).RequireRole(TenantRole.TenantViewer)
            .Produces<RequestView>().Refuses(404)
            .WithSummary("Show what one request was charged. An attempt that cost nothing is not in the ledger, so its number is missing here");

    private static async Task<IResult> GetAsync(string tenant, string request, ControlPlaneDb db, CancellationToken cancel)
    {
        var entries = await db.UsageEntries.AsNoTracking().Where(e => e.TenantId == tenant && e.RequestId == request)
            .OrderBy(e => e.AttemptNo).ThenBy(e => e.Sequence).ToListAsync(cancel);
        var attempts = entries.GroupBy(e => e.AttemptNo).Select(Attempt).ToList();
        if (attempts.Count == 0)
        {
            return Answers.NotFound();
        }
        var last = entries[^1];
        var prompt = entries.Find(e => e.PromptId is not null);
        return TypedResults.Ok(new RequestView(request, last.ProjectId, last.ApiKeyId, last.Alias, last.PolicyVersion,
            entries.Find(e => e.TraceId is not null)?.TraceId, prompt?.PromptId, prompt?.PromptVersion, attempts.Sum(a => a.CostMicroUsd), attempts));
    }

    private static ChargedAttempt Attempt(IGrouping<int, UsageEntry> entries)
    {
        // An adjustment is only accepted after its charge, but the recorder may store them in any order.
        var charge = entries.FirstOrDefault(e => e.Kind != UsageEntry.Adjustment) ?? entries.First();
        var last = entries.Last();
        var corrected = last.Kind == UsageEntry.Adjustment;
        return new(charge.AttemptNo, charge.DeploymentId, last.Outcome, last.Basis, charge.Kind == UsageEntry.UncertainHold && !corrected, corrected,
            entries.Sum(e => e.InputTokens), entries.Sum(e => e.OutputTokens), charge.EstimatedInputTokens, charge.EstimatedOutputTokens,
            entries.Sum(e => e.CostMicroUsd), charge.PriceVersion, charge.OccurredAt);
    }
}
