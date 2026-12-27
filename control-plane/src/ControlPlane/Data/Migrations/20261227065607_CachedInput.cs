using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Tollgate.ControlPlane.Data.Migrations
{
    /// <inheritdoc />
    public partial class CachedInput : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<long>(
                name: "cache_write_tokens",
                table: "usage_entries",
                type: "bigint",
                nullable: false,
                defaultValue: 0L);

            migrationBuilder.AddColumn<long>(
                name: "cached_input_tokens",
                table: "usage_entries",
                type: "bigint",
                nullable: false,
                defaultValue: 0L);

            migrationBuilder.AddCheckConstraint(
                name: "ck_usage_entries_cache",
                table: "usage_entries",
                sql: "cached_input_tokens >= 0 AND cache_write_tokens >= 0 AND (kind = 'adjustment' OR cached_input_tokens + cache_write_tokens <= input_tokens)");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "ck_usage_entries_cache",
                table: "usage_entries");

            migrationBuilder.DropColumn(
                name: "cache_write_tokens",
                table: "usage_entries");

            migrationBuilder.DropColumn(
                name: "cached_input_tokens",
                table: "usage_entries");
        }
    }
}
