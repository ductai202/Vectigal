using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tollgate.ControlPlane.Data.Migrations
{
    /// <inheritdoc />
    public partial class BudgetTotals : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "budget_totals",
                columns: table => new
                {
                    month = table.Column<string>(type: "text", nullable: false),
                    scope = table.Column<string>(type: "text", nullable: false),
                    spent = table.Column<decimal>(type: "numeric", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_budget_totals", x => new { x.month, x.scope });
                });

            // Written by hand from here on.
            // The trigger runs once for each statement, and "added" has only the rows that were really added. It writes in
            // a fixed order, so that two statements rarely wait for each other in a circle.
            // Creating it waits for open inserts and blocks new ones until the end of this migration. So the sum after it
            // has every entry that the trigger did not see, and no other.
            migrationBuilder.Sql("""
                ALTER TABLE budget_totals ENABLE ROW LEVEL SECURITY;
                ALTER TABLE budget_totals FORCE ROW LEVEL SECURITY;
                CREATE POLICY ledger_only ON budget_totals USING (current_setting('app.ledger', true) = 'on')
                    WITH CHECK (current_setting('app.ledger', true) = 'on');
                GRANT SELECT, INSERT, UPDATE ON budget_totals TO tollgate_app;

                CREATE FUNCTION add_to_budget_totals() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
                    INSERT INTO budget_totals AS t (month, scope, spent)
                    SELECT month, CASE WHEN GROUPING(tenant_id) = 0 THEN 'tenant:' || tenant_id WHEN GROUPING(project_id) = 0 THEN 'project:' || project_id
                        ELSE 'key:' || api_key_id END AS scope, sum(cost_micro_usd)
                    FROM added GROUP BY month, GROUPING SETS (tenant_id, project_id, api_key_id)
                    ORDER BY month, scope
                    ON CONFLICT (month, scope) DO UPDATE SET spent = t.spent + excluded.spent;
                    RETURN NULL;
                END $$;
                CREATE TRIGGER add_to_budget_totals AFTER INSERT ON usage_entries REFERENCING NEW TABLE AS added
                    FOR EACH STATEMENT EXECUTE FUNCTION add_to_budget_totals();

                SELECT set_config('app.ledger', 'on', true);
                INSERT INTO budget_totals (month, scope, spent)
                SELECT month, CASE WHEN GROUPING(tenant_id) = 0 THEN 'tenant:' || tenant_id WHEN GROUPING(project_id) = 0 THEN 'project:' || project_id
                    ELSE 'key:' || api_key_id END, sum(cost_micro_usd)
                FROM usage_entries GROUP BY month, GROUPING SETS (tenant_id, project_id, api_key_id);
                SELECT set_config('app.ledger', '', true);
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Nothing is lost, because the ledger still has everything.
            migrationBuilder.Sql("""
                DROP TRIGGER add_to_budget_totals ON usage_entries;
                DROP FUNCTION add_to_budget_totals();
                """);

            migrationBuilder.DropTable(
                name: "budget_totals");
        }
    }
}
