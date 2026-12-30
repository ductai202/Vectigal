namespace Tollgate.ControlPlane.Data;

/// <summary>Active or paused. Nothing is deleted, so history keeps its references.</summary>
public enum Status { Active, Disabled }

/// <summary>Ordered from least to most powerful.</summary>
public enum TenantRole { TenantViewer, TenantAdmin }

/// <summary>What a limit or a revocation applies to, from the widest to the narrowest.</summary>
public enum Scope { Tenant, Project, Key }

/// <summary>Rows that belong to one tenant. Both isolation layers rely on this column.</summary>
public interface ITenantOwned { string TenantId { get; } }

/// <summary>Rows that a policy snapshot is made from. Changing one raises the policy version.</summary>
public interface IPolicyInput;

/// <summary>Rows edited with <c>If-Match</c>. The version grows with every update.</summary>
public interface IVersioned { long RowVersion { get; set; } }

public sealed class Tenant : IVersioned, IPolicyInput
{
    public required string Id { get; init; }
    public required string Name { get; set; }
    public Status Status { get; set; }
    public required string[] AllowedRegions { get; set; }
    public required string[] AllowedRetention { get; set; }
    public required string[] AllowedAliases { get; set; }
    public required DateTimeOffset CreatedAt { get; init; }
    public long RowVersion { get; set; } = 1;
}

public sealed class Membership : ITenantOwned, IVersioned
{
    public required string Id { get; init; }
    public required string TenantId { get; init; }
    public required string Issuer { get; init; }
    public required string Subject { get; init; }
    public required TenantRole Role { get; set; }
    public required DateTimeOffset CreatedAt { get; init; }
    public long RowVersion { get; set; } = 1;
}

public sealed class Project : ITenantOwned, IVersioned, IPolicyInput
{
    public required string Id { get; init; }
    public required string TenantId { get; init; }
    public required string Name { get; set; }
    public Status Status { get; set; }
    public required DateTimeOffset CreatedAt { get; init; }
    public long RowVersion { get; set; } = 1;
}

public sealed class ApiKey : ITenantOwned, IVersioned, IPolicyInput
{
    public required string Id { get; init; }
    public required string TenantId { get; init; }
    public required string ProjectId { get; init; }
    public required string Name { get; init; }
    public required string SecretSha256 { get; init; }
    /// <summary>What the key asks for. The tenant and the routing can still take it away.</summary>
    public required string[] Aliases { get; set; }
    public required DateTimeOffset CreatedAt { get; init; }
    public required DateTimeOffset ExpiresAt { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }
    public DateTimeOffset? RotatedAt { get; set; }
    public string? RotatedFrom { get; init; }
    public long RowVersion { get; set; } = 1;
}

/// <summary>The limits of one tenant, project, or key. Null is no limit of that kind, and 0 blocks.</summary>
public sealed class Limit : ITenantOwned, IVersioned, IPolicyInput
{
    public required string TenantId { get; init; }
    public required Scope ScopeType { get; init; }
    public required string ScopeId { get; init; }
    public long? Rpm { get; set; }
    /// <summary>The size of the request bucket. Null means as large as <see cref="Rpm"/>.</summary>
    public long? Burst { get; set; }
    public long? Tpm { get; set; }
    public long? Concurrency { get; set; }
    /// <summary>For one month in UTC. The gateway blocks a tenant without one. Projects and keys do not need it.</summary>
    public long? MonthlyBudgetMicroUsd { get; set; }
    public long RowVersion { get; set; } = 1;
}

/// <summary>A message for Redis, saved in the transaction of the change it is about.</summary>
public sealed class OutboxMessage
{
    public const string Revoked = "revoked", Restored = "restored";
    public long Id { get; init; }
    public required string Topic { get; init; }
    public required string Payload { get; init; }
    public required DateTimeOffset CreatedAt { get; init; }
    public DateTimeOffset? SentAt { get; init; }
}

/// <summary>
/// One charge for one attempt, or a correction of it. Rows are never changed, so the sum of all rows is the current cost.
/// The IDs are not foreign keys: what was spent must be stored, even if something else is wrong.
/// </summary>
public sealed class UsageEntry : ITenantOwned
{
    public const string Settlement = "settlement", UncertainHold = "uncertain_hold", Adjustment = "adjustment";
    public const string Estimated = "estimated", ProviderReported = "provider_reported", Reconciled = "reconciled";
    /// <summary>The outcome of an attempt that a gateway left open, and that another one closed.</summary>
    public const string GatewayLost = "gateway_lost";
    public long Id { get; init; }
    public required string TenantId { get; init; }
    public required string ProjectId { get; init; }
    public required string ApiKeyId { get; init; }
    public required string RequestId { get; init; }
    public required int AttemptNo { get; init; }
    public required string Kind { get; init; }
    /// <summary>0 for the charge, 1 if its gateway came back too late with the real cost, and from 2 on for corrections by hand.</summary>
    public int Sequence { get; init; }
    /// <summary>Where the numbers come from.</summary>
    public required string Basis { get; init; }
    public required string Outcome { get; init; }
    public required string Alias { get; init; }
    public required string DeploymentId { get; init; }
    public required long PriceVersion { get; init; }
    public required long PolicyVersion { get; init; }
    public required long EstimatedInputTokens { get; init; }
    public required long EstimatedOutputTokens { get; init; }
    public required long InputTokens { get; init; }
    public required long OutputTokens { get; init; }
    /// <summary>The part of the input that the provider read from its cache. 0 too if its price has no number for that.</summary>
    public long CachedInputTokens { get; init; }
    /// <summary>The part of the input that the provider wrote to its cache.</summary>
    public long CacheWriteTokens { get; init; }
    public required long CostMicroUsd { get; init; }
    /// <summary>The trace of the request, or null if it was not kept. It is only for looking things up.</summary>
    public string? TraceId { get; init; }
    /// <summary>The prompt that the messages came from, if the request used one.</summary>
    public string? PromptId { get; init; }
    /// <summary>The prompt version used by the request, present if and only if <see cref="PromptId"/> is set.</summary>
    public long? PromptVersion { get; init; }
    /// <summary>The budget month, for example 202612. <see cref="OccurredAt"/> can already be in the next one.</summary>
    public required string Month { get; init; }
    public required DateTimeOffset OccurredAt { get; init; }
    public required DateTimeOffset RecordedAt { get; init; }
}

/// <summary>
/// What the ledger adds up to for one tenant, project, or key in one month. A trigger on the ledger writes it (ADR-0021),
/// so that nobody can add an entry without it.
/// </summary>
public sealed class BudgetTotal
{
    public required string Month { get; init; }
    /// <summary>As in the names of the counters in Redis, for example <c>project:prj_1</c>.</summary>
    public required string Scope { get; init; }
    /// <summary>Not a 64-bit number, because a total that is too large would keep every new entry out of the ledger.</summary>
    public required decimal Spent { get; init; }
}

/// <summary>A usage event that could not be stored in the ledger. Someone has to look at it.</summary>
public sealed class UsageReject
{
    public required string StreamId { get; init; }
    /// <summary>JSON: a list of names and values, as they were in the stream.</summary>
    public required string Fields { get; init; }
    public required string Reason { get; init; }
    public required DateTimeOffset RecordedAt { get; init; }
}

public sealed class AuditEvent
{
    public required string Id { get; init; }
    /// <summary>Null for a change that belongs to no tenant, such as publishing routing.</summary>
    public required string? TenantId { get; init; }
    public required string ActorIssuer { get; init; }
    public required string ActorSubject { get; init; }
    public required string Action { get; init; }
    public required string Target { get; init; }
    /// <summary>JSON object: field name to old and new value. Never a secret or a hash.</summary>
    public required string Changes { get; init; }
    public string? TraceId { get; init; }
    public required DateTimeOffset OccurredAt { get; init; }
}

/// <summary>The one shared draft of the routing. It is always valid, but the gateway never sees it.</summary>
public sealed class RoutingDraft : IVersioned
{
    public const string OnlyId = "draft";
    public required string Id { get; init; }
    public required string Content { get; set; }
    public required DateTimeOffset UpdatedAt { get; set; }
    public long RowVersion { get; set; } = 1;
}

/// <summary>Published routing. Rows are never changed. The newest one is in force.</summary>
public sealed class PolicyVersion
{
    public required long Version { get; init; }
    public required string Content { get; init; }
    public required string PublisherIssuer { get; init; }
    public required string PublisherSubject { get; init; }
    public required DateTimeOffset PublishedAt { get; init; }
    public long? RolledBackFrom { get; init; }
}

/// <summary>One row that numbers every change a gateway can see.</summary>
public sealed class PolicyCounter
{
    public const int OnlyId = 1;
    public required int Id { get; init; }
    public required long Version { get; init; }
    public required DateTimeOffset ChangedAt { get; init; }
    /// <summary>Total snapshot JSON bytes of all active prompt versions across all tenants.</summary>
    public long PromptBytes { get; set; }
}

/// <summary>A named prompt belonging to one project. Its name never changes.</summary>
public sealed class Prompt : ITenantOwned, IVersioned
{
    public required string Id { get; init; }
    public required string TenantId { get; init; }
    public required string ProjectId { get; init; }
    public required string Name { get; init; }
    public required string Description { get; set; }
    public required string Owner { get; set; }
    public required DateTimeOffset CreatedAt { get; init; }
    public required DateTimeOffset UpdatedAt { get; set; }
    public long RowVersion { get; set; } = 1;
}

/// <summary>One immutable version of a prompt. Rows are never updated or deleted (INV-17).</summary>
public sealed class PromptVersion : ITenantOwned
{
    public required string PromptId { get; init; }
    public required long Version { get; init; }
    public required string TenantId { get; init; }
    public required string Messages { get; init; }
    public required string[] Variables { get; init; }
    public string? Note { get; init; }
    public required string ContentSha256 { get; init; }
    public required long SnapshotBytes { get; init; }
    public required string AuthorIssuer { get; init; }
    public required string AuthorSubject { get; init; }
    public required DateTimeOffset CreatedAt { get; init; }
}

/// <summary>One immutable rollout state for a prompt environment. The highest sequence is in force (INV-17).</summary>
public sealed class PromptRollout : ITenantOwned, IPolicyInput
{
    public required string PromptId { get; init; }
    public required string Environment { get; init; }
    public required long Sequence { get; init; }
    public required string TenantId { get; init; }
    public long? StableVersion { get; init; }
    public long? NewVersion { get; init; }
    public int? Percent { get; init; }
    public required string AuthorIssuer { get; init; }
    public required string AuthorSubject { get; init; }
    public required DateTimeOffset CreatedAt { get; init; }
}

/// <summary>One stored evaluation run. Append-only: rows are never updated or deleted, and hold no questions or answers.</summary>
public sealed class Evaluation : ITenantOwned
{
    public required string Id { get; init; }
    public required string TenantId { get; init; }
    public required string ProjectId { get; init; }
    public required string TestSetName { get; init; }
    public required string TestSetSha256 { get; init; }
    public required string Model { get; init; }
    public string? PromptId { get; init; }
    public string? PromptEnvironment { get; init; }
    public int? PromptVersion { get; init; }
    public required int Repeat { get; init; }
    public required bool Incomplete { get; init; }
    public string? StopReason { get; init; }
    public required int TotalCases { get; init; }
    public required int PassedCases { get; init; }
    public required int FailedCases { get; init; }
    public required int ErrorCases { get; init; }
    public required int TotalRequests { get; init; }
    public required int MedianLatencyMs { get; init; }
    public required DateTimeOffset StartedAt { get; init; }
    public required DateTimeOffset FinishedAt { get; init; }
    public required string UploaderIssuer { get; init; }
    public required string UploaderSubject { get; init; }
    public required DateTimeOffset CreatedAt { get; init; }
    /// <summary>Validated cases/runs JSON document without questions or answers.</summary>
    public required string Results { get; init; }
}

/// <summary>
/// A logical provider account for tracking credits, external balances, quotas, and pausing all linked deployments.
/// Never stores raw API keys or secrets; links to gateway secrets by <see cref="CredentialRef"/>.
/// </summary>
public sealed class ProviderAccount : IVersioned
{
    public const string TrackedLedger = "tracked_ledger", Free = "free", ExternalSynced = "external_synced";

    public required string Id { get; init; }
    public required string Name { get; set; }
    public required string Provider { get; init; }
    public string? CredentialRef { get; set; }
    public required string BillingMode { get; set; }
    public bool Enabled { get; set; } = true;
    public long? LowBalanceThresholdMicroUsd { get; set; }
    public long? MonthlyTokenQuota { get; set; }
    public long? ExternalRemainingMicroUsd { get; set; }
    public long? ExternalLimitMicroUsd { get; set; }
    public DateTimeOffset? ExternalSyncedAt { get; set; }
    public string? Notes { get; set; }
    public long RowVersion { get; set; } = 1;
    public required DateTimeOffset CreatedAt { get; init; }
    public required DateTimeOffset UpdatedAt { get; set; }
}

/// <summary>An append-only credit, adjustment, or external balance sync entry for a provider account.</summary>
public sealed class ProviderAccountCredit
{
    public const string TopUp = "top_up", Adjustment = "adjustment", BalanceSynced = "balance_synced";

    public required string Id { get; init; }
    public required string AccountId { get; init; }
    public required string EntryType { get; init; }
    public required long AmountMicroUsd { get; init; }
    public string? Note { get; set; }
    public required string AuthorIssuer { get; init; }
    public required string AuthorSubject { get; init; }
    public required DateTimeOffset CreatedAt { get; init; }
}

/// <summary>A browser in which a person signed in to the console. Written with SQL, because it is no change that an audit needs.</summary>
public sealed class Session
{
    /// <summary>Whoever reads the table has no usable ID.</summary>
    public required string IdSha256 { get; init; }
    public required string Issuer { get; init; }
    public required string Subject { get; init; }
    public string? DisplayName { get; init; }
    public required DateTimeOffset CreatedAt { get; init; }
    public required DateTimeOffset LastSeenAt { get; init; }
}

/// <summary>A key of the framework, for the cookies that exist only while a person signs in.</summary>
public sealed class DataProtectionKey
{
    public required string Name { get; init; }
    public required string Xml { get; init; }
    public required DateTimeOffset CreatedAt { get; init; }
}
