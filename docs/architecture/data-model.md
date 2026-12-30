# Data Model

- Status: Approved on 2026-12-24
- Date: 2026-12-23

PostgreSQL is authoritative. Only the control plane connects to it. Each table is created by a migration in the phase that first needs it, not all at once.

```mermaid
erDiagram
    TENANTS ||--o{ PROJECTS : owns
    PROJECTS ||--o{ API_KEYS : owns
    PROJECTS ||--o{ PROMPTS : owns
    PROJECTS ||--o{ EVALUATIONS : owns
    PROMPTS ||--o{ PROMPT_VERSIONS : has
    PROMPTS ||--o{ PROMPT_ROLLOUTS : "rolled out by"
    TENANTS ||--o{ MEMBERSHIPS : has
    TENANTS ||--o{ LIMITS : "limited by"
    ROUTING_DRAFT ||--o{ POLICY_VERSIONS : "published as"
    POLICY_VERSIONS ||..o{ USAGE_ENTRIES : "named in"
    API_KEYS ||..o{ USAGE_ENTRIES : "named in"
    PROMPTS ||..o{ USAGE_ENTRIES : "named in"
    PROVIDER_ACCOUNTS ||--o{ PROVIDER_ACCOUNT_CREDITS : "tracks"
    TENANTS ||..o{ AUDIT_EVENTS : "named in"
```

A dotted line is an ID without a foreign key.

## Tables

### Identity and access (Phase 4)

| Table | Key columns | Constraints |
| --- | --- | --- |
| `tenants` | `id`, `name`, `status`, `allowed_regions`, `allowed_retention`, `allowed_aliases`, `row_version` | `UNIQUE (name)` |
| `projects` | `id`, `tenant_id`, `name`, `status`, `row_version` | `UNIQUE (tenant_id, name)`, `UNIQUE (tenant_id, id)` |
| `api_keys` | `id`, `tenant_id`, `project_id`, `name`, `secret_sha256`, `expires_at`, `revoked_at`, `rotated_at`, `rotated_from`, `aliases`, `row_version` | `FK (tenant_id, project_id)`. `UNIQUE (project_id, name)` for keys that are not revoked or rotated. `UNIQUE (rotated_from)`. |
| `memberships` | `id`, `tenant_id`, `issuer`, `subject`, `role`, `row_version` | `UNIQUE (tenant_id, issuer, subject)` |

### Models and policy (Phase 4)

| Table | Key columns | Constraints |
| --- | --- | --- |
| `routing_draft` | `id`, `content`, `updated_at`, `row_version` | One row. `content` holds the deployments, prices, and aliases as one document |
| `policy_versions` | `version`, `content`, `publisher_issuer`, `publisher_subject`, `published_at`, `rolled_back_from` | `PK (version)`. Rows are never updated. Routing only, never keys |
| `policy_counter` | `id`, `version`, `changed_at`, `prompt_bytes` | One row. `version` is raised by every change that a snapshot can show; `prompt_bytes` tracks total active prompt snapshot bytes across all tenants (`prompt_bytes >= 0`) |
| `limits` (Phase 5) | `tenant_id`, `scope_type`, `scope_id`, `rpm`, `burst`, `tpm`, `concurrency`, `monthly_budget_micro_usd`, `row_version` | `PK (scope_type, scope_id)`. A null value is no limit, and 0 blocks |

Routing was first designed as five tables. [ADR-0010](../adr/0010-policy-versions.md) explains why it is one document.

### Accounting (Phase 5)

Open reservations exist only in Redis.

| Table | Key columns | Constraints |
| --- | --- | --- |
| `usage_entries` | `id`, `tenant_id`, `project_id`, `api_key_id`, `request_id`, `attempt_no`, `kind`, `sequence`, `basis`, `outcome`, `alias`, `deployment_id`, `price_version`, `policy_version`, estimated and charged token counts, `cached_input_tokens`, `cache_write_tokens`, `cost_micro_usd`, `trace_id`, `prompt_id`, `prompt_version`, `month`, `occurred_at`, `recorded_at` | `UNIQUE (request_id, attempt_no, kind, sequence)`, and only one row per attempt that is not an `adjustment`. `(prompt_id IS NULL) = (prompt_version IS NULL)` and `prompt_version >= 1`. Append-only. No foreign keys, see [the design](limits-and-ledger.md#5b-from-estimate-to-ledger) |
| `budget_totals` | `month`, `scope`, `spent` | Primary key `(month, scope)`. Only a trigger on `usage_entries` and the daily check write it ([ADR-0021](../adr/0021-budget-totals.md)) |
| `usage_rejects` | `stream_id`, `fields`, `reason`, `recorded_at` | `PK (stream_id)`. Usage events that could not be understood, and second charges for the same attempt |

- `kind` is `settlement`, `uncertain_hold`, or `adjustment`.
- `basis` is `estimated`, `provider_reported`, or `reconciled`.
- `cached_input_tokens` and `cache_write_tokens` are parts of `input_tokens`. They are 0 if the price has no numbers for a cache ([ADR-0022](../adr/0022-prices-with-four-numbers.md)).
- A correction is a new `adjustment` row holding the difference. The sum of rows is always the current cost.
- `trace_id` (Phase 8b) is null if the trace of the attempt was not kept, and for entries from before the column. It is only for looking things up. An adjustment gets the value of its charge.
- `prompt_id` and `prompt_version` (Phase 8c) are both set when a request used a prompt, and both null otherwise. An adjustment inherits them from its attempt.

### Operations (Phase 4)

| Table | Key columns | Constraints |
| --- | --- | --- |
| `audit_events` | `id`, `tenant_id`, `actor_issuer`, `actor_subject`, `action`, `target`, `changes`, `trace_id`, `occurred_at` | `tenant_id` is null for routing changes. The application role has insert and select only |
| `outbox` (Phase 5) | `id`, `topic`, `payload`, `created_at`, `sent_at` | Used only to publish revocations to Redis. Requests may insert. Only the relay may read, mark, and delete |

### Sign-in (Phase 8a)

| Table | Key columns | Constraints |
| --- | --- | --- |
| `sessions` | `id_sha256`, `issuer`, `subject`, `display_name`, `created_at`, `last_seen_at` | A transaction sees only the session whose hash it knows |
| `data_protection_keys` | `name`, `xml`, `created_at` | Keys of ASP.NET Core for the cookies of a sign-in that is under way. They open no session |

### Prompts (Phase 8c)

| Table | Key columns | Constraints |
| --- | --- | --- |
| `prompts` | `id`, `tenant_id`, `project_id`, `name`, `description`, `owner`, `created_at`, `updated_at`, `row_version` | `PK (id)`, `UNIQUE (tenant_id, id)`, `UNIQUE (project_id, name)`, `FK (tenant_id, project_id)`. `name` matches `^[a-z0-9][a-z0-9-]{0,63}$` and never changes |
| `prompt_versions` | `prompt_id`, `version`, `tenant_id`, `messages`, `variables`, `note`, `content_sha256`, `snapshot_bytes`, `author_issuer`, `author_subject`, `created_at` | `PK (prompt_id, version)`, `FK (tenant_id, prompt_id)`. `version >= 1`, `snapshot_bytes >= 1`, `content_sha256` is 64 lowercase hex digits. Append-only (INV-17): `tollgate_app` has `SELECT` and `INSERT` only |
| `prompt_rollouts` | `prompt_id`, `environment`, `sequence`, `tenant_id`, `stable_version`, `new_version`, `percent`, `author_issuer`, `author_subject`, `created_at` | `PK (prompt_id, environment, sequence)`, `FK (tenant_id, prompt_id)`. `environment IN ('development', 'staging', 'production')`, `sequence >= 1`. Highest `sequence` is in force; `stable_version IS NULL` means not in use. Append-only: `tollgate_app` has `SELECT` and `INSERT` only |

All three prompt tables have forced row-level security with `tenant_isolation` (for API requests) and `compiler_read` (for the snapshot compiler). `tollgate_app` can update only `description`, `owner`, `updated_at`, and `row_version` on `prompts`, and `prompt_bytes` on `policy_counter`.

### Evaluations (Phase 8d)

| Table | Key columns | Constraints |
| --- | --- | --- |
| `evaluations` | `id`, `tenant_id`, `project_id`, `test_set_name`, `test_set_sha256`, `model`, `prompt_id`, `prompt_environment`, `prompt_version`, `repeat`, `incomplete`, `stop_reason`, `total_cases`, `passed_cases`, `failed_cases`, `error_cases`, `total_requests`, `median_latency_ms`, `started_at`, `finished_at`, `uploader_issuer`, `uploader_subject`, `created_at`, `results` | `PK (id)`, `FK (tenant_id, project_id)` to `projects`, `ck_evaluations_counts` (`total_cases >= 1` and non-negative counts/latency), `ck_evaluations_repeat` (`repeat >= 1`), `ck_evaluations_sha256` (`^[0-9a-f]{64}$`). Indexed by `(tenant_id, project_id, created_at DESC, id DESC)` and `(tenant_id, project_id, test_set_sha256)`. Append-only: `tollgate_app` has `SELECT` and `INSERT` only |

`evaluations` has forced row-level security with `tenant_isolation` (`tenant_id = NULLIF(current_setting('app.tenant_id', true), '')`). `results` (`jsonb`) stores per-case and per-run scores, check kinds, latencies, and `request_id`s only — never questions, variable values, or answers. Cost is never stored in `evaluations`; it is summed live from `usage_entries` for `(tenant_id, project_id)` on read.

### Provider accounts (Phase 11)

| Table | Key columns | Constraints |
| --- | --- | --- |
| `provider_accounts` | `id`, `name`, `provider`, `credential_ref`, `billing_mode`, `enabled`, `low_balance_threshold_micro_usd`, `monthly_token_quota`, `external_remaining_micro_usd`, `external_limit_micro_usd`, `external_synced_at`, `notes`, `row_version`, `created_at`, `updated_at` | `PK (id)`, unique partial index on `credential_ref` when non-empty. `provider IN ('fake', 'openai', 'anthropic', 'openai_compatible', 'openrouter', 'gemini')`, `billing_mode IN ('tracked_ledger', 'free', 'external_synced')`, non-negative thresholds/balances. Zero secrets stored |
| `provider_account_credits` | `id`, `account_id`, `entry_type`, `amount_micro_usd`, `note`, `author_issuer`, `author_subject`, `created_at` | `PK (id)`, `FK (account_id)` to `provider_accounts` (`ON DELETE RESTRICT`). `entry_type IN ('top_up', 'adjustment', 'balance_synced')`. Indexed by `(account_id, created_at DESC, id DESC)`. Append-only: `tollgate_app` has `SELECT` and `INSERT` only |

Both tables are platform-scoped with forced row-level security (`platform` policy using `app.platform = 'on'`, plus `compiler_read` on `provider_accounts` for snapshot compilation via `app.compiler = 'on'`). `provider_accounts` stores metadata and externally synced balance snapshots only—never provider API keys.

## Rules

- **Money** is a `bigint` in micro-USD. Each attempt's cost is rounded up once, so rounding adds less than one micro-USD per attempt. Floating point is not used.
- **Tenant isolation** has three layers: authorization in the application, tenant ID in composite foreign keys, and PostgreSQL row-level security as a safety net. The application role does not own the tables and cannot bypass row-level security.
- **Concurrent edits** are detected with `row_version`, exposed as `ETag`. A stale update returns `412`.
- **Transactions.** A configuration change and its audit event commit together. From Phase 5, a revocation, its audit event, and its outbox row commit together. A usage event is deleted from Redis only after its ledger entry is committed.
- **Duplicates** from the usage stream hit the unique constraint and change nothing.
- **Migrations** are backward-compatible for one release (expand, then contract) and run as a separate job, never at application startup.
- **Retention:** sent rows of the `outbox` are deleted after 30 days. The plan for the ledger is 13 months, and for the audit log 12 months, but **nothing deletes them yet** (nor `evaluations`). Prompt templates and versions are stored in PostgreSQL and active versions travel in policy snapshots; request inputs, variable values, and model responses are not stored.
- **Partitioning** `usage_entries` by month is deferred until measured volume needs it. Partitioning would force the partition column into the unique constraint that prevents double charging, so it is not a free change.

## Why there is no `organizations` table

The brief lists organizations and tenants. In v1 the **tenant** is the single isolation boundary. A second level above it would add authorization rules to every query before any workflow uses it. A nullable `organization_id` on `tenants` can be added later without rewriting data.

## Redis keys

| Key | Type | Purpose |
| --- | --- | --- |
| `hydrated` (5c) | String | Present only when counters are trustworthy |
| `revoked:{key\|project\|tenant}:{id}` | String, 24 h expiry | Revocation fast path |
| `rate:{scope}:{id}`, `tokens:{scope}:{id}` | Hash | Token buckets, using Redis server time |
| `inflight:{scope}:{id}` | Sorted set | Concurrency leases by expiry |
| `budget:{scope}:{id}:{yyyymm}` | Hash | `spent` and `reserved`, in micro-USD |
| `reservation:{request}:{attempt}` | String in 5a, hash from 5b | Estimated tokens of one open attempt |
| `closed:{request}:{attempt}` | String, 1 h, or 24 h after a sweep | Stops a second close. After a sweep it holds what was charged |
| `reservations:expiry` | Sorted set | Work list for the sweeper |
| `reservations:unreadable` | Sorted set | What the sweeper could not read. Normally absent |
| `usage-events` | Stream | Consumed by the control plane, deleted after commit |

Budget months follow UTC. An attempt is charged to the month in which it was reserved, even if it settles in the next one.

The revocation expiry is longer than the 15-minute snapshot limit. By the time a marker expires, any gateway still serving has a snapshot that already omits the key.
