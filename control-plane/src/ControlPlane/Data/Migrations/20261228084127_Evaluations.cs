using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tollgate.ControlPlane.Data.Migrations
{
    /// <inheritdoc />
    public partial class Evaluations : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "evaluations",
                columns: table => new
                {
                    id = table.Column<string>(type: "text", nullable: false),
                    tenant_id = table.Column<string>(type: "text", nullable: false),
                    project_id = table.Column<string>(type: "text", nullable: false),
                    test_set_name = table.Column<string>(type: "text", nullable: false),
                    test_set_sha256 = table.Column<string>(type: "text", nullable: false),
                    model = table.Column<string>(type: "text", nullable: false),
                    prompt_id = table.Column<string>(type: "text", nullable: true),
                    prompt_environment = table.Column<string>(type: "text", nullable: true),
                    prompt_version = table.Column<int>(type: "integer", nullable: true),
                    repeat = table.Column<int>(type: "integer", nullable: false),
                    incomplete = table.Column<bool>(type: "boolean", nullable: false),
                    stop_reason = table.Column<string>(type: "text", nullable: true),
                    total_cases = table.Column<int>(type: "integer", nullable: false),
                    passed_cases = table.Column<int>(type: "integer", nullable: false),
                    failed_cases = table.Column<int>(type: "integer", nullable: false),
                    error_cases = table.Column<int>(type: "integer", nullable: false),
                    total_requests = table.Column<int>(type: "integer", nullable: false),
                    median_latency_ms = table.Column<int>(type: "integer", nullable: false),
                    started_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    finished_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    uploader_issuer = table.Column<string>(type: "text", nullable: false),
                    uploader_subject = table.Column<string>(type: "text", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    results = table.Column<string>(type: "jsonb", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_evaluations", x => x.id);
                    table.CheckConstraint("ck_evaluations_counts", "total_cases >= 1 AND passed_cases >= 0 AND failed_cases >= 0 AND error_cases >= 0 AND total_requests >= 0 AND median_latency_ms >= 0");
                    table.CheckConstraint("ck_evaluations_repeat", "repeat >= 1");
                    table.CheckConstraint("ck_evaluations_sha256", "test_set_sha256 ~ '^[0-9a-f]{64}$'");
                    table.ForeignKey(
                        name: "FK_evaluations_projects_tenant_id_project_id",
                        columns: x => new { x.tenant_id, x.project_id },
                        principalTable: "projects",
                        principalColumns: new[] { "tenant_id", "id" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_evaluations_tenant_id_project_id_created_at_id",
                table: "evaluations",
                columns: new[] { "tenant_id", "project_id", "created_at", "id" },
                descending: new[] { false, false, true, true });

            migrationBuilder.CreateIndex(
                name: "IX_evaluations_tenant_id_project_id_test_set_sha256",
                table: "evaluations",
                columns: new[] { "tenant_id", "project_id", "test_set_sha256" });

            // Written by hand from here on.
            // Row-level security isolates tenants, and evaluations are append-only: tollgate_app has SELECT and INSERT only.
            migrationBuilder.Sql("""
                ALTER TABLE evaluations ENABLE ROW LEVEL SECURITY;
                ALTER TABLE evaluations FORCE ROW LEVEL SECURITY;
                CREATE POLICY tenant_isolation ON evaluations
                    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
                REVOKE ALL ON TABLE evaluations FROM tollgate_app;
                GRANT SELECT, INSERT ON TABLE evaluations TO tollgate_app;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "evaluations");
        }
    }
}
