using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tollgate.ControlPlane.Data.Migrations
{
    /// <inheritdoc />
    public partial class Prompts : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "prompt_id",
                table: "usage_entries",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<long>(
                name: "prompt_version",
                table: "usage_entries",
                type: "bigint",
                nullable: true);

            migrationBuilder.AddColumn<long>(
                name: "prompt_bytes",
                table: "policy_counter",
                type: "bigint",
                nullable: false,
                defaultValue: 0L);

            migrationBuilder.CreateTable(
                name: "prompts",
                columns: table => new
                {
                    id = table.Column<string>(type: "text", nullable: false),
                    tenant_id = table.Column<string>(type: "text", nullable: false),
                    project_id = table.Column<string>(type: "text", nullable: false),
                    name = table.Column<string>(type: "text", nullable: false),
                    description = table.Column<string>(type: "text", nullable: false),
                    owner = table.Column<string>(type: "text", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    row_version = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_prompts", x => x.id);
                    table.UniqueConstraint("AK_prompts_tenant_id_id", x => new { x.tenant_id, x.id });
                    table.CheckConstraint("ck_prompts_name", "name ~ '^[a-z0-9][a-z0-9-]{0,63}$'");
                    table.ForeignKey(
                        name: "FK_prompts_projects_tenant_id_project_id",
                        columns: x => new { x.tenant_id, x.project_id },
                        principalTable: "projects",
                        principalColumns: new[] { "tenant_id", "id" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "prompt_rollouts",
                columns: table => new
                {
                    prompt_id = table.Column<string>(type: "text", nullable: false),
                    environment = table.Column<string>(type: "text", nullable: false),
                    sequence = table.Column<long>(type: "bigint", nullable: false),
                    tenant_id = table.Column<string>(type: "text", nullable: false),
                    stable_version = table.Column<long>(type: "bigint", nullable: true),
                    new_version = table.Column<long>(type: "bigint", nullable: true),
                    percent = table.Column<int>(type: "integer", nullable: true),
                    author_issuer = table.Column<string>(type: "text", nullable: false),
                    author_subject = table.Column<string>(type: "text", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_prompt_rollouts", x => new { x.prompt_id, x.environment, x.sequence });
                    table.CheckConstraint("ck_prompt_rollouts_environment", "environment IN ('development', 'staging', 'production')");
                    table.CheckConstraint("ck_prompt_rollouts_sequence", "sequence >= 1");
                    table.CheckConstraint("ck_prompt_rollouts_state", "(stable_version IS NULL AND new_version IS NULL AND percent IS NULL) OR (stable_version >= 1 AND ((new_version IS NULL AND percent IS NULL) OR (new_version >= 1 AND new_version <> stable_version AND percent >= 0 AND percent <= 99)))");
                    table.ForeignKey(
                        name: "FK_prompt_rollouts_prompts_tenant_id_prompt_id",
                        columns: x => new { x.tenant_id, x.prompt_id },
                        principalTable: "prompts",
                        principalColumns: new[] { "tenant_id", "id" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "prompt_versions",
                columns: table => new
                {
                    prompt_id = table.Column<string>(type: "text", nullable: false),
                    version = table.Column<long>(type: "bigint", nullable: false),
                    tenant_id = table.Column<string>(type: "text", nullable: false),
                    messages = table.Column<string>(type: "jsonb", nullable: false),
                    variables = table.Column<string[]>(type: "text[]", nullable: false),
                    note = table.Column<string>(type: "text", nullable: true),
                    content_sha256 = table.Column<string>(type: "text", nullable: false),
                    snapshot_bytes = table.Column<long>(type: "bigint", nullable: false),
                    author_issuer = table.Column<string>(type: "text", nullable: false),
                    author_subject = table.Column<string>(type: "text", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_prompt_versions", x => new { x.prompt_id, x.version });
                    table.CheckConstraint("ck_prompt_versions_bytes", "snapshot_bytes >= 1");
                    table.CheckConstraint("ck_prompt_versions_sha256", "content_sha256 ~ '^[0-9a-f]{64}$'");
                    table.CheckConstraint("ck_prompt_versions_version", "version >= 1");
                    table.ForeignKey(
                        name: "FK_prompt_versions_prompts_tenant_id_prompt_id",
                        columns: x => new { x.tenant_id, x.prompt_id },
                        principalTable: "prompts",
                        principalColumns: new[] { "tenant_id", "id" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.AddCheckConstraint(
                name: "ck_usage_entries_prompt",
                table: "usage_entries",
                sql: "(prompt_id IS NULL) = (prompt_version IS NULL) AND (prompt_version IS NULL OR prompt_version >= 1)");

            migrationBuilder.AddCheckConstraint(
                name: "ck_policy_counter_prompt_bytes",
                table: "policy_counter",
                sql: "prompt_bytes >= 0");

            migrationBuilder.CreateIndex(
                name: "IX_prompt_rollouts_tenant_id_prompt_id",
                table: "prompt_rollouts",
                columns: new[] { "tenant_id", "prompt_id" });

            migrationBuilder.CreateIndex(
                name: "IX_prompt_versions_tenant_id_prompt_id",
                table: "prompt_versions",
                columns: new[] { "tenant_id", "prompt_id" });

            migrationBuilder.CreateIndex(
                name: "IX_prompts_project_id_name",
                table: "prompts",
                columns: new[] { "project_id", "name" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_prompts_tenant_id_project_id_id",
                table: "prompts",
                columns: new[] { "tenant_id", "project_id", "id" });

            // Written by hand from here on.
            // Row-level security isolates tenants and lets the snapshot compiler read across tenants.
            // Versions and rollouts are append-only (INV-17): tollgate_app has SELECT and INSERT only.
            foreach (var table in new[] { "prompts", "prompt_versions", "prompt_rollouts" })
            {
                migrationBuilder.Sql($"""
                    ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;
                    ALTER TABLE {table} FORCE ROW LEVEL SECURITY;
                    CREATE POLICY tenant_isolation ON {table}
                        USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
                    CREATE POLICY compiler_read ON {table} FOR SELECT
                        USING (current_setting('app.compiler', true) = 'on');
                    """);
            }

            migrationBuilder.Sql("""
                GRANT SELECT, INSERT ON prompts, prompt_versions, prompt_rollouts TO tollgate_app;
                GRANT UPDATE (description, owner, updated_at, row_version) ON prompts TO tollgate_app;
                GRANT UPDATE (prompt_bytes) ON policy_counter TO tollgate_app;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "prompt_rollouts");

            migrationBuilder.DropTable(
                name: "prompt_versions");

            migrationBuilder.DropTable(
                name: "prompts");

            migrationBuilder.DropCheckConstraint(
                name: "ck_usage_entries_prompt",
                table: "usage_entries");

            migrationBuilder.DropCheckConstraint(
                name: "ck_policy_counter_prompt_bytes",
                table: "policy_counter");

            migrationBuilder.DropColumn(
                name: "prompt_id",
                table: "usage_entries");

            migrationBuilder.DropColumn(
                name: "prompt_version",
                table: "usage_entries");

            migrationBuilder.DropColumn(
                name: "prompt_bytes",
                table: "policy_counter");
        }
    }
}
