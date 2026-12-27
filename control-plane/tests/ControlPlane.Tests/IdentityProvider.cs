using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace Tollgate.ControlPlane.Tests;

/// <summary>An OIDC provider inside the test process. It answers the calls that the control plane makes to it.</summary>
public sealed class IdentityProvider : HttpMessageHandler
{
    public const string Issuer = "https://idp.test/realm", Client = "tollgate-console";
    private static readonly RsaSecurityKey Key = new(RSA.Create(2048)) { KeyId = "k1" }, Stranger = new(RSA.Create(2048)) { KeyId = "k1" };
    private readonly Dictionary<string, (string Challenge, string Nonce, string Subject, string Fault)> codes = [];

    public bool Down { get; set; }

    /// <summary>What the browser gets after the person has typed the password: the way back, with a code.</summary>
    public string Approve(Uri authorize, string subject, string fault = "")
    {
        var query = QueryHelpers.ParseQuery(authorize.Query);
        Assert.Equal(Issuer + "/auth", authorize.GetLeftPart(UriPartial.Path));
        Assert.Equal(("code", Client, "S256"), (query["response_type"].Single(), query["client_id"].Single(), query["code_challenge_method"].Single()));
        var code = "code-canary-" + Guid.NewGuid().ToString("N");
        codes[code] = (query["code_challenge"].Single()!, query["nonce"].Single()!, subject, fault);
        return QueryHelpers.AddQueryString(query["redirect_uri"].Single()!, new Dictionary<string, string?>
        {
            ["code"] = code,
            ["state"] = fault == "state" ? "something-else" : query["state"].Single(),
        });
    }

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (Down)
        {
            throw new HttpRequestException("The identity provider does not answer.");
        }
        switch (request.RequestUri!.AbsolutePath)
        {
            case "/realm/.well-known/openid-configuration":
                return Json(new { issuer = Issuer, authorization_endpoint = Issuer + "/auth", token_endpoint = Issuer + "/token", jwks_uri = Issuer + "/keys" });
            case "/realm/keys":
                var jwk = JsonWebKeyConverter.ConvertFromRSASecurityKey(new RsaSecurityKey(Key.Rsa.ExportParameters(false)) { KeyId = Key.KeyId });
                return Json(new { keys = new[] { new { kty = jwk.Kty, kid = jwk.Kid, n = jwk.N, e = jwk.E, use = "sig", alg = "RS256" } } });
        }
        var form = QueryHelpers.ParseQuery(await request.Content!.ReadAsStringAsync(cancellationToken));
        if (!codes.Remove(form["code"].Single()!, out var grant)
            || Base64UrlEncoder.Encode(SHA256.HashData(Encoding.ASCII.GetBytes(form["code_verifier"].Single()!))) != grant.Challenge
            || form["client_secret"].Single() != ConsoleApi.ClientSecret)
        {
            return new HttpResponseMessage(HttpStatusCode.BadRequest) { Content = JsonContent.Create(new { error = "invalid_grant" }) };
        }
        var claims = new Dictionary<string, object> { ["nonce"] = grant.Fault == "nonce" ? "another" : grant.Nonce, ["name"] = "Lan Nguyen" };
        if (grant.Fault != "subject")
        {
            claims["sub"] = grant.Subject;
        }
        var now = DateTime.UtcNow.AddHours(grant.Fault == "expired" ? -2 : 0);
        var token = new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Issuer = grant.Fault == "issuer" ? "https://evil.test" : Issuer,
            Audience = grant.Fault == "audience" ? "another-client" : Client,
            Claims = claims,
            IssuedAt = now,
            NotBefore = now,
            Expires = now.AddMinutes(10),
            SigningCredentials = new SigningCredentials(grant.Fault == "signature" ? Stranger : Key, SecurityAlgorithms.RsaSha256),
        });
        return Json(new { access_token = "token-canary", token_type = "Bearer", id_token = token });
    }

    private static HttpResponseMessage Json(object body) => new(HttpStatusCode.OK) { Content = JsonContent.Create(body) };
}
