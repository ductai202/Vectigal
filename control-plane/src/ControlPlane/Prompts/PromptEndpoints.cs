using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Net.Http.Headers;
using Tollgate.ControlPlane.Access;
using Tollgate.ControlPlane.Audit;
using Tollgate.ControlPlane.Data;
using Tollgate.ControlPlane.Snapshots;

namespace Tollgate.ControlPlane.Prompts;

public sealed record PromptEnvironmentView(string Environment, long Sequence, long? StableVersion, long? NewVersion, int? Percent,
    DateTimeOffset? UpdatedAt, string? AuthorSubject, string Etag);

public sealed record PromptSummary(string Id, string ProjectId, string Name, string Description, string Owner, long LatestVersion,
    IReadOnlyList<PromptEnvironmentView> Environments, DateTimeOffset CreatedAt, DateTimeOffset UpdatedAt, string Etag);

public sealed record PromptListResponse(IReadOnlyList<PromptSummary> Items, string? NextCursor, long TenantPromptBytes, long TenantPromptBytesLimit);

public sealed record PromptView(string Id, string ProjectId, string Name, string Description, string Owner, long LatestVersion,
    IReadOnlyList<PromptEnvironmentView> Environments, long TenantPromptBytes, long TenantPromptBytesLimit,
    DateTimeOffset CreatedAt, DateTimeOffset UpdatedAt, string Etag);

public sealed record CreatePrompt(string Name, string? Description = null, string? Owner = null);

public sealed record UpdatePrompt(string? Description = null, string? Owner = null);

public sealed record PromptVersionSummary(long Version, string[] Variables, string? Note, string ContentSha256, long SnapshotBytes,
    string AuthorIssuer, string AuthorSubject, DateTimeOffset CreatedAt)
{
    public static PromptVersionSummary Of(PromptVersion v) =>
        new(v.Version, v.Variables, v.Note, v.ContentSha256, v.SnapshotBytes, v.AuthorIssuer, v.AuthorSubject, v.CreatedAt);
}

public sealed record PromptVersionView(long Version, IReadOnlyList<PromptMessage> Messages, string[] Variables, string? Note,
    string ContentSha256, long SnapshotBytes, string AuthorIssuer, string AuthorSubject, DateTimeOffset CreatedAt)
{
    public static PromptVersionView Of(PromptVersion v) =>
        new(v.Version, JsonSerializer.Deserialize<PromptMessage[]>(v.Messages, Snapshot.Json)!, v.Variables, v.Note,
            v.ContentSha256, v.SnapshotBytes, v.AuthorIssuer, v.AuthorSubject, v.CreatedAt);
}

public sealed record CreatePromptVersion(IReadOnlyList<PromptMessage> Messages, string? Note = null);

public sealed record SetRollout(long? StableVersion = null, long? NewVersion = null, int? Percent = null);

public sealed record PromptRolloutEntry(long Sequence, long? StableVersion, long? NewVersion, int? Percent,
    string AuthorIssuer, string AuthorSubject, DateTimeOffset CreatedAt)
{
    public static PromptRolloutEntry Of(PromptRollout r) =>
        new(r.Sequence, r.StableVersion, r.NewVersion, r.Percent, r.AuthorIssuer, r.AuthorSubject, r.CreatedAt);
}

public static partial class PromptEndpoints
{
    public const int MaxPromptsPerProject = 200;
    public const long MaxTenantBytes = 1_048_576;
    public const long MaxGlobalBytes = 16_777_216;

    private static readonly string[] Environments = ["development", "staging", "production"];

    public static void MapPrompts(this IEndpointRouteBuilder admin)
    {
        const string prompts = "/tenants/{tenant}/projects/{project}/prompts", prompt = prompts + "/{prompt}";
        admin.MapGet(prompts, ListAsync).RequireRole(TenantRole.TenantViewer)
            .Produces<PromptListResponse>().ProducesValidationProblem().Refuses(404)
            .WithSummary("List prompts in a project with environment states and tenant prompt byte usage");
        admin.MapPost(prompts, CreateAsync).RequireRole(TenantRole.TenantAdmin)
            .Produces<PromptView>(201).ProducesValidationProblem().Refuses(404, 409)
            .WithSummary("Create a prompt in a project. At most 200 prompts per project");
        admin.MapGet(prompt, GetAsync).RequireRole(TenantRole.TenantViewer)
            .Produces<PromptView>().Refuses(404)
            .WithSummary("Get a prompt, its environment rollouts, and tenant prompt byte usage");
        admin.MapPatch(prompt, UpdateAsync).RequireRole(TenantRole.TenantAdmin)
            .Produces<PromptView>().ProducesValidationProblem().Refuses(404, 412, 428)
            .WithSummary("Change the description or owner of a prompt. Its name never changes");
        admin.MapGet(prompt + "/versions", ListVersionsAsync).RequireRole(TenantRole.TenantViewer)
            .Produces<Page<PromptVersionSummary>>().ProducesValidationProblem().Refuses(404)
            .WithSummary("List versions of a prompt, newest first");
        admin.MapPost(prompt + "/versions", CreateVersionAsync).RequireRole(TenantRole.TenantAdmin)
            .WithMetadata(new RequestSizeLimitAttribute(256 * 1024))
            .Produces<PromptVersionView>(201).ProducesValidationProblem().Refuses(404)
            .WithSummary("Create an immutable version of a prompt");
        admin.MapGet(prompt + "/versions/{version}", GetVersionAsync).RequireRole(TenantRole.TenantViewer)
            .Produces<PromptVersionView>().Refuses(404)
            .WithSummary("Get a prompt version including its messages");
        admin.MapPut(prompt + "/environments/{environment}", SetRolloutAsync).RequireRole(TenantRole.TenantAdmin)
            .Produces<PromptEnvironmentView>().ProducesValidationProblem().Refuses(404, 409, 412, 428)
            .WithSummary("Replace the full rollout state of a prompt environment");
        admin.MapGet(prompt + "/environments/{environment}/history", RolloutHistoryAsync).RequireRole(TenantRole.TenantViewer)
            .Produces<Page<PromptRolloutEntry>>().ProducesValidationProblem().Refuses(404)
            .WithSummary("List rollout history for a prompt environment, newest first");
    }

    private static async Task<IResult> ListAsync(string tenant, string project, [AsParameters] PageRequest page,
        ControlPlaneDb db, CancellationToken cancel)
    {
        var size = page.Limit ?? PageRequest.Default;
        var input = new Input()
            .Check("limit", size is >= 1 and <= PageRequest.Most, $"Use 1 to {PageRequest.Most}.")
            .Check("cursor", page.Cursor is null || Ids.IsValid(page.Cursor), "Use next_cursor of the page before.");
        if (input.Problem is { } problem)
        {
            return problem;
        }
        if (!await db.Projects.AnyAsync(p => p.TenantId == tenant && p.Id == project, cancel))
        {
            return Answers.NotFound();
        }

        var query = db.Prompts.AsNoTracking().Where(p => p.TenantId == tenant && p.ProjectId == project);
        if (page.Cursor is { } cursor)
        {
            query = query.Where(p => string.Compare(p.Id, cursor) > 0);
        }
        var found = await query.OrderBy(p => p.Id).Take(size + 1).ToListAsync(cancel);
        var slice = found.Take(size).ToList();
        var ids = slice.Select(p => p.Id).ToArray();

        var latestVersions = ids.Length == 0
            ? []
            : await db.PromptVersions.AsNoTracking()
                .Where(v => v.TenantId == tenant && ids.Contains(v.PromptId))
                .GroupBy(v => v.PromptId)
                .Select(g => new { PromptId = g.Key, Latest = g.Max(v => v.Version) })
                .ToDictionaryAsync(x => x.PromptId, x => x.Latest, cancel);

        var latestRollouts = ids.Length == 0
            ? []
            : await LatestRolloutsForPromptsAsync(db, tenant, ids, cancel);

        var tenantBytes = await TenantPromptBytesAsync(db, tenant, cancel);
        var items = slice.ConvertAll(p => new PromptSummary(
            p.Id, p.ProjectId, p.Name, p.Description, p.Owner,
            latestVersions.GetValueOrDefault(p.Id, 0),
            EnvironmentViews(latestRollouts.GetValueOrDefault(p.Id)),
            p.CreatedAt, p.UpdatedAt, Answers.Tag(p)));
        return TypedResults.Ok(new PromptListResponse(items, found.Count > size ? slice[^1].Id : null, tenantBytes, MaxTenantBytes));
    }

    private static async Task<IResult> CreateAsync(string tenant, string project, CreatePrompt body, ControlPlaneDb db,
        AuditLog audit, HttpResponse response, CancellationToken cancel)
    {
        var input = new Input()
            .Check("name", body.Name is not null && NamePattern().IsMatch(body.Name), "Use 1 to 64 lowercase letters, digits, or hyphens, starting with a letter or digit.")
            .Check("description", IsOptionalText(body.Description, 500), "Use at most 500 characters, without spaces at the ends or control characters.")
            .Check("owner", IsOptionalText(body.Owner, 100), "Use at most 100 characters, without spaces at the ends or control characters.");
        if (input.Problem is { } problem)
        {
            return problem;
        }

        // Serialize prompt creation within the project so the 200-prompt cap cannot be raced.
        var ownerProject = await db.Projects
            .FromSql($"SELECT * FROM projects WHERE tenant_id = {tenant} AND id = {project} FOR NO KEY UPDATE")
            .AsNoTracking()
            .SingleOrDefaultAsync(cancel);
        if (ownerProject is null)
        {
            return Answers.NotFound();
        }
        if (await db.Prompts.AnyAsync(p => p.TenantId == tenant && p.ProjectId == project && p.Name == body.Name, cancel))
        {
            return Answers.Conflict("A prompt with this name already exists in this project.");
        }
        var count = await db.Prompts.CountAsync(p => p.TenantId == tenant && p.ProjectId == project, cancel);
        if (count >= MaxPromptsPerProject)
        {
            return Answers.Conflict($"A project may have at most {MaxPromptsPerProject} prompts.");
        }

        var now = Clock.Now;
        var row = new Prompt
        {
            Id = Ids.New("prm"),
            TenantId = tenant,
            ProjectId = project,
            Name = body.Name!,
            Description = body.Description ?? "",
            Owner = body.Owner ?? "",
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Prompts.Add(row);
        var changes = new Changes().Set("name", row.Name).Set("project_id", project);
        if (row.Description.Length > 0)
        {
            changes.Set("description", row.Description);
        }
        if (row.Owner.Length > 0)
        {
            changes.Set("owner", row.Owner);
        }
        audit.Record(tenant, "prompt.created", row.Id, changes);
        await db.SaveChangesAsync(cancel);

        var tenantBytes = await TenantPromptBytesAsync(db, tenant, cancel);
        return Answers.CreatedWithVersion(response, row, new PromptView(
            row.Id, row.ProjectId, row.Name, row.Description, row.Owner, 0,
            EnvironmentViews(null), tenantBytes, MaxTenantBytes, row.CreatedAt, row.UpdatedAt, Answers.Tag(row)));
    }

    private static async Task<IResult> GetAsync(string tenant, string project, string prompt, ControlPlaneDb db,
        HttpResponse response, CancellationToken cancel)
    {
        var row = await db.Prompts.AsNoTracking().SingleOrDefaultAsync(p => p.TenantId == tenant && p.ProjectId == project && p.Id == prompt, cancel);
        if (row is null)
        {
            return Answers.NotFound();
        }
        return Answers.WithVersion(response, row, await BuildViewAsync(db, tenant, row, cancel));
    }

    private static async Task<IResult> UpdateAsync(string tenant, string project, string prompt, UpdatePrompt body,
        ControlPlaneDb db, AuditLog audit, HttpContext http, CancellationToken cancel)
    {
        var input = new Input()
            .Check("description", IsOptionalText(body.Description, 500), "Use at most 500 characters, without spaces at the ends or control characters.")
            .Check("owner", IsOptionalText(body.Owner, 100), "Use at most 100 characters, without spaces at the ends or control characters.");
        if (input.Problem is { } problem)
        {
            return problem;
        }
        var row = await db.Prompts.SingleOrDefaultAsync(p => p.TenantId == tenant && p.ProjectId == project && p.Id == prompt, cancel);
        if (row is null)
        {
            return Answers.NotFound();
        }
        if (Answers.CheckVersion(http.Request, row) is { } refusal)
        {
            return refusal;
        }

        var changes = new Changes()
            .Apply("description", body.Description, row.Description, v => row.Description = v)
            .Apply("owner", body.Owner, row.Owner, v => row.Owner = v);
        if (changes.Any)
        {
            row.UpdatedAt = Clock.Now;
            audit.Record(tenant, "prompt.updated", row.Id, changes);
            await db.SaveChangesAsync(cancel);
        }
        return Answers.WithVersion(http.Response, row, await BuildViewAsync(db, tenant, row, cancel));
    }

    private static async Task<IResult> ListVersionsAsync(string tenant, string project, string prompt, [AsParameters] PageRequest page,
        ControlPlaneDb db, CancellationToken cancel)
    {
        if (!await db.Prompts.AnyAsync(p => p.TenantId == tenant && p.ProjectId == project && p.Id == prompt, cancel))
        {
            return Answers.NotFound();
        }
        var rows = db.PromptVersions.AsNoTracking().Where(v => v.TenantId == tenant && v.PromptId == prompt);
        if (page.Cursor is not null)
        {
            var before = Number(page.Cursor) ?? 0;
            rows = rows.Where(v => v.Version < before);
        }
        return await page.ReadAsync(rows.OrderByDescending(v => v.Version), v => v.Version.ToString(CultureInfo.InvariantCulture),
            PromptVersionSummary.Of, cancel);
    }

    private static async Task<IResult> CreateVersionAsync(string tenant, string project, string prompt, CreatePromptVersion body,
        ControlPlaneDb db, AuditLog audit, HttpContext http, CancellationToken cancel)
    {
        if (body.Note is not null && !IsOptionalText(body.Note, 500))
        {
            return new Input().Check("note", false, "Use at most 500 characters, without spaces at the ends or control characters.").Problem!;
        }
        var validated = PromptTemplates.ValidateMessages(body.Messages);
        if (validated.Problem is { } problem)
        {
            return problem;
        }

        // Lock the prompt row so concurrent version creations serialize and get consecutive version numbers.
        var parent = await db.Prompts
            .FromSql($"SELECT * FROM prompts WHERE tenant_id = {tenant} AND project_id = {project} AND id = {prompt} FOR UPDATE")
            .AsNoTracking()
            .SingleOrDefaultAsync(cancel);
        if (parent is null)
        {
            return Answers.NotFound();
        }

        var latest = await db.PromptVersions.AsNoTracking()
            .Where(v => v.TenantId == tenant && v.PromptId == prompt)
            .MaxAsync(v => (long?)v.Version, cancel) ?? 0;
        var nextVersion = latest + 1;
        var caller = Caller.From(http.User)!;
        var note = string.IsNullOrEmpty(body.Note) ? null : body.Note;
        var snapshotBytes = PromptTemplates.SnapshotBytes(nextVersion, body.Messages);

        var row = new PromptVersion
        {
            PromptId = prompt,
            Version = nextVersion,
            TenantId = tenant,
            Messages = validated.MessagesJson,
            Variables = validated.Variables,
            Note = note,
            ContentSha256 = validated.ContentSha256,
            SnapshotBytes = snapshotBytes,
            AuthorIssuer = caller.Issuer,
            AuthorSubject = caller.Subject,
            CreatedAt = Clock.Now,
        };
        db.PromptVersions.Add(row);

        // INV-10: audit holds version number and SHA-256 hash, never template text.
        var changes = new Changes()
            .Set("version", row.Version)
            .Set("content_sha256", row.ContentSha256)
            .Set("snapshot_bytes", row.SnapshotBytes)
            .Set("message_count", body.Messages.Count)
            .Set("variables", row.Variables);
        if (note is not null)
        {
            changes.Set("note", note);
        }
        audit.Record(tenant, "prompt.version_created", prompt, changes);
        await db.SaveChangesAsync(cancel);
        return TypedResults.Created((string?)null, PromptVersionView.Of(row));
    }

    private static async Task<IResult> GetVersionAsync(string tenant, string project, string prompt, string version,
        ControlPlaneDb db, CancellationToken cancel)
    {
        if (Number(version) is not { } number || number < 1)
        {
            return Answers.NotFound();
        }
        if (!await db.Prompts.AnyAsync(p => p.TenantId == tenant && p.ProjectId == project && p.Id == prompt, cancel))
        {
            return Answers.NotFound();
        }
        var row = await db.PromptVersions.AsNoTracking()
            .SingleOrDefaultAsync(v => v.TenantId == tenant && v.PromptId == prompt && v.Version == number, cancel);
        return row is null ? Answers.NotFound() : TypedResults.Ok(PromptVersionView.Of(row));
    }

    private static async Task<IResult> SetRolloutAsync(string tenant, string project, string prompt, string environment,
        SetRollout body, ControlPlaneDb db, AuditLog audit, HttpContext http, CancellationToken cancel)
    {
        if (!Environments.Contains(environment))
        {
            return Answers.NotFound();
        }
        if (ValidateRollout(body).Problem is { } problem)
        {
            return problem;
        }

        // Lock policy_counter FIRST so tenant and global byte checks serialize across all concurrent rollouts.
        var counter = await db.PolicyCounters
            .FromSql($"SELECT * FROM policy_counter WHERE id = {PolicyCounter.OnlyId} FOR UPDATE")
            .AsNoTracking()
            .SingleAsync(cancel);

        if (!await db.Prompts.AnyAsync(p => p.TenantId == tenant && p.ProjectId == project && p.Id == prompt, cancel))
        {
            return Answers.NotFound();
        }

        var latestByEnv = await LatestRolloutsForPromptAsync(db, tenant, prompt, cancel);
        var current = latestByEnv.GetValueOrDefault(environment);
        var currentSeq = current?.Sequence ?? 0;

        var ifMatch = http.Request.Headers.IfMatch.ToString();
        if (ifMatch.Length == 0)
        {
            return TypedResults.Problem("Send the ETag of the version you read in If-Match.",
                statusCode: StatusCodes.Status428PreconditionRequired);
        }
        var currentEtag = $"\"{currentSeq}\"";
        if (ifMatch != currentEtag)
        {
            return Answers.Changed();
        }

        // Load all referenced versions (before and after) to validate existence and compute exact byte delta.
        var beforeSet = ReferencedVersions(latestByEnv.Values);
        var afterSet = new HashSet<long>();
        foreach (var (envName, rollout) in latestByEnv)
        {
            if (envName == environment)
            {
                continue;
            }
            AddVersions(afterSet, rollout.StableVersion, rollout.NewVersion);
        }
        AddVersions(afterSet, body.StableVersion, body.NewVersion);

        var neededVersions = beforeSet.Union(afterSet).ToArray();
        var versionMeta = neededVersions.Length == 0
            ? []
            : await db.PromptVersions.AsNoTracking()
                .Where(v => v.TenantId == tenant && v.PromptId == prompt && neededVersions.Contains(v.Version))
                .Select(v => new { v.Version, v.SnapshotBytes, v.ContentSha256 })
                .ToDictionaryAsync(v => v.Version, cancel);

        var versionCheck = new Input()
            .Check("stable_version", body.StableVersion is null || versionMeta.ContainsKey(body.StableVersion.Value), "That version does not exist.")
            .Check("new_version", body.NewVersion is null || versionMeta.ContainsKey(body.NewVersion.Value), "That version does not exist.");
        if (versionCheck.Problem is { } missingVersion)
        {
            return missingVersion;
        }

        // Idempotent same-state request: return 200 OK with current ETag without writing or advancing policy.
        if (body.StableVersion == current?.StableVersion && body.NewVersion == current?.NewVersion && body.Percent == current?.Percent)
        {
            http.Response.Headers[HeaderNames.ETag] = currentEtag;
            return TypedResults.Ok(EnvironmentView(environment, current));
        }

        var beforeBytes = beforeSet.Sum(v => versionMeta[v].SnapshotBytes);
        var afterBytes = afterSet.Sum(v => versionMeta[v].SnapshotBytes);
        var delta = afterBytes - beforeBytes;

        if (delta > 0)
        {
            var currentTenantBytes = await TenantPromptBytesAsync(db, tenant, cancel);
            var newTenantBytes = currentTenantBytes + delta;
            if (newTenantBytes > MaxTenantBytes)
            {
                return Answers.Conflict($"Active prompts for this tenant would use {newTenantBytes} bytes, above the limit of {MaxTenantBytes} bytes (currently {currentTenantBytes} bytes, need {delta} more).");
            }
            var newGlobalBytes = counter.PromptBytes + delta;
            if (newGlobalBytes > MaxGlobalBytes)
            {
                return Answers.Conflict($"Active prompts across all tenants would use {newGlobalBytes} bytes, above the limit of {MaxGlobalBytes} bytes (currently {counter.PromptBytes} bytes, need {delta} more).");
            }
        }

        var caller = Caller.From(http.User)!;
        var row = new PromptRollout
        {
            PromptId = prompt,
            Environment = environment,
            Sequence = currentSeq + 1,
            TenantId = tenant,
            StableVersion = body.StableVersion,
            NewVersion = body.NewVersion,
            Percent = body.Percent,
            AuthorIssuer = caller.Issuer,
            AuthorSubject = caller.Subject,
            CreatedAt = Clock.Now,
        };
        db.PromptRollouts.Add(row);

        // INV-10: audit holds version numbers and content hashes, never template text.
        var changes = new Changes()
            .Set("environment", environment)
            .Set("sequence", row.Sequence)
            .Set("stable_version", row.StableVersion, current?.StableVersion)
            .Set("new_version", row.NewVersion, current?.NewVersion)
            .Set("percent", row.Percent, current?.Percent);
        if (row.StableVersion is { } stable)
        {
            changes.Set("stable_content_sha256", versionMeta[stable].ContentSha256);
        }
        if (row.NewVersion is { } next)
        {
            changes.Set("new_content_sha256", versionMeta[next].ContentSha256);
        }
        audit.Record(tenant, "prompt.rollout_updated", prompt, changes);
        await db.SaveChangesAsync(cancel);

        if (delta != 0)
        {
            await db.Database.ExecuteSqlAsync(
                $"UPDATE policy_counter SET prompt_bytes = prompt_bytes + {delta} WHERE id = {PolicyCounter.OnlyId}", cancel);
        }

        var nextEtag = $"\"{row.Sequence}\"";
        http.Response.Headers[HeaderNames.ETag] = nextEtag;
        return TypedResults.Ok(EnvironmentView(environment, row));
    }

    private static async Task<IResult> RolloutHistoryAsync(string tenant, string project, string prompt, string environment,
        [AsParameters] PageRequest page, ControlPlaneDb db, CancellationToken cancel)
    {
        if (!Environments.Contains(environment))
        {
            return Answers.NotFound();
        }
        if (!await db.Prompts.AnyAsync(p => p.TenantId == tenant && p.ProjectId == project && p.Id == prompt, cancel))
        {
            return Answers.NotFound();
        }
        var rows = db.PromptRollouts.AsNoTracking()
            .Where(r => r.TenantId == tenant && r.PromptId == prompt && r.Environment == environment);
        if (page.Cursor is not null)
        {
            var before = Number(page.Cursor) ?? 0;
            rows = rows.Where(r => r.Sequence < before);
        }
        return await page.ReadAsync(rows.OrderByDescending(r => r.Sequence), r => r.Sequence.ToString(CultureInfo.InvariantCulture),
            PromptRolloutEntry.Of, cancel);
    }

    private static Input ValidateRollout(SetRollout body)
    {
        var input = new Input();
        if (body.StableVersion is null)
        {
            input.Check("new_version", body.NewVersion is null, "Clear new_version when stable_version is null.");
            input.Check("percent", body.Percent is null, "Clear percent when stable_version is null.");
            return input;
        }
        input.Check("stable_version", body.StableVersion >= 1, "Use version 1 or higher.");
        if (body.NewVersion is null)
        {
            input.Check("percent", body.Percent is null, "Set new_version when percent is set.");
            return input;
        }
        input.Check("new_version", body.NewVersion >= 1 && body.NewVersion != body.StableVersion, "Use a version 1 or higher that differs from stable_version.");
        input.Check("percent", body.Percent is >= 0 and <= 99, "Use 0 to 99.");
        return input;
    }

    private static async Task<PromptView> BuildViewAsync(ControlPlaneDb db, string tenant, Prompt row, CancellationToken cancel)
    {
        var latestVersion = await db.PromptVersions.AsNoTracking()
            .Where(v => v.TenantId == tenant && v.PromptId == row.Id)
            .MaxAsync(v => (long?)v.Version, cancel) ?? 0;
        var latestRollouts = await LatestRolloutsForPromptAsync(db, tenant, row.Id, cancel);
        var tenantBytes = await TenantPromptBytesAsync(db, tenant, cancel);
        return new PromptView(row.Id, row.ProjectId, row.Name, row.Description, row.Owner, latestVersion,
            EnvironmentViews(latestRollouts), tenantBytes, MaxTenantBytes, row.CreatedAt, row.UpdatedAt, Answers.Tag(row));
    }

    private static async Task<Dictionary<string, PromptRollout>> LatestRolloutsForPromptAsync(
        ControlPlaneDb db, string tenant, string promptId, CancellationToken cancel)
    {
        var rows = await db.PromptRollouts
            .FromSql($"""
                SELECT DISTINCT ON (environment) *
                FROM prompt_rollouts
                WHERE tenant_id = {tenant} AND prompt_id = {promptId}
                ORDER BY environment, sequence DESC
                """)
            .AsNoTracking()
            .ToListAsync(cancel);
        return rows.ToDictionary(r => r.Environment, StringComparer.Ordinal);
    }

    private static async Task<Dictionary<string, Dictionary<string, PromptRollout>>> LatestRolloutsForPromptsAsync(
        ControlPlaneDb db, string tenant, string[] promptIds, CancellationToken cancel)
    {
        var rows = await db.PromptRollouts
            .FromSql($"""
                SELECT DISTINCT ON (prompt_id, environment) *
                FROM prompt_rollouts
                WHERE tenant_id = {tenant} AND prompt_id = ANY({promptIds})
                ORDER BY prompt_id, environment, sequence DESC
                """)
            .AsNoTracking()
            .ToListAsync(cancel);
        return rows.GroupBy(r => r.PromptId, StringComparer.Ordinal)
            .ToDictionary(g => g.Key, g => g.ToDictionary(r => r.Environment, StringComparer.Ordinal), StringComparer.Ordinal);
    }

    /// <summary>Total active snapshot_bytes for all prompts of this tenant, including disabled projects/tenants.</summary>
    private static async Task<long> TenantPromptBytesAsync(ControlPlaneDb db, string tenant, CancellationToken cancel) =>
        (await db.Database.SqlQuery<long>($"""
            WITH latest AS (
                SELECT DISTINCT ON (prompt_id, environment)
                    prompt_id, stable_version, new_version
                FROM prompt_rollouts
                WHERE tenant_id = {tenant}
                ORDER BY prompt_id, environment, sequence DESC
            ),
            active_versions AS (
                SELECT prompt_id, stable_version AS version FROM latest WHERE stable_version IS NOT NULL
                UNION
                SELECT prompt_id, new_version AS version FROM latest WHERE new_version IS NOT NULL
            )
            SELECT COALESCE(SUM(v.snapshot_bytes), 0)::bigint AS "Value"
            FROM active_versions a
            JOIN prompt_versions v ON v.prompt_id = a.prompt_id AND v.version = a.version
            """).ToListAsync(cancel)).Single();

    private static PromptEnvironmentView[] EnvironmentViews(Dictionary<string, PromptRollout>? byEnv) =>
        [.. Environments.Select(env => EnvironmentView(env, byEnv?.GetValueOrDefault(env)))];

    private static PromptEnvironmentView EnvironmentView(string env, PromptRollout? rollout) =>
        rollout is null
            ? new(env, 0, null, null, null, null, null, "\"0\"")
            : new(env, rollout.Sequence, rollout.StableVersion, rollout.NewVersion, rollout.Percent,
                rollout.CreatedAt, rollout.AuthorSubject, $"\"{rollout.Sequence}\"");

    private static HashSet<long> ReferencedVersions(IEnumerable<PromptRollout> rollouts)
    {
        var set = new HashSet<long>();
        foreach (var r in rollouts)
        {
            AddVersions(set, r.StableVersion, r.NewVersion);
        }
        return set;
    }

    private static void AddVersions(HashSet<long> set, long? stable, long? next)
    {
        if (stable is { } s)
        {
            set.Add(s);
        }
        if (next is { } n)
        {
            set.Add(n);
        }
    }

    private static bool IsOptionalText(string? value, int longest) =>
        value is null || (value.Length <= longest && value.Trim() == value && !value.Any(char.IsControl));

    private static long? Number(string text) =>
        long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out var number) ? number : null;

    [GeneratedRegex(@"^[a-z0-9][a-z0-9-]{0,63}\z")]
    private static partial Regex NamePattern();
}
