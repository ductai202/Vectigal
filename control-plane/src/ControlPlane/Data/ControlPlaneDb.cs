using Microsoft.EntityFrameworkCore;

namespace Tollgate.ControlPlane.Data;

/// <summary>
/// Tenant isolation has two layers here. The query filters below are the first.
/// PostgreSQL row-level security is the second, and it works even if a query
/// ignores the filters. Both follow the tenant given to <see cref="UseTenantAsync"/>.
/// </summary>
public sealed class ControlPlaneDb(DbContextOptions<ControlPlaneDb> options) : DbContext(options)
{
    private string? tenantId;

    public DbSet<Tenant> Tenants => Set<Tenant>();
    public DbSet<Membership> Memberships => Set<Membership>();
    public DbSet<Project> Projects => Set<Project>();
    public DbSet<ApiKey> ApiKeys => Set<ApiKey>();
    public DbSet<Limit> Limits => Set<Limit>();
    public DbSet<OutboxMessage> Outbox => Set<OutboxMessage>();
    public DbSet<UsageEntry> UsageEntries => Set<UsageEntry>();
    public DbSet<UsageReject> UsageRejects => Set<UsageReject>();
    public DbSet<AuditEvent> AuditEvents => Set<AuditEvent>();
    public DbSet<RoutingDraft> RoutingDrafts => Set<RoutingDraft>();
    public DbSet<PolicyVersion> PolicyVersions => Set<PolicyVersion>();
    public DbSet<PolicyCounter> PolicyCounters => Set<PolicyCounter>();
    public DbSet<Prompt> Prompts => Set<Prompt>();
    public DbSet<PromptVersion> PromptVersions => Set<PromptVersion>();
    public DbSet<PromptRollout> PromptRollouts => Set<PromptRollout>();
    public DbSet<Evaluation> Evaluations => Set<Evaluation>();
    public DbSet<ProviderAccount> ProviderAccounts => Set<ProviderAccount>();
    public DbSet<ProviderAccountCredit> ProviderAccountCredits => Set<ProviderAccountCredit>();

    /// <summary>True after a save that changed something a snapshot is made from.</summary>
    public bool PolicyChanged { get; private set; }

    /// <summary>Runs after the commit of an admin request, for what may only be counted then.</summary>
    public Action? Committed { get; set; }

    /// <summary>Limits the current transaction to one tenant. The setting ends with it.</summary>
    public async Task UseTenantAsync(string id, CancellationToken cancel)
    {
        RequireTransaction();
        await Database.ExecuteSqlAsync($"SELECT set_config('app.tenant_id', {id}, true)", cancel);
        tenantId = id;
    }

    /// <summary>Lets the current transaction see the memberships of one person, and the tenants they are in.</summary>
    public async Task UseCallerAsync(string issuer, string subject, CancellationToken cancel)
    {
        RequireTransaction();
        await Database.ExecuteSqlAsync($"SELECT set_config('app.caller_issuer', {issuer}, true), set_config('app.caller_subject', {subject}, true)", cancel);
    }

    /// <summary>Limits the current transaction to one session of a browser.</summary>
    public async Task UseSessionAsync(string idSha256, CancellationToken cancel)
    {
        RequireTransaction();
        await Database.ExecuteSqlAsync($"SELECT set_config('app.session', {idSha256}, true)", cancel);
    }

    /// <summary>Lets the current transaction read the list of tenants, and work with the routing and its events.</summary>
    public async Task UsePlatformAsync(CancellationToken cancel)
    {
        RequireTransaction();
        await Database.ExecuteSqlAsync($"SELECT set_config('app.platform', 'on', true)", cancel);
    }

    /// <summary>Lets the current transaction read what a snapshot is made from, of all tenants.</summary>
    public async Task UseCompilerAsync(CancellationToken cancel)
    {
        RequireTransaction();
        await Database.ExecuteSqlAsync($"SELECT set_config('app.compiler', 'on', true)", cancel);
    }

    /// <summary>
    /// Lets the current transaction read the outbox and mark what was sent. PostgreSQL ends the transaction if this
    /// process disappears, for example with its machine. Otherwise its lock could keep every other relay out for hours.
    /// </summary>
    public async Task UseRelayAsync(CancellationToken cancel)
    {
        RequireTransaction();
        await Database.ExecuteSqlAsync(
            $"SELECT set_config('app.relay', 'on', true), set_config('idle_in_transaction_session_timeout', '30s', true)", cancel);
    }

    /// <summary>
    /// Lets the current transaction read the ledger of all tenants and add to it, and work with rejected events.
    /// As for the relay, PostgreSQL ends the transaction if this process disappears.
    /// </summary>
    public async Task UseLedgerAsync(CancellationToken cancel)
    {
        RequireTransaction();
        await Database.ExecuteSqlAsync(
            $"SELECT set_config('app.ledger', 'on', true), set_config('idle_in_transaction_session_timeout', '30s', true)", cancel);
    }

    /// <summary>
    /// Saves an entry of the ledger with its audit event. Only this save may add to the ledger, and not the rest of the
    /// transaction. If it fails, the transaction cannot go on anyway.
    /// </summary>
    public async Task SaveToLedgerAsync(CancellationToken cancel)
    {
        RequireTransaction();
        await Database.ExecuteSqlAsync($"SELECT set_config('app.ledger', 'on', true)", cancel);
        await SaveChangesAsync(cancel);
        await Database.ExecuteSqlAsync($"SELECT set_config('app.ledger', '', true)", cancel);
    }

    /// <summary>
    /// Temporarily enables <c>app.ledger</c> for reading aggregate usage per deployment across tenants,
    /// then clears it immediately.
    /// </summary>
    public async Task<T> ReadLedgerAggregateAsync<T>(Func<Task<T>> query, CancellationToken cancel)
    {
        RequireTransaction();
        await Database.ExecuteSqlAsync($"SELECT set_config('app.ledger', 'on', true)", cancel);
        try
        {
            return await query();
        }
        finally
        {
            try
            {
                await Database.ExecuteSqlAsync($"SELECT set_config('app.ledger', '', true)", CancellationToken.None);
            }
            catch
            {
                // Best-effort reset: do not mask an earlier exception if the transaction is aborted or connection closed.
            }
        }
    }

    /// <summary>Takes a lock that ends with the transaction. False if someone else has it.</summary>
    public async Task<bool> TryLockAsync(long id, CancellationToken cancel)
    {
        RequireTransaction();
        return (await Database.SqlQuery<bool>($"SELECT pg_try_advisory_xact_lock({id}) AS \"Value\"").ToListAsync(cancel)).Single();
    }

    /// <summary>
    /// Takes the next policy version. Other policy changes wait until this transaction ends,
    /// so versions become visible in order. Call it as late as possible.
    /// </summary>
    public async Task<long> AdvancePolicyAsync(CancellationToken cancel)
    {
        RequireTransaction();
        // The clock is read before the wait for the row, so it can be behind the version before this one.
        var versions = await Database.SqlQuery<long>(
            $"UPDATE policy_counter SET version = version + 1, changed_at = GREATEST(changed_at, {Clock.Now}) RETURNING version").ToListAsync(cancel);
        PolicyChanged = false;
        return versions.Single();
    }

    private void RequireTransaction()
    {
        if (Database.CurrentTransaction is null)
        {
            throw new InvalidOperationException("The tenant setting lasts for one transaction, so one must be open.");
        }
    }

    public override Task<int> SaveChangesAsync(bool acceptAllChangesOnSuccess, CancellationToken cancellationToken = default)
    {
        ChangeTracker.DetectChanges();
        var changed = ChangeTracker.Entries()
            .Where(e => e.State is EntityState.Added or EntityState.Modified or EntityState.Deleted).ToList();
        if (changed.Count > 0 && !changed.Any(e => e.Entity is AuditEvent))
        {
            throw new InvalidOperationException("Every change needs an audit event in the same save.");
        }
        foreach (var entry in changed.Where(e => e.State == EntityState.Modified))
        {
            if (entry.Entity is IVersioned versioned)
            {
                versioned.RowVersion++;
            }
        }
        PolicyChanged |= changed.Any(e => e.Entity is IPolicyInput);
        return base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken);
    }

    protected override void ConfigureConventions(ModelConfigurationBuilder configurationBuilder)
    {
        configurationBuilder.Properties<Status>().HaveConversion<SnakeCaseEnumConverter<Status>>();
        configurationBuilder.Properties<Scope>().HaveConversion<SnakeCaseEnumConverter<Scope>>();
        configurationBuilder.Properties<TenantRole>().HaveConversion<SnakeCaseEnumConverter<TenantRole>>();
    }

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<Tenant>(e =>
        {
            e.ToTable("tenants", t => t.HasCheckConstraint("ck_tenants_status", "status IN ('active', 'disabled')"));
            e.HasIndex(x => x.Name).IsUnique();
        });
        modelBuilder.Entity<Membership>(e =>
        {
            e.ToTable("memberships", t => t.HasCheckConstraint("ck_memberships_role", "role IN ('tenant_viewer', 'tenant_admin')"));
            e.HasIndex(x => new { x.TenantId, x.Issuer, x.Subject }).IsUnique();
            e.HasIndex(x => new { x.Issuer, x.Subject }); // for the list of a person's own tenants
            e.HasOne<Tenant>().WithMany().HasForeignKey(x => x.TenantId).OnDelete(DeleteBehavior.Restrict);
            e.HasQueryFilter(x => x.TenantId == tenantId);
        });
        modelBuilder.Entity<Project>(e =>
        {
            e.ToTable("projects", t => t.HasCheckConstraint("ck_projects_status", "status IN ('active', 'disabled')"));
            e.HasAlternateKey(x => new { x.TenantId, x.Id });
            e.HasIndex(x => new { x.TenantId, x.Name }).IsUnique();
            e.HasOne<Tenant>().WithMany().HasForeignKey(x => x.TenantId).OnDelete(DeleteBehavior.Restrict);
            e.HasQueryFilter(x => x.TenantId == tenantId);
        });
        modelBuilder.Entity<ApiKey>(e =>
        {
            e.ToTable("api_keys", t => t.HasCheckConstraint("ck_api_keys_hash", "secret_sha256 ~ '^[0-9a-f]{64}$'"));
            e.HasAlternateKey(x => new { x.TenantId, x.ProjectId, x.Id });
            // A revoked or rotated key gives up its name.
            e.HasIndex(x => new { x.ProjectId, x.Name }).IsUnique().HasFilter("revoked_at IS NULL AND rotated_at IS NULL");
            e.HasIndex(x => x.RotatedFrom).IsUnique();
            // The tenant is part of the key, so a row cannot point into another tenant.
            e.HasOne<Project>().WithMany().HasForeignKey(x => new { x.TenantId, x.ProjectId })
                .HasPrincipalKey(x => new { x.TenantId, x.Id }).OnDelete(DeleteBehavior.Restrict);
            e.HasOne<ApiKey>().WithMany().HasForeignKey(x => new { x.TenantId, x.ProjectId, x.RotatedFrom })
                .HasPrincipalKey(x => new { x.TenantId, x.ProjectId, x.Id }).OnDelete(DeleteBehavior.Restrict);
            e.HasQueryFilter(x => x.TenantId == tenantId);
        });
        modelBuilder.Entity<Limit>(e =>
        {
            e.ToTable("limits", t =>
            {
                t.HasCheckConstraint("ck_limits_scope_type", "scope_type IN ('tenant', 'project', 'key')");
                t.HasCheckConstraint("ck_limits_own_tenant", "scope_type <> 'tenant' OR scope_id = tenant_id");
            });
            e.HasKey(x => new { x.ScopeType, x.ScopeId });
            e.HasOne<Tenant>().WithMany().HasForeignKey(x => x.TenantId).OnDelete(DeleteBehavior.Restrict);
            e.HasQueryFilter(x => x.TenantId == tenantId);
        });
        modelBuilder.Entity<OutboxMessage>(e =>
        {
            e.ToTable("outbox", t => t.HasCheckConstraint("ck_outbox_topic", $"topic IN ('{OutboxMessage.Revoked}', '{OutboxMessage.Restored}')"));
            e.Property(x => x.Id).UseIdentityAlwaysColumn();
            e.Property(x => x.Payload).HasColumnType("jsonb");
            // The relay asks twice a second, and almost every row is already sent.
            e.HasIndex(x => x.Id).HasDatabaseName("IX_outbox_unsent").HasFilter("sent_at IS NULL");
        });
        modelBuilder.Entity<UsageEntry>(e =>
        {
            e.ToTable("usage_entries", t =>
            {
                t.HasCheckConstraint("ck_usage_entries_kind", $"kind IN ('{UsageEntry.Settlement}', '{UsageEntry.UncertainHold}', '{UsageEntry.Adjustment}')");
                t.HasCheckConstraint("ck_usage_entries_basis", $"basis IN ('{UsageEntry.Estimated}', '{UsageEntry.ProviderReported}', '{UsageEntry.Reconciled}')");
                t.HasCheckConstraint("ck_usage_entries_attempt", "attempt_no >= 1 AND sequence >= 0");
                t.HasCheckConstraint("ck_usage_entries_month", "month ~ '^[0-9]{6}$'");
                // An adjustment holds a difference, which can be below zero.
                t.HasCheckConstraint("ck_usage_entries_amounts", $"kind = '{UsageEntry.Adjustment}' OR (estimated_input_tokens >= 0 " +
                    "AND estimated_output_tokens >= 0 AND input_tokens >= 0 AND output_tokens >= 0 AND cost_micro_usd >= 0)");
                t.HasCheckConstraint("ck_usage_entries_cache", "cached_input_tokens >= 0 AND cache_write_tokens >= 0 " +
                    $"AND (kind = '{UsageEntry.Adjustment}' OR cached_input_tokens + cache_write_tokens <= input_tokens)");
                t.HasCheckConstraint("ck_usage_entries_prompt", "(prompt_id IS NULL) = (prompt_version IS NULL) AND (prompt_version IS NULL OR prompt_version >= 1)");
            });
            // The defaults are for a control plane of v0.1.0, which does not know the columns.
            e.Property(x => x.CachedInputTokens).HasDefaultValue(0L);
            e.Property(x => x.CacheWriteTokens).HasDefaultValue(0L);
            e.Property(x => x.Id).UseIdentityAlwaysColumn();
            e.HasIndex(x => new { x.RequestId, x.AttemptNo, x.Kind, x.Sequence }).IsUnique();
            // One attempt, one charge: also when a settlement and an uncertain hold arrive for it (INV-05).
            e.HasIndex(x => new { x.RequestId, x.AttemptNo }).IsUnique()
                .HasDatabaseName("IX_usage_entries_one_charge").HasFilter($"kind <> '{UsageEntry.Adjustment}'");
            e.HasIndex(x => new { x.TenantId, x.Month });
            e.HasQueryFilter(x => x.TenantId == tenantId);
        });
        modelBuilder.Entity<BudgetTotal>(e =>
        {
            e.ToTable("budget_totals");
            e.HasKey(x => new { x.Month, x.Scope });
            e.Property(x => x.Spent).HasColumnType("numeric");
        });
        modelBuilder.Entity<UsageReject>(e =>
        {
            e.ToTable("usage_rejects");
            e.HasKey(x => x.StreamId);
            // Not jsonb, which refuses some characters and does not keep the order.
            e.Property(x => x.Fields).HasColumnType("json");
        });
        modelBuilder.Entity<Session>(e =>
        {
            e.ToTable("sessions", t => t.HasCheckConstraint("ck_sessions_hash", "id_sha256 ~ '^[0-9a-f]{64}$'"));
            e.HasKey(x => x.IdSha256);
        });
        modelBuilder.Entity<DataProtectionKey>(e =>
        {
            e.ToTable("data_protection_keys");
            e.HasKey(x => x.Name);
        });
        modelBuilder.Entity<AuditEvent>(e =>
        {
            e.ToTable("audit_events");
            e.Property(x => x.Changes).HasColumnType("jsonb");
            e.HasIndex(x => new { x.TenantId, x.Id });
            e.HasOne<Tenant>().WithMany().HasForeignKey(x => x.TenantId).OnDelete(DeleteBehavior.Restrict);
            e.HasQueryFilter(x => x.TenantId == tenantId);
        });

        modelBuilder.Entity<RoutingDraft>(e =>
        {
            e.ToTable("routing_draft", t => t.HasCheckConstraint("ck_routing_draft_one_row", $"id = '{RoutingDraft.OnlyId}'"));
            e.Property(x => x.Content).HasColumnType("jsonb");
        });
        modelBuilder.Entity<PolicyVersion>(e =>
        {
            e.ToTable("policy_versions");
            e.HasKey(x => x.Version);
            e.Property(x => x.Version).ValueGeneratedNever();
            e.Property(x => x.Content).HasColumnType("jsonb");
            e.HasOne<PolicyVersion>().WithMany().HasForeignKey(x => x.RolledBackFrom).OnDelete(DeleteBehavior.Restrict);
        });
        modelBuilder.Entity<PolicyCounter>(e =>
        {
            e.ToTable("policy_counter", t =>
            {
                t.HasCheckConstraint("ck_policy_counter_one_row", $"id = {PolicyCounter.OnlyId}");
                t.HasCheckConstraint("ck_policy_counter_prompt_bytes", "prompt_bytes >= 0");
            });
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.PromptBytes).HasDefaultValue(0L);
        });
        modelBuilder.Entity<Prompt>(e =>
        {
            e.ToTable("prompts", t => t.HasCheckConstraint("ck_prompts_name", "name ~ '^[a-z0-9][a-z0-9-]{0,63}$'"));
            e.HasAlternateKey(x => new { x.TenantId, x.Id });
            e.HasIndex(x => new { x.ProjectId, x.Name }).IsUnique();
            e.HasIndex(x => new { x.TenantId, x.ProjectId, x.Id });
            e.HasOne<Project>().WithMany().HasForeignKey(x => new { x.TenantId, x.ProjectId })
                .HasPrincipalKey(x => new { x.TenantId, x.Id }).OnDelete(DeleteBehavior.Restrict);
            e.HasQueryFilter(x => x.TenantId == tenantId);
        });
        modelBuilder.Entity<PromptVersion>(e =>
        {
            e.ToTable("prompt_versions", t =>
            {
                t.HasCheckConstraint("ck_prompt_versions_version", "version >= 1");
                t.HasCheckConstraint("ck_prompt_versions_bytes", "snapshot_bytes >= 1");
                t.HasCheckConstraint("ck_prompt_versions_sha256", "content_sha256 ~ '^[0-9a-f]{64}$'");
            });
            e.HasKey(x => new { x.PromptId, x.Version });
            e.Property(x => x.Messages).HasColumnType("jsonb");
            e.HasOne<Prompt>().WithMany().HasForeignKey(x => new { x.TenantId, x.PromptId })
                .HasPrincipalKey(x => new { x.TenantId, x.Id }).OnDelete(DeleteBehavior.Restrict);
            e.HasQueryFilter(x => x.TenantId == tenantId);
        });
        modelBuilder.Entity<Evaluation>(e =>
        {
            e.ToTable("evaluations", t =>
            {
                t.HasCheckConstraint("ck_evaluations_sha256", "test_set_sha256 ~ '^[0-9a-f]{64}$'");
                t.HasCheckConstraint("ck_evaluations_repeat", "repeat >= 1");
                t.HasCheckConstraint("ck_evaluations_counts",
                    "total_cases >= 1 AND passed_cases >= 0 AND failed_cases >= 0 AND error_cases >= 0 AND total_requests >= 0 AND median_latency_ms >= 0");
            });
            e.Property(x => x.Results).HasColumnType("jsonb");
            e.HasIndex(x => new { x.TenantId, x.ProjectId, x.CreatedAt, x.Id }).IsDescending(false, false, true, true);
            e.HasIndex(x => new { x.TenantId, x.ProjectId, x.TestSetSha256 });
            e.HasOne<Project>().WithMany().HasForeignKey(x => new { x.TenantId, x.ProjectId })
                .HasPrincipalKey(x => new { x.TenantId, x.Id }).OnDelete(DeleteBehavior.Restrict);
            e.HasQueryFilter(x => x.TenantId == tenantId);
        });
        modelBuilder.Entity<PromptRollout>(e =>
        {
            e.ToTable("prompt_rollouts", t =>
            {
                t.HasCheckConstraint("ck_prompt_rollouts_environment", "environment IN ('development', 'staging', 'production')");
                t.HasCheckConstraint("ck_prompt_rollouts_sequence", "sequence >= 1");
                t.HasCheckConstraint("ck_prompt_rollouts_state",
                    "(stable_version IS NULL AND new_version IS NULL AND percent IS NULL) OR " +
                    "(stable_version >= 1 AND ((new_version IS NULL AND percent IS NULL) OR " +
                    "(new_version >= 1 AND new_version <> stable_version AND percent >= 0 AND percent <= 99)))");
            });
            e.HasKey(x => new { x.PromptId, x.Environment, x.Sequence });
            e.HasOne<Prompt>().WithMany().HasForeignKey(x => new { x.TenantId, x.PromptId })
                .HasPrincipalKey(x => new { x.TenantId, x.Id }).OnDelete(DeleteBehavior.Restrict);
            e.HasQueryFilter(x => x.TenantId == tenantId);
        });

        modelBuilder.Entity<ProviderAccount>(e =>
        {
            e.ToTable("provider_accounts", t =>
            {
                t.HasCheckConstraint("ck_provider_accounts_provider",
                    "provider IN ('fake', 'openai', 'anthropic', 'openai_compatible', 'openrouter', 'gemini')");
                t.HasCheckConstraint("ck_provider_accounts_billing_mode",
                    "billing_mode IN ('tracked_ledger', 'free', 'external_synced')");
                t.HasCheckConstraint("ck_provider_accounts_thresholds",
                    "(low_balance_threshold_micro_usd IS NULL OR low_balance_threshold_micro_usd >= 0) AND (monthly_token_quota IS NULL OR monthly_token_quota >= 0)");
                t.HasCheckConstraint("ck_provider_accounts_external",
                    "(external_remaining_micro_usd IS NULL OR external_remaining_micro_usd >= 0) AND (external_limit_micro_usd IS NULL OR external_limit_micro_usd >= 0)");
            });
            e.Property(x => x.Name).HasMaxLength(128);
            e.Property(x => x.Notes).HasMaxLength(500);
            e.Property(x => x.Enabled).HasDefaultValue(true);
            e.HasIndex(x => x.CredentialRef).IsUnique().HasFilter("credential_ref IS NOT NULL AND credential_ref <> ''");
        });
        modelBuilder.Entity<ProviderAccountCredit>(e =>
        {
            e.ToTable("provider_account_credits", t =>
            {
                t.HasCheckConstraint("ck_provider_account_credits_type",
                    "entry_type IN ('top_up', 'adjustment', 'balance_synced')");
            });
            e.Property(x => x.Note).HasMaxLength(300);
            e.HasIndex(x => new { x.AccountId, x.CreatedAt, x.Id }).IsDescending(false, true, true);
            e.HasOne<ProviderAccount>().WithMany().HasForeignKey(x => x.AccountId).OnDelete(DeleteBehavior.Restrict);
        });

        foreach (var entity in modelBuilder.Model.GetEntityTypes())
        {
            foreach (var property in entity.GetProperties())
            {
                property.SetColumnName(SnakeCase.From(property.Name));
                if (property.Name == nameof(IVersioned.RowVersion))
                {
                    property.IsConcurrencyToken = true;
                }
            }
        }
    }
}

/// <summary>How every part of the control plane connects.</summary>
public static class Connection
{
    /// <summary>Without a name, the metrics of Npgsql would show the address, the database, and the user.</summary>
    public static DbContextOptionsBuilder UseTollgate(this DbContextOptionsBuilder options, string? connection) =>
        options.UseNpgsql(connection, npgsql => npgsql.ConfigureDataSource(static source => source.Name = "tollgate-db"));
}
