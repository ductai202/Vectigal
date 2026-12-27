using Npgsql;
using Tollgate.ControlPlane.Console;
using Tollgate.ControlPlane.Revocation;
using Tollgate.ControlPlane.Snapshots;

namespace Tollgate.ControlPlane;

/// <summary>Refuses to start with a configuration that is not safe, for example one that accepts tokens it should not.</summary>
public static class StartupChecks
{
    public static void Verify(IConfiguration configuration, bool development)
    {
        var bearer = configuration.GetSection("Authentication:Schemes:Bearer");
        Database(configuration, "ControlPlane", development);
        Require(bearer.GetSection("ValidAudiences").GetChildren().Any(a => !string.IsNullOrEmpty(a.Value)),
            "Authentication:Schemes:Bearer:ValidAudiences is missing.");
        Require(configuration.GetSection("PlatformAdministrators").GetChildren()
            .All(a => !string.IsNullOrEmpty(a["Issuer"]) && !string.IsNullOrEmpty(a["Subject"])),
            "Each entry of PlatformAdministrators needs an Issuer and a Subject.");
        var redis = configuration.GetConnectionString(RedisSettings.Name) is { Length: > 0 } text
            ? RedisSettings.TryParse(text) ?? throw new InvalidOperationException("ConnectionStrings:Redis is not valid.")
            : null;
        var console = ConsoleSettings.From(configuration)?.Problem(development);
        Require(console is null, console ?? "");
        if (development)
        {
            return;
        }
        Require(configuration[GatewayTokens.Setting] is { Length: > 0 } file && File.Exists(file) && GatewayTokens.Usable(File.ReadLines(file)).Any(),
            "Gateway:TokenFile must name a file with at least one token of 32 characters or more.");
        Require(redis is { Ssl: true }, "ConnectionStrings:Redis is required outside Development, and must have ssl=true.");
        Require(!bearer.GetSection("SigningKeys").Exists(), "Local signing keys are allowed only in Development.");
        Require(Uri.TryCreate(bearer["Authority"], UriKind.Absolute, out var authority) && authority.Scheme == Uri.UriSchemeHttps,
            "Authentication:Schemes:Bearer:Authority must be an https address.");
        Require(!bearer.GetSection("MetadataAddress").Exists() && !bearer.GetSection("ValidIssuer").Exists() && !bearer.GetSection("ValidIssuers").Exists(),
            "Outside Development, the issuer comes from the Authority only.");
        Require(bearer.GetValue("RequireHttpsMetadata", true), "RequireHttpsMetadata can be turned off only in Development.");
    }

    /// <summary>Returns the connection string. Without VerifyFull, Npgsql would also accept a wrong server, or no TLS at all.</summary>
    public static string Database(IConfiguration configuration, string name, bool development)
    {
        var text = configuration.GetConnectionString(name);
        Require(!string.IsNullOrEmpty(text), $"ConnectionStrings:{name} is missing.");
        SslMode mode;
        try
        {
            mode = new NpgsqlConnectionStringBuilder(text).SslMode;
        }
        catch (Exception wrong) when (wrong is ArgumentException or FormatException or InvalidCastException)
        {
            throw new InvalidOperationException($"ConnectionStrings:{name} is not valid."); // without the reason, which can show a password
        }
        Require(development || mode == SslMode.VerifyFull, $"ConnectionStrings:{name} must have SSL Mode=VerifyFull outside Development.");
        return text!;
    }

    private static void Require(bool condition, string message)
    {
        if (!condition)
        {
            throw new InvalidOperationException(message);
        }
    }
}
