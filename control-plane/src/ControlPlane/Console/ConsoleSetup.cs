using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.DataProtection.KeyManagement;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;
using Microsoft.IdentityModel.Tokens;
using Tollgate.ControlPlane.Access;

namespace Tollgate.ControlPlane.Console;

/// <summary>Signing in through the identity provider, and the files of the console. Only if it is configured.</summary>
public static partial class ConsoleSetup
{
    /// <summary>The scheme that looks at a token if there is one, and at the session otherwise.</summary>
    public const string Either = "either";
    private const string SignIn = "signin", Callback = "/signin/callback";

    /// <summary>The first part of every address that is a screen. The API is not among them, so a typo there gives no page.</summary>
    private static readonly string[] Screens = ["/", "/tenants/{**rest}", "/routing/{**rest}", "/providers/{**rest}", "/audit"];

    public static void AddConsole(this WebApplicationBuilder builder, AuthenticationBuilder authentication, ConsoleSettings settings)
    {
        authentication
            .AddPolicyScheme(Either, null, either => either.ForwardDefaultSelector = http =>
                http.Request.Headers.Authorization.Count > 0 || !http.Request.Cookies.ContainsKey(SessionHandler.Cookie)
                    ? JwtBearerDefaults.AuthenticationScheme
                    : SessionHandler.Name)
            .AddScheme<AuthenticationSchemeOptions, SessionHandler>(SessionHandler.Name, null)
            .AddOpenIdConnect(SignIn, oidc => Configure(oidc, settings));
        builder.Services.AddDataProtection().SetApplicationName("tollgate");
        builder.Services.AddSingleton<StoredKeys>();
        builder.Services.AddSingleton<IConfigureOptions<KeyManagementOptions>>(services =>
            new ConfigureOptions<KeyManagementOptions>(keys => keys.XmlRepository = services.GetRequiredService<StoredKeys>()));
        builder.Services.AddHostedService<SessionCleaner>();
    }

    private static void Configure(OpenIdConnectOptions oidc, ConsoleSettings settings)
    {
        oidc.Authority = settings.Authority;
        oidc.RequireHttpsMetadata = settings.Authority.StartsWith("https:", StringComparison.Ordinal); // http only in Development
        oidc.ClientId = settings.ClientId;
        oidc.ClientSecret = File.ReadAllText(settings.ClientSecretFile).Trim();
        oidc.CallbackPath = Callback;
        oidc.SignInScheme = SessionHandler.Name;
        oidc.ResponseType = OpenIdConnectResponseType.Code;
        oidc.ResponseMode = OpenIdConnectResponseMode.Query;
        oidc.UsePkce = true;
        oidc.SaveTokens = false; // the console calls nobody else for this person
        oidc.MapInboundClaims = false;
        oidc.ClaimActions.Clear(); // it would remove the issuer
        oidc.RemoteAuthenticationTimeout = oidc.ProtocolValidator.NonceLifetime = TimeSpan.FromMinutes(10);

        var rules = oidc.TokenValidationParameters;
        rules.ValidateIssuer = rules.ValidateAudience = rules.ValidateLifetime = rules.ValidateIssuerSigningKey = true;
        rules.RequireSignedTokens = rules.RequireExpirationTime = true;
        rules.ClockSkew = TimeSpan.FromSeconds(30);
        rules.ValidAlgorithms = [SecurityAlgorithms.RsaSha256, SecurityAlgorithms.RsaSsaPssSha256, SecurityAlgorithms.EcdsaSha256];

        // Lax, because the identity provider sends the browser back from another site.
        foreach (var cookie in new[] { oidc.CorrelationCookie, oidc.NonceCookie })
        {
            cookie.SameSite = SameSiteMode.Lax;
            cookie.SecurePolicy = CookieSecurePolicy.Always;
        }
        oidc.Events = new OpenIdConnectEvents
        {
            OnRedirectToIdentityProvider = context =>
            {
                // Not from the request, whose host and scheme can be those of a proxy.
                context.ProtocolMessage.RedirectUri = settings.PublicAddress + Callback;
                return Task.CompletedTask;
            },
            OnTokenValidated = context =>
            {
                if (Caller.From(context.Principal!) is null)
                {
                    context.Fail("The token has no subject.");
                }
                return Task.CompletedTask;
            },
            OnRemoteFailure = context =>
            {
                // The kind only. A message can hold what the identity provider sent.
                LogRefused(context.HttpContext.RequestServices.GetRequiredService<ILogger<ConsoleSettings>>(), context.Failure?.GetType().Name);
                context.Response.Redirect("/?signin=failed");
                context.HandleResponse();
                return Task.CompletedTask;
            },
        };
    }

    public static void UseConsoleFiles(this WebApplication app) => app.UseStaticFiles(Files());

    public static void MapConsole(this WebApplication app)
    {
        app.MapGet("/signin", StartAsync).AllowAnonymous().ExcludeFromDescription();
        app.MapPost("/signout", async (HttpContext http) =>
        {
            await http.SignOutAsync(SessionHandler.Name);
            return TypedResults.NoContent();
        }).ExcludeFromDescription();
        foreach (var screen in Screens)
        {
            app.MapFallbackToFile(screen, "index.html", Files()).AllowAnonymous();
        }
    }

    private static async Task StartAsync(HttpContext http, string? @return, ILogger<ConsoleSettings> log)
    {
        try
        {
            await http.ChallengeAsync(SignIn, new AuthenticationProperties { RedirectUri = IsOwnPath(@return) ? @return : "/" });
        }
        catch (InvalidOperationException) when (!http.Response.HasStarted) // the settings of the identity provider could not be read
        {
            LogUnavailable(log);
            http.Response.Redirect("/?signin=unavailable");
        }
    }

    /// <summary>A browser reads "//host" and "/\host" as another site, and leaves out tabs and line breaks.</summary>
    private static bool IsOwnPath(string? path) =>
        path is ['/', ..] && path is not ['/', '/' or '\\', ..] && !path.Any(char.IsControl);

    private static StaticFileOptions Files() => new()
    {
        OnPrepareResponse = context =>
        {
            var headers = context.Context.Response.Headers;
            headers.ContentSecurityPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; " +
                "connect-src 'self'; form-action 'none'; base-uri 'self'; frame-ancestors 'none'";
            headers.XContentTypeOptions = "nosniff";
            headers["Referrer-Policy"] = "same-origin";
            // The build puts a hash of the content into these names, so a new version has a new name.
            headers.CacheControl = Hashed().IsMatch(context.File.Name) ? "public, max-age=31536000, immutable" : "no-cache";
        },
    };

    [GeneratedRegex(@"-[A-Z0-9]{8}\.\w+$")]
    private static partial Regex Hashed();

    [LoggerMessage(Level = LogLevel.Warning, Message = "The identity provider did not sign a person in: {Kind}")]
    private static partial void LogRefused(ILogger logger, string? kind);

    [LoggerMessage(Level = LogLevel.Warning, Message = "The settings of the identity provider could not be read")]
    private static partial void LogUnavailable(ILogger logger);
}
