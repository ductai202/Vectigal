using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tollgate.ControlPlane.Data.Migrations
{
    /// <inheritdoc />
    public partial class ProviderAccounts : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "provider_accounts",
                columns: table => new
                {
                    id = table.Column<string>(type: "text", nullable: false),
                    name = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: false),
                    provider = table.Column<string>(type: "text", nullable: false),
                    credential_ref = table.Column<string>(type: "text", nullable: true),
                    billing_mode = table.Column<string>(type: "text", nullable: false),
                    enabled = table.Column<bool>(type: "boolean", nullable: false, defaultValue: true),
                    low_balance_threshold_micro_usd = table.Column<long>(type: "bigint", nullable: true),
                    monthly_token_quota = table.Column<long>(type: "bigint", nullable: true),
                    external_remaining_micro_usd = table.Column<long>(type: "bigint", nullable: true),
                    external_limit_micro_usd = table.Column<long>(type: "bigint", nullable: true),
                    external_synced_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    notes = table.Column<string>(type: "character varying(500)", maxLength: 500, nullable: true),
                    row_version = table.Column<long>(type: "bigint", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_provider_accounts", x => x.id);
                    table.CheckConstraint("ck_provider_accounts_billing_mode", "billing_mode IN ('tracked_ledger', 'free', 'external_synced')");
                    table.CheckConstraint("ck_provider_accounts_external", "(external_remaining_micro_usd IS NULL OR external_remaining_micro_usd >= 0) AND (external_limit_micro_usd IS NULL OR external_limit_micro_usd >= 0)");
                    table.CheckConstraint("ck_provider_accounts_provider", "provider IN ('fake', 'openai', 'anthropic', 'openai_compatible', 'openrouter', 'gemini')");
                    table.CheckConstraint("ck_provider_accounts_thresholds", "(low_balance_threshold_micro_usd IS NULL OR low_balance_threshold_micro_usd >= 0) AND (monthly_token_quota IS NULL OR monthly_token_quota >= 0)");
                });

            migrationBuilder.CreateTable(
                name: "provider_account_credits",
                columns: table => new
                {
                    id = table.Column<string>(type: "text", nullable: false),
                    account_id = table.Column<string>(type: "text", nullable: false),
                    entry_type = table.Column<string>(type: "text", nullable: false),
                    amount_micro_usd = table.Column<long>(type: "bigint", nullable: false),
                    note = table.Column<string>(type: "character varying(300)", maxLength: 300, nullable: true),
                    author_issuer = table.Column<string>(type: "text", nullable: false),
                    author_subject = table.Column<string>(type: "text", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_provider_account_credits", x => x.id);
                    table.CheckConstraint("ck_provider_account_credits_type", "entry_type IN ('top_up', 'adjustment', 'balance_synced')");
                    table.ForeignKey(
                        name: "FK_provider_account_credits_provider_accounts_account_id",
                        column: x => x.account_id,
                        principalTable: "provider_accounts",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_provider_account_credits_account_id_created_at_id",
                table: "provider_account_credits",
                columns: new[] { "account_id", "created_at", "id" },
                descending: new[] { false, true, true });

            migrationBuilder.CreateIndex(
                name: "IX_provider_accounts_credential_ref",
                table: "provider_accounts",
                column: "credential_ref",
                unique: true,
                filter: "credential_ref IS NOT NULL AND credential_ref <> ''");

            // Written by hand from here on.
            // Both tables are platform-scoped; SnapshotReader reads provider_accounts via app.compiler.
            // provider_account_credits is append-only: tollgate_app has SELECT and INSERT only.
            migrationBuilder.Sql("""
                ALTER TABLE provider_accounts ENABLE ROW LEVEL SECURITY;
                ALTER TABLE provider_accounts FORCE ROW LEVEL SECURITY;
                CREATE POLICY platform ON provider_accounts USING (current_setting('app.platform', true) = 'on');
                CREATE POLICY compiler_read ON provider_accounts FOR SELECT USING (current_setting('app.compiler', true) = 'on');
                REVOKE ALL ON TABLE provider_accounts FROM tollgate_app;
                GRANT SELECT, INSERT, UPDATE ON TABLE provider_accounts TO tollgate_app;

                ALTER TABLE provider_account_credits ENABLE ROW LEVEL SECURITY;
                ALTER TABLE provider_account_credits FORCE ROW LEVEL SECURITY;
                CREATE POLICY platform ON provider_account_credits USING (current_setting('app.platform', true) = 'on');
                REVOKE ALL ON TABLE provider_account_credits FROM tollgate_app;
                GRANT SELECT, INSERT ON TABLE provider_account_credits TO tollgate_app;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "provider_account_credits");

            migrationBuilder.DropTable(
                name: "provider_accounts");
        }
    }
}
