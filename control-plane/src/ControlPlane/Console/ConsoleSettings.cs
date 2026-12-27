namespace Tollgate.ControlPlane.Console;

/// <summary>How people sign in to the console. Without the section <c>Console</c> there is no console.</summary>
public sealed record ConsoleSettings(string Authority, string ClientId, string ClientSecretFile, string PublicAddress)
{
    public const string Section = "Console";

    public static ConsoleSettings? From(IConfiguration configuration)
    {
        var section = configuration.GetSection(Section);
        return section.GetChildren().Any(value => !string.IsNullOrEmpty(value.Value))
            ? new ConsoleSettings(section["Authority"] ?? "", section["ClientId"] ?? "", section["ClientSecretFile"] ?? "", section["PublicAddress"] ?? "")
            : null;
    }

    /// <summary>What is wrong with the settings, or null.</summary>
    public string? Problem(bool development) =>
        !IsAddress(Authority, development) ? "Console:Authority must be an https address."
        : ClientId.Length == 0 ? "Console:ClientId is missing."
        : !File.Exists(ClientSecretFile) || File.ReadAllText(ClientSecretFile).Trim().Length == 0 ? "Console:ClientSecretFile must name a file with the secret."
        : !IsAddress(PublicAddress, development) || new Uri(PublicAddress).PathAndQuery != "/" || PublicAddress.EndsWith('/')
            ? "Console:PublicAddress must be the https address of the console in the browser, without a path."
        : null;

    private static bool IsAddress(string text, bool development) =>
        Uri.TryCreate(text, UriKind.Absolute, out var address) && (address.Scheme == Uri.UriSchemeHttps || (development && address.Scheme == Uri.UriSchemeHttp));
}
