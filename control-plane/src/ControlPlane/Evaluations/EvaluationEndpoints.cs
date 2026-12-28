using System.ComponentModel;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Tollgate.ControlPlane.Access;
using Tollgate.ControlPlane.Audit;
using Tollgate.ControlPlane.Data;
using HttpJsonOptions = Microsoft.AspNetCore.Http.Json.JsonOptions;

namespace Tollgate.ControlPlane.Evaluations;

public static partial class EvaluationEndpoints
{
    public const int MaxBodyBytes = 1_048_576;
    public const int MaxTotalRuns = 3000;

    private static readonly HashSet<string> ValidStatuses = new(StringComparer.Ordinal)
    {
        "passed",
        "failed",
        "error",
    };

    private static readonly HashSet<string> ValidCheckKinds = new(StringComparer.Ordinal)
    {
        "exact",
        "contains",
        "not_contains",
        "json_schema",
        "tool_call",
        "max_latency_ms",
        "finish_reason",
    };

    private static readonly HashSet<string> ValidEnvironments = new(StringComparer.Ordinal)
    {
        "development",
        "staging",
        "production",
    };

    private static readonly JsonSerializerOptions StorageJson = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
    };

    public static void MapEvaluations(this IEndpointRouteBuilder admin)
    {
        const string evaluations = "/tenants/{tenant}/projects/{project}/evaluations";
        const string evaluation = evaluations + "/{evaluation}";

        admin.MapGet(evaluations, ListAsync).RequireRole(TenantRole.TenantViewer)
            .Produces<Page<EvaluationSummary>>().ProducesValidationProblem().Refuses(404)
            .WithSummary("List stored evaluation runs for a project, newest first, with live cost from the ledger");
        admin.MapPost(evaluations, UploadAsync).RequireRole(TenantRole.TenantAdmin)
            .WithMetadata(new RequestSizeLimitAttribute(MaxBodyBytes))
            .Accepts<UploadEvaluation>("application/json")
            .Produces<EvaluationView>(201).ProducesValidationProblem().Refuses(404, 413)
            .WithSummary("Store an evaluation run without questions or answers (max 1 MiB, max 3000 runs)");
        admin.MapGet(evaluation, GetAsync).RequireRole(TenantRole.TenantViewer)
            .Produces<EvaluationView>().Refuses(404)
            .WithSummary("Get a stored evaluation run with case details and live cost from the ledger");
        admin.MapGet(evaluation + "/compare/{other}", CompareAsync).RequireRole(TenantRole.TenantViewer)
            .Produces<EvaluationCompareView>().Refuses(404, 409)
            .WithSummary("Compare two evaluation runs of the same test set, listing worse cases first and errors apart");
    }

    private static async Task<IResult> ListAsync(
        string tenant,
        string project,
        [AsParameters] PageRequest page,
        [FromQuery(Name = "test_set_sha256"), Description("Optional 64-character lowercase hex SHA-256 of the test set.")] string? testSetSha256,
        ControlPlaneDb db,
        CancellationToken cancel)
    {
        var size = page.Limit ?? PageRequest.Default;
        var input = new Input()
            .Check("limit", size is >= 1 and <= PageRequest.Most, $"Use 1 to {PageRequest.Most}.")
            .Check("cursor", page.Cursor is null || Ids.IsValid(page.Cursor), "Use next_cursor of the page before.")
            .Check("test_set_sha256", testSetSha256 is null || Sha256Pattern().IsMatch(testSetSha256), "Use 64 lowercase hexadecimal characters.");
        if (input.Problem is { } problem)
        {
            return problem;
        }
        if (!await db.Projects.AnyAsync(p => p.TenantId == tenant && p.Id == project, cancel))
        {
            return Answers.NotFound();
        }

        var query = db.Evaluations.AsNoTracking().Where(e => e.TenantId == tenant && e.ProjectId == project);
        if (testSetSha256 is not null)
        {
            query = query.Where(e => e.TestSetSha256 == testSetSha256);
        }
        if (page.Cursor is { } cursor)
        {
            var cursorCreatedAt = await db.Evaluations.AsNoTracking()
                .Where(e => e.TenantId == tenant && e.ProjectId == project && e.Id == cursor)
                .Select(e => (DateTimeOffset?)e.CreatedAt)
                .SingleOrDefaultAsync(cancel);
            query = cursorCreatedAt is { } at
                ? query.Where(e => e.CreatedAt < at || (e.CreatedAt == at && string.Compare(e.Id, cursor) < 0))
                : query.Where(e => string.Compare(e.Id, cursor) < 0);
        }

        var found = await query.OrderByDescending(e => e.CreatedAt).ThenByDescending(e => e.Id).Take(size + 1).ToListAsync(cancel);
        var slice = found.Take(size).ToList();
        var casesByEval = slice.ToDictionary(e => e.Id, e => DeserializeCases(e.Results), StringComparer.Ordinal);
        var costs = await LookupCostsAsync(db, tenant, project, casesByEval.Values, cancel);
        var items = slice.ConvertAll(e => BuildSummary(e, casesByEval[e.Id], costs));
        return TypedResults.Ok(new Page<EvaluationSummary>(items, found.Count > size ? slice[^1].Id : null));
    }

    private static async Task<IResult> UploadAsync(
        string tenant,
        string project,
        HttpContext http,
        ControlPlaneDb db,
        AuditLog audit,
        IOptions<HttpJsonOptions> jsonOptions,
        CancellationToken cancel)
    {
        if (http.Request.ContentLength > MaxBodyBytes)
        {
            return PayloadTooLarge();
        }

        byte[] payloadBytes;
        using (var buffer = new MemoryStream())
        {
            var chunk = new byte[16 * 1024];
            var total = 0;
            while (true)
            {
                var read = await http.Request.Body.ReadAsync(chunk, cancel);
                if (read == 0)
                {
                    break;
                }
                total += read;
                if (total > MaxBodyBytes)
                {
                    return PayloadTooLarge();
                }
                buffer.Write(chunk, 0, read);
            }
            payloadBytes = buffer.ToArray();
        }

        if (payloadBytes.Length == 0)
        {
            return TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                ["$"] = ["Request body must be a JSON object."],
            });
        }

        UploadEvaluation? body;
        try
        {
            body = JsonSerializer.Deserialize<UploadEvaluation>(payloadBytes, jsonOptions.Value.SerializerOptions);
        }
        catch (JsonException json)
        {
            var field = string.IsNullOrEmpty(json.Path) || json.Path == "$" ? "$" : json.Path.TrimStart('$').TrimStart('.');
            return TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                [field] = ["This JSON field is missing, unknown, or has the wrong type."],
            });
        }

        if (body is null)
        {
            return TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                ["$"] = ["Request body must be a JSON object."],
            });
        }

        if (ValidateUpload(body).Problem is { } problem)
        {
            return problem;
        }
        if (!await db.Projects.AnyAsync(p => p.TenantId == tenant && p.Id == project, cancel))
        {
            return Answers.NotFound();
        }

        var normalizedCases = NormalizeCases(body.Cases);
        var passedCases = normalizedCases.Count(c => c.Status == "passed");
        var failedCases = normalizedCases.Count(c => c.Status == "failed");
        var errorCases = normalizedCases.Count(c => c.Status == "error");
        var totalRequests = normalizedCases.Sum(c => c.Runs.Count);
        var medianLatencyMs = ComputeMedianLatencyMs(normalizedCases);
        var caller = Caller.From(http.User)!;

        var row = new Evaluation
        {
            Id = Ids.New("evl"),
            TenantId = tenant,
            ProjectId = project,
            TestSetName = body.TestSetName,
            TestSetSha256 = body.TestSetSha256,
            Model = body.Model,
            PromptId = body.PromptId,
            PromptEnvironment = body.PromptEnvironment,
            PromptVersion = body.PromptVersion,
            Repeat = body.Repeat,
            Incomplete = body.Incomplete,
            StopReason = body.StopReason,
            TotalCases = normalizedCases.Count,
            PassedCases = passedCases,
            FailedCases = failedCases,
            ErrorCases = errorCases,
            TotalRequests = totalRequests,
            MedianLatencyMs = medianLatencyMs,
            StartedAt = body.StartedAt,
            FinishedAt = body.FinishedAt,
            UploaderIssuer = caller.Issuer,
            UploaderSubject = caller.Subject,
            CreatedAt = Clock.Now,
            Results = JsonSerializer.Serialize(new StoredEvaluationResults(normalizedCases), StorageJson),
        };
        db.Evaluations.Add(row);

        var changes = new Changes()
            .Set("evaluation_id", row.Id)
            .Set("project_id", project)
            .Set("test_set_name", row.TestSetName)
            .Set("test_set_sha256", row.TestSetSha256)
            .Set("model", row.Model)
            .Set("prompt_id", row.PromptId)
            .Set("prompt_version", row.PromptVersion)
            .Set("total_cases", row.TotalCases)
            .Set("passed_cases", row.PassedCases)
            .Set("failed_cases", row.FailedCases)
            .Set("error_cases", row.ErrorCases)
            .Set("incomplete", row.Incomplete);
        audit.Record(tenant, "evaluation.uploaded", row.Id, changes);
        await db.SaveChangesAsync(cancel);

        var costs = await LookupCostsAsync(db, tenant, project, [normalizedCases], cancel);
        var view = BuildView(row, normalizedCases, costs);
        return TypedResults.Created($"/admin/v1/tenants/{tenant}/projects/{project}/evaluations/{row.Id}", view);
    }

    private static async Task<IResult> GetAsync(
        string tenant,
        string project,
        string evaluation,
        ControlPlaneDb db,
        CancellationToken cancel)
    {
        var row = await db.Evaluations.AsNoTracking()
            .SingleOrDefaultAsync(e => e.TenantId == tenant && e.ProjectId == project && e.Id == evaluation, cancel);
        if (row is null)
        {
            return Answers.NotFound();
        }
        var cases = DeserializeCases(row.Results);
        var costs = await LookupCostsAsync(db, tenant, project, [cases], cancel);
        return TypedResults.Ok(BuildView(row, cases, costs));
    }

    private static async Task<IResult> CompareAsync(
        string tenant,
        string project,
        string evaluation,
        string other,
        ControlPlaneDb db,
        CancellationToken cancel)
    {
        string[] wanted = evaluation == other ? [evaluation] : [evaluation, other];
        var rows = await db.Evaluations.AsNoTracking()
            .Where(e => e.TenantId == tenant && e.ProjectId == project && wanted.Contains(e.Id))
            .ToDictionaryAsync(e => e.Id, StringComparer.Ordinal, cancel);
        if (!rows.TryGetValue(evaluation, out var baselineRow) || !rows.TryGetValue(other, out var candidateRow))
        {
            return Answers.NotFound();
        }
        if (!string.Equals(baselineRow.TestSetSha256, candidateRow.TestSetSha256, StringComparison.Ordinal))
        {
            return Answers.Conflict("Cannot compare evaluations from different test sets. Both runs must have the same test_set_sha256.");
        }

        var baselineCases = DeserializeCases(baselineRow.Results);
        var candidateCases = DeserializeCases(candidateRow.Results);
        var costs = await LookupCostsAsync(db, tenant, project, [baselineCases, candidateCases], cancel);

        var baselineSummary = BuildSummary(baselineRow, baselineCases, costs);
        var candidateSummary = BuildSummary(candidateRow, candidateCases, costs);

        var baselineById = baselineCases.ToDictionary(c => c.Id, StringComparer.Ordinal);
        var candidateById = candidateCases.ToDictionary(c => c.Id, StringComparer.Ordinal);

        var orderedIds = new List<string>(baselineCases.Count);
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var c in baselineCases)
        {
            if (seen.Add(c.Id))
            {
                orderedIds.Add(c.Id);
            }
        }
        foreach (var c in candidateCases)
        {
            if (seen.Add(c.Id))
            {
                orderedIds.Add(c.Id);
            }
        }

        var worse = new List<ComparedCase>();
        var better = new List<ComparedCase>();
        var errors = new List<ComparedCase>();
        var unchangedPassed = 0;
        var unchangedFailed = 0;

        foreach (var id in orderedIds)
        {
            baselineById.TryGetValue(id, out var a);
            candidateById.TryGetValue(id, out var b);
            var aStatus = a?.Status;
            var bStatus = b?.Status;

            if (aStatus == "error" || bStatus == "error" || a is null || b is null)
            {
                errors.Add(BuildComparedCase(id, "error", a, b));
            }
            else if (aStatus == "passed" && bStatus == "failed")
            {
                worse.Add(BuildComparedCase(id, "worse", a, b));
            }
            else if (aStatus == "failed" && bStatus == "passed")
            {
                better.Add(BuildComparedCase(id, "better", a, b));
            }
            else if (aStatus == "passed" && bStatus == "passed")
            {
                unchangedPassed++;
            }
            else if (aStatus == "failed" && bStatus == "failed")
            {
                unchangedFailed++;
            }
        }

        List<ComparedCase> changedCases = [.. worse, .. better, .. errors];

        return TypedResults.Ok(new EvaluationCompareView(
            candidateRow.TestSetName,
            baselineRow.TestSetSha256,
            baselineSummary,
            candidateSummary,
            worse,
            better,
            errors,
            changedCases,
            unchangedPassed,
            unchangedFailed,
            candidateSummary.CostMicroUsd - baselineSummary.CostMicroUsd,
            candidateSummary.MedianLatencyMs - baselineSummary.MedianLatencyMs));
    }

    private static Input ValidateUpload(UploadEvaluation body)
    {
        var input = new Input()
            .Check("schema_version", body.SchemaVersion == 1, "Only schema_version 1 is supported.")
            .Check("test_set_name", IsRequiredText(body.TestSetName, 200), "Use 1 to 200 characters, without spaces at the ends or control characters.")
            .Check("test_set_sha256", body.TestSetSha256 is not null && Sha256Pattern().IsMatch(body.TestSetSha256), "Use 64 lowercase hexadecimal characters.")
            .Check("model", IsRequiredText(body.Model, 200), "Use 1 to 200 characters, without spaces at the ends or control characters.")
            .Check("prompt_id", body.PromptId is null || IsRequiredText(body.PromptId, 100), "Use 1 to 100 characters, without spaces at the ends or control characters.")
            .Check("prompt_environment", body.PromptEnvironment is null || ValidEnvironments.Contains(body.PromptEnvironment), "Use development, staging, or production.")
            .Check("prompt_version", body.PromptVersion is null or >= 1, "Use version 1 or higher.")
            .Check("repeat", body.Repeat >= 1, "Use 1 or higher.")
            .Check("stop_reason", body.StopReason is null || (body.StopReason.Length <= 200 && !body.StopReason.Any(char.IsControl)), "Use at most 200 characters without control characters.")
            .Check("finished_at", body.FinishedAt >= body.StartedAt, "finished_at must not be earlier than started_at.")
            .Check("cases", body.Cases is { Count: >= 1 }, "Provide at least one case.");

        if (body.Cases is null || body.Cases.Count == 0)
        {
            return input;
        }

        if (body.Repeat >= 1 && (long)body.Cases.Count * body.Repeat > MaxTotalRuns)
        {
            input.Check("cases", false, $"cases.length * repeat must be at most {MaxTotalRuns}.");
        }

        var seenIds = new HashSet<string>(StringComparer.Ordinal);
        var totalRuns = 0;

        for (var i = 0; i < body.Cases.Count; i++)
        {
            var c = body.Cases[i];
            var prefix = $"cases[{i}]";
            input
                .Check($"{prefix}.id", IsRequiredText(c.Id, 200), "Use 1 to 200 characters, without spaces at the ends or control characters.")
                .Check($"{prefix}.status", c.Status is not null && ValidStatuses.Contains(c.Status), "Use passed, failed, or error.")
                .Check($"{prefix}.passed_runs", c.PassedRuns >= 0, "Use 0 or higher.")
                .Check($"{prefix}.failed_runs", c.FailedRuns >= 0, "Use 0 or higher.")
                .Check($"{prefix}.error_runs", c.ErrorRuns >= 0, "Use 0 or higher.")
                .Check($"{prefix}.median_latency_ms", c.MedianLatencyMs >= 0, "Use 0 or higher.");

            if (c.Id is not null && !seenIds.Add(c.Id))
            {
                input.Check($"{prefix}.id", false, "Case IDs must be unique within an evaluation.");
            }

            if (c.Runs is null)
            {
                input.Check($"{prefix}.runs", false, "Runs must be an array.");
                continue;
            }

            totalRuns += c.Runs.Count;
            if (totalRuns > MaxTotalRuns)
            {
                input.Check("cases", false, $"Total runs across all cases must be at most {MaxTotalRuns}.");
                break;
            }

            for (var j = 0; j < c.Runs.Count; j++)
            {
                var r = c.Runs[j];
                var rPrefix = $"{prefix}.runs[{j}]";
                input
                    .Check($"{rPrefix}.attempt", r.Attempt >= 1, "Use 1 or higher.")
                    .Check($"{rPrefix}.status", r.Status is not null && ValidStatuses.Contains(r.Status), "Use passed, failed, or error.")
                    .Check($"{rPrefix}.latency_ms", r.LatencyMs >= 0, "Use 0 or higher.")
                    .Check($"{rPrefix}.request_id", string.IsNullOrEmpty(r.RequestId) || (r.RequestId.Length <= 128 && !r.RequestId.Any(char.IsControl)), "Use at most 128 characters without control characters.")
                    .Check($"{rPrefix}.prompt_version", r.PromptVersion is null or >= 1, "Use version 1 or higher.")
                    .Check($"{rPrefix}.error_code", r.ErrorCode is null || (r.ErrorCode.Length <= 100 && !r.ErrorCode.Any(char.IsControl)), "Use at most 100 characters without control characters.");

                if (r.Checks is not null)
                {
                    for (var k = 0; k < r.Checks.Count; k++)
                    {
                        var chk = r.Checks[k];
                        var cPrefix = $"{rPrefix}.checks[{k}]";
                        input
                            .Check($"{cPrefix}.kind", chk.Kind is not null && ValidCheckKinds.Contains(chk.Kind),
                                "Use exact, contains, not_contains, json_schema, tool_call, max_latency_ms, or finish_reason.")
                            .Check($"{cPrefix}.detail", chk.Detail is null || (chk.Detail.Length <= 256 && !chk.Detail.Any(char.IsControl)), "Use at most 256 characters without control characters.");
                    }
                }
            }
        }

        return input;
    }

    private static List<EvaluationCase> NormalizeCases(IReadOnlyList<EvaluationCase> cases) =>
        [.. cases.Select(c => c with
        {
            Runs = [.. c.Runs.Select(r => r with
            {
                RequestId = string.IsNullOrEmpty(r.RequestId) ? null : r.RequestId,
                Checks = r.Checks ?? [],
            })],
        })];

    private static IReadOnlyList<EvaluationCase> DeserializeCases(string json) =>
        JsonSerializer.Deserialize<StoredEvaluationResults>(json, StorageJson)?.Cases ?? [];

    private static int ComputeMedianLatencyMs(IReadOnlyList<EvaluationCase> cases)
    {
        var latencies = new List<int>();
        foreach (var c in cases)
        {
            foreach (var r in c.Runs)
            {
                latencies.Add(r.LatencyMs);
            }
        }
        if (latencies.Count == 0)
        {
            return 0;
        }
        latencies.Sort();
        var mid = latencies.Count / 2;
        return latencies.Count % 2 == 1
            ? latencies[mid]
            : (int)(((long)latencies[mid - 1] + latencies[mid]) / 2);
    }

    private static async Task<Dictionary<string, long>> LookupCostsAsync(
        ControlPlaneDb db,
        string tenant,
        string project,
        IEnumerable<IReadOnlyList<EvaluationCase>> caseSets,
        CancellationToken cancel)
    {
        var requestIds = new HashSet<string>(StringComparer.Ordinal);
        foreach (var cases in caseSets)
        {
            foreach (var c in cases)
            {
                foreach (var r in c.Runs)
                {
                    if (!string.IsNullOrEmpty(r.RequestId))
                    {
                        requestIds.Add(r.RequestId);
                    }
                }
            }
        }
        if (requestIds.Count == 0)
        {
            return [];
        }

        var idArray = requestIds.ToArray();
        return await db.UsageEntries.AsNoTracking()
            .Where(e => e.TenantId == tenant && e.ProjectId == project && idArray.Contains(e.RequestId))
            .GroupBy(e => e.RequestId)
            .Select(g => new { RequestId = g.Key, Cost = g.Sum(e => e.CostMicroUsd) })
            .ToDictionaryAsync(x => x.RequestId, x => x.Cost, StringComparer.Ordinal, cancel);
    }

    private static (long CostMicroUsd, int Found) SumCost(IReadOnlyList<EvaluationCase> cases, Dictionary<string, long> costsByRequest)
    {
        if (costsByRequest.Count == 0)
        {
            return (0, 0);
        }
        var seen = new HashSet<string>(StringComparer.Ordinal);
        long total = 0;
        var found = 0;
        foreach (var c in cases)
        {
            foreach (var r in c.Runs)
            {
                if (!string.IsNullOrEmpty(r.RequestId) && seen.Add(r.RequestId) && costsByRequest.TryGetValue(r.RequestId, out var cost))
                {
                    total += cost;
                    found++;
                }
            }
        }
        return (total, found);
    }

    private static EvaluationSummary BuildSummary(Evaluation row, IReadOnlyList<EvaluationCase> cases, Dictionary<string, long> costsByRequest)
    {
        var (costMicroUsd, found) = SumCost(cases, costsByRequest);
        return new EvaluationSummary(
            row.Id,
            row.ProjectId,
            row.TestSetName,
            row.TestSetSha256,
            row.Model,
            row.PromptId,
            row.PromptEnvironment,
            row.PromptVersion,
            row.Repeat,
            row.Incomplete,
            row.StopReason,
            row.TotalCases,
            row.PassedCases,
            row.FailedCases,
            row.ErrorCases,
            row.TotalRequests,
            row.MedianLatencyMs,
            costMicroUsd,
            found,
            row.StartedAt,
            row.FinishedAt,
            row.UploaderIssuer,
            row.UploaderSubject,
            row.CreatedAt);
    }

    private static EvaluationView BuildView(Evaluation row, IReadOnlyList<EvaluationCase> cases, Dictionary<string, long> costsByRequest)
    {
        var (costMicroUsd, found) = SumCost(cases, costsByRequest);
        return new EvaluationView(
            row.Id,
            row.ProjectId,
            row.TestSetName,
            row.TestSetSha256,
            row.Model,
            row.PromptId,
            row.PromptEnvironment,
            row.PromptVersion,
            row.Repeat,
            row.Incomplete,
            row.StopReason,
            row.TotalCases,
            row.PassedCases,
            row.FailedCases,
            row.ErrorCases,
            row.TotalRequests,
            row.MedianLatencyMs,
            costMicroUsd,
            found,
            row.StartedAt,
            row.FinishedAt,
            row.UploaderIssuer,
            row.UploaderSubject,
            row.CreatedAt,
            cases);
    }

    private static ComparedCase BuildComparedCase(string id, string category, EvaluationCase? baseline, EvaluationCase? candidate) =>
        new(
            id,
            category,
            baseline?.Status,
            candidate?.Status,
            baseline?.PassedRuns ?? 0,
            baseline?.FailedRuns ?? 0,
            baseline?.ErrorRuns ?? 0,
            candidate?.PassedRuns ?? 0,
            candidate?.FailedRuns ?? 0,
            candidate?.ErrorRuns ?? 0,
            baseline?.MedianLatencyMs,
            candidate?.MedianLatencyMs,
            FailedChecks(baseline),
            FailedChecks(candidate),
            FirstErrorCode(baseline),
            FirstErrorCode(candidate));

    private static string[] FailedChecks(EvaluationCase? c) =>
        c is null
            ? []
            : [.. c.Runs
                .SelectMany(r => r.Checks ?? [])
                .Where(chk => !chk.Passed)
                .Select(chk => chk.Kind)
                .Distinct(StringComparer.Ordinal)];

    private static string? FirstErrorCode(EvaluationCase? c) =>
        c?.Runs.FirstOrDefault(r => !string.IsNullOrEmpty(r.ErrorCode))?.ErrorCode;

    private static Microsoft.AspNetCore.Http.HttpResults.ProblemHttpResult PayloadTooLarge() =>
        TypedResults.Problem("The evaluation upload exceeds the 1 MiB limit.", statusCode: StatusCodes.Status413PayloadTooLarge);

    private static bool IsRequiredText(string? value, int longest) =>
        value is not null && value.Length >= 1 && value.Length <= longest && value.Trim() == value && !value.Any(char.IsControl);

    [GeneratedRegex(@"^[0-9a-f]{64}\z")]
    private static partial Regex Sha256Pattern();
}
