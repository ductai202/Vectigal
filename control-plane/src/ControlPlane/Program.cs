using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using Tollgate.ControlPlane;
using Tollgate.ControlPlane.Access;
using Tollgate.ControlPlane.Audit;
using Tollgate.ControlPlane.Console;
using Tollgate.ControlPlane.Data;
using Tollgate.ControlPlane.Evaluations;
using Tollgate.ControlPlane.Keys;
using Tollgate.ControlPlane.Limits;
using Tollgate.ControlPlane.Members;
using Tollgate.ControlPlane.Projects;
using Tollgate.ControlPlane.Prompts;
using Tollgate.ControlPlane.Providers;
using Tollgate.ControlPlane.Revocation;
using Tollgate.ControlPlane.Routing;
using Tollgate.ControlPlane.Snapshots;
using Tollgate.ControlPlane.Tenants;
using Tollgate.ControlPlane.Usage;

var builder = WebApplication.CreateBuilder(args);

if (args is ["migrate"])
{
    await Migrator.RunAsync(StartupChecks.Database(builder.Configuration, "Owner", builder.Environment.IsDevelopment()), CancellationToken.None);
    return;
}

StartupChecks.Verify(builder.Configuration, builder.Environment.IsDevelopment());
builder.WebHost.ConfigureKestrel(kestrel => kestrel.Limits.MaxRequestBodySize = 64 * 1024);

// Issuer, audience, and keys come from Authentication:Schemes:Bearer. The checks are fixed here,
// because the framework turns a check off when its setting is missing.
var console = ConsoleSettings.From(builder.Configuration);
var signedIn = console is null ? JwtBearerDefaults.AuthenticationScheme : ConsoleSetup.Either;
var authentication = builder.Services.AddAuthentication(signedIn).AddJwtBearer(bearer =>
{
    bearer.MapInboundClaims = false;
    var rules = bearer.TokenValidationParameters;
    rules.ValidateIssuer = rules.ValidateAudience = rules.ValidateLifetime = rules.ValidateIssuerSigningKey = true;
    rules.RequireSignedTokens = rules.RequireExpirationTime = true;
    rules.ClockSkew = TimeSpan.FromSeconds(30);
    rules.ValidAlgorithms = builder.Configuration.GetSection("Authentication:Schemes:Bearer:SigningKeys").Exists()
        ? [SecurityAlgorithms.HmacSha256]
        : [SecurityAlgorithms.RsaSha256, SecurityAlgorithms.RsaSsaPssSha256, SecurityAlgorithms.EcdsaSha256];
    bearer.Events = new JwtBearerEvents
    {
        OnTokenValidated = context =>
        {
            if (Caller.From(context.Principal!) is null)
            {
                context.Fail("The token has no subject.");
            }
            return Task.CompletedTask;
        },
    };
});
if (console is not null)
{
    builder.AddConsole(authentication, console);
}
builder.Services.AddAuthorizationBuilder()
    .SetFallbackPolicy(new AuthorizationPolicyBuilder(signedIn).RequireAuthenticatedUser().Build());

builder.Services.AddDbContext<ControlPlaneDb>(db => db.UseTollgate(builder.Configuration.GetConnectionString("ControlPlane")));
builder.AddTelemetry();
builder.Services.AddSingleton<PlatformAdministrators>();
builder.Services.AddSingleton<GatewayTokens>();
builder.Services.AddSingleton<ProviderHealthReader>();
builder.Services.AddScoped<AuditLog>();
builder.Services.AddScoped<TenantTransaction>();
builder.Services.AddHttpContextAccessor();
builder.Services.AddHostedService<RevocationRelay>();
builder.Services.AddHostedService<UsageRecorder>();
builder.Services.AddHostedService<TotalsCheck>();
builder.Services.AddProblemDetails();
builder.Services.AddOpenApi(PublishedContract.Configure);
builder.Services.Configure<RouteHandlerOptions>(routes => routes.ThrowOnBadRequest = true);
builder.Services.ConfigureHttpJsonOptions(json =>
{
    json.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower;
    json.SerializerOptions.UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow;
    json.SerializerOptions.RespectNullableAnnotations = true;
    json.SerializerOptions.RespectRequiredConstructorParameters = true;
    json.SerializerOptions.NumberHandling = JsonNumberHandling.Strict;
    json.SerializerOptions.Converters.Add(new JsonStringEnumConverter(JsonNamingPolicy.SnakeCaseLower, allowIntegerValues: false));
});

var app = builder.Build();

app.UseExceptionHandler(new ExceptionHandlerOptions
{
    // For example the lookup of a session, which happens before any endpoint.
    StatusCodeSelector = error => TenantTransaction.IsUnavailable(error) ? StatusCodes.Status503ServiceUnavailable : StatusCodes.Status500InternalServerError,
});
app.UseStatusCodePages();
app.Use(async (http, next) =>
{
    try
    {
        await next(http);
    }
    catch (BadHttpRequestException bad) when (!http.Response.HasStarted)
    {
        IResult reply = TenantTransaction.Find<JsonException>(bad) is { } json
            ? TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                [JsonPath(json)] = ["This JSON field is missing, unknown, or has the wrong type."],
            })
            : TypedResults.Problem(statusCode: bad.StatusCode);
        await reply.ExecuteAsync(http);
    }
});
if (console is not null)
{
    app.UseConsoleFiles();
}
app.UseAuthentication();
app.UseAuthorization();

app.MapGet("/livez", () => TypedResults.Ok()).AllowAnonymous().ExcludeFromDescription();
app.MapGet("/readyz", ReadyAsync).AllowAnonymous().ExcludeFromDescription();
if (app.Environment.IsDevelopment())
{
    app.MapOpenApi().AllowAnonymous();
}

app.MapSnapshot();
var admin = app.MapGroup("/admin/v1").AddEndpointFilter((context, next) =>
    context.HttpContext.RequestServices.GetRequiredService<TenantTransaction>().InvokeAsync(context, next));
admin.MapTenants();
admin.MapMembers();
admin.MapProjects();
admin.MapKeys();
admin.MapPrompts();
admin.MapEvaluations();
admin.MapLimits();
admin.MapRouting();
admin.MapProviders();
admin.MapAudit();
admin.MapUsage();
admin.MapRequests();
admin.MapCorrections();
admin.MapOverview();
if (console is not null)
{
    app.MapConsole();
}

app.Run();

// Ready means that the database answers, and that row-level security applies to this role.
static async Task<IResult> ReadyAsync(ControlPlaneDb db, CancellationToken cancel)
{
    try
    {
        var bypass = await db.Database.SqlQuery<bool>(
            $"SELECT rolsuper OR rolbypassrls AS \"Value\" FROM pg_roles WHERE rolname = current_user").SingleAsync(cancel);
        return bypass ? TypedResults.StatusCode(503) : TypedResults.Ok();
    }
    catch (Exception error) when (TenantTransaction.IsUnavailable(error))
    {
        return TypedResults.StatusCode(503);
    }
}

static string JsonPath(JsonException json) =>
    string.IsNullOrEmpty(json.Path) || json.Path == "$" ? "$" : json.Path.TrimStart('$').TrimStart('.');

public partial class Program;
