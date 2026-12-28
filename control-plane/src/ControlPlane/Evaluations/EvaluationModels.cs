using System.Text.Json.Serialization;

namespace Tollgate.ControlPlane.Evaluations;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record UploadEvaluation(
    int SchemaVersion,
    string TestSetName,
    string TestSetSha256,
    string Model,
    int Repeat,
    DateTimeOffset StartedAt,
    DateTimeOffset FinishedAt,
    IReadOnlyList<EvaluationCase> Cases,
    string? PromptId = null,
    string? PromptEnvironment = null,
    int? PromptVersion = null,
    bool Incomplete = false,
    string? StopReason = null);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record EvaluationCase(
    string Id,
    string Status,
    IReadOnlyList<EvaluationRun> Runs,
    int PassedRuns = 0,
    int FailedRuns = 0,
    int ErrorRuns = 0,
    int MedianLatencyMs = 0);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record EvaluationRun(
    int Attempt,
    string Status,
    int LatencyMs,
    string? RequestId = null,
    int? PromptVersion = null,
    string? ErrorCode = null,
    IReadOnlyList<EvaluationCheck>? Checks = null);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record EvaluationCheck(
    string Kind,
    bool Passed,
    string? Detail = null);

internal sealed record StoredEvaluationResults(IReadOnlyList<EvaluationCase> Cases);

public sealed record EvaluationSummary(
    string Id,
    string ProjectId,
    string TestSetName,
    string TestSetSha256,
    string Model,
    string? PromptId,
    string? PromptEnvironment,
    int? PromptVersion,
    int Repeat,
    bool Incomplete,
    string? StopReason,
    int TotalCases,
    int PassedCases,
    int FailedCases,
    int ErrorCases,
    int TotalRequests,
    int MedianLatencyMs,
    long CostMicroUsd,
    int CostRequestsFound,
    DateTimeOffset StartedAt,
    DateTimeOffset FinishedAt,
    string UploaderIssuer,
    string UploaderSubject,
    DateTimeOffset CreatedAt);

public sealed record EvaluationView(
    string Id,
    string ProjectId,
    string TestSetName,
    string TestSetSha256,
    string Model,
    string? PromptId,
    string? PromptEnvironment,
    int? PromptVersion,
    int Repeat,
    bool Incomplete,
    string? StopReason,
    int TotalCases,
    int PassedCases,
    int FailedCases,
    int ErrorCases,
    int TotalRequests,
    int MedianLatencyMs,
    long CostMicroUsd,
    int CostRequestsFound,
    DateTimeOffset StartedAt,
    DateTimeOffset FinishedAt,
    string UploaderIssuer,
    string UploaderSubject,
    DateTimeOffset CreatedAt,
    IReadOnlyList<EvaluationCase> Cases);

public sealed record ComparedCase(
    string Id,
    string Category,
    string? BaselineStatus,
    string? CandidateStatus,
    int BaselinePassedRuns,
    int BaselineFailedRuns,
    int BaselineErrorRuns,
    int CandidatePassedRuns,
    int CandidateFailedRuns,
    int CandidateErrorRuns,
    int? BaselineMedianLatencyMs,
    int? CandidateMedianLatencyMs,
    IReadOnlyList<string> BaselineFailedChecks,
    IReadOnlyList<string> CandidateFailedChecks,
    string? BaselineErrorCode,
    string? CandidateErrorCode);

public sealed record EvaluationCompareView(
    string TestSetName,
    string TestSetSha256,
    EvaluationSummary Baseline,
    EvaluationSummary Candidate,
    IReadOnlyList<ComparedCase> Worse,
    IReadOnlyList<ComparedCase> Better,
    IReadOnlyList<ComparedCase> Errors,
    IReadOnlyList<ComparedCase> ChangedCases,
    int UnchangedPassed,
    int UnchangedFailed,
    long CostDeltaMicroUsd,
    int LatencyDeltaMs);
