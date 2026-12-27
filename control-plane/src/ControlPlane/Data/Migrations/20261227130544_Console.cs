using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tollgate.ControlPlane.Data.Migrations
{
    /// <inheritdoc />
    public partial class Console : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "data_protection_keys",
                columns: table => new
                {
                    name = table.Column<string>(type: "text", nullable: false),
                    xml = table.Column<string>(type: "text", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_data_protection_keys", x => x.name);
                });

            migrationBuilder.CreateTable(
                name: "sessions",
                columns: table => new
                {
                    id_sha256 = table.Column<string>(type: "text", nullable: false),
                    issuer = table.Column<string>(type: "text", nullable: false),
                    subject = table.Column<string>(type: "text", nullable: false),
                    display_name = table.Column<string>(type: "text", nullable: true),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    last_seen_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_sessions", x => x.id_sha256);
                    table.CheckConstraint("ck_sessions_hash", "id_sha256 ~ '^[0-9a-f]{64}$'");
                });

            migrationBuilder.CreateIndex(
                name: "IX_memberships_issuer_subject",
                table: "memberships",
                columns: new[] { "issuer", "subject" });

            // Written by hand from here on.
            // A session is visible only to a caller who knows its ID. Everybody may delete those that are over, and a
            // DELETE without a condition reads nothing, so the hourly job needs no right to see them.
            // "app.caller_..." shows a person their own memberships, and the tenants of these. The first condition of
            // own_tenants keeps every other query from looking at memberships.
            migrationBuilder.Sql("""
                ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
                ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
                CREATE POLICY own_session ON sessions USING (id_sha256 = NULLIF(current_setting('app.session', true), ''));
                CREATE POLICY over ON sessions FOR DELETE
                    USING (last_seen_at < now() - interval '30 minutes' OR created_at < now() - interval '8 hours');
                GRANT SELECT, INSERT, DELETE, UPDATE (last_seen_at) ON sessions TO tollgate_app;

                ALTER TABLE data_protection_keys ENABLE ROW LEVEL SECURITY;
                ALTER TABLE data_protection_keys FORCE ROW LEVEL SECURITY;
                CREATE POLICY framework_only ON data_protection_keys USING (current_setting('app.data_protection', true) = 'on');
                GRANT SELECT, INSERT ON data_protection_keys TO tollgate_app;

                CREATE POLICY own_memberships ON memberships FOR SELECT
                    USING (issuer = NULLIF(current_setting('app.caller_issuer', true), '')
                        AND subject = NULLIF(current_setting('app.caller_subject', true), ''));
                CREATE POLICY own_tenants ON tenants FOR SELECT
                    USING (NULLIF(current_setting('app.caller_subject', true), '') IS NOT NULL AND id IN (
                        SELECT tenant_id FROM memberships WHERE issuer = current_setting('app.caller_issuer', true)
                            AND subject = current_setting('app.caller_subject', true)));
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DROP POLICY own_tenants ON tenants;
                DROP POLICY own_memberships ON memberships;
                """);

            migrationBuilder.DropTable(
                name: "data_protection_keys");

            migrationBuilder.DropTable(
                name: "sessions");

            migrationBuilder.DropIndex(
                name: "IX_memberships_issuer_subject",
                table: "memberships");
        }
    }
}
