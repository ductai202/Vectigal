using System.Text.Json.Nodes;
using Tollgate.ControlPlane.Routing;

namespace Tollgate.ControlPlane.Tests;

/// <summary>Validates that RoutingRules matches every vector in contracts/providers/providers.json.</summary>
public sealed class ProviderCatalogTests
{
    private static JsonObject Catalog() =>
        JsonNode.Parse(File.ReadAllText(Repository.PathTo("contracts/providers/providers.json")))!.AsObject();

    [Fact]
    public void Every_provider_matches_shared_capabilities_and_rules()
    {
        var catalog = Catalog();
        var capabilities = JsonNode.Parse(File.ReadAllText(Repository.PathTo("contracts/snapshot/capabilities.json")))!.AsObject();

        foreach (var node in catalog["providers"]!.AsArray())
        {
            var provider = (string)node!["name"]!;
            Assert.True(RoutingRules.Capabilities.ContainsKey(provider), $"Missing provider {provider}");
            Assert.Equal((bool)node["allow_path"]!, RoutingRules.AllowsPath(provider));
            Assert.Equal((bool)node["allow_http_local"]!, RoutingRules.AllowsHttp(provider));
            Assert.Equal((bool)node["credential_required"]!, RoutingRules.RequiresCredential(provider));

            var expectedCaps = capabilities[provider]!.AsArray().Select(c => (string)c!).ToArray();
            Assert.Equal(expectedCaps, RoutingRules.Capabilities[provider]);

            var disallowed = node["disallowed_capabilities"]!.AsArray().Select(c => (string)c!).ToArray();
            foreach (var cap in disallowed)
            {
                Assert.DoesNotContain(cap, RoutingRules.Capabilities[provider]);
            }
        }
    }

    [Fact]
    public void Every_valid_url_vector_is_accepted()
    {
        foreach (var node in Catalog()["url_cases"]!["valid"]!.AsArray())
        {
            var provider = (string)node!["provider"]!;
            var baseUrl = (string)node["base_url"]!;
            Assert.True(RoutingRules.IsValidBaseUrl(baseUrl, provider), $"Expected valid: {provider} {baseUrl}");
        }
    }

    [Fact]
    public void Every_invalid_url_vector_is_rejected()
    {
        foreach (var node in Catalog()["url_cases"]!["invalid"]!.AsArray())
        {
            var provider = (string)node!["provider"]!;
            var baseUrl = (string)node["base_url"]!;
            var reason = (string)node["reason"]!;
            Assert.False(RoutingRules.IsValidBaseUrl(baseUrl, provider), $"Expected invalid ({reason}): {provider} {baseUrl}");
        }
    }

    [Fact]
    public void Every_valid_header_vector_is_accepted()
    {
        foreach (var node in Catalog()["header_cases"]!["valid"]!.AsArray())
        {
            var provider = (string)node!["provider"]!;
            var headers = node["headers"]!.AsObject().ToDictionary(p => p.Key, p => (string)p.Value!);
            Assert.True(RoutingRules.IsValidHeaders(headers, provider, out var error), $"Expected valid for {provider}: {error}");
        }
    }

    [Fact]
    public void Every_invalid_header_vector_is_rejected()
    {
        foreach (var node in Catalog()["header_cases"]!["invalid"]!.AsArray())
        {
            var provider = (string)node!["provider"]!;
            var headers = node["headers"]!.AsObject().ToDictionary(p => p.Key, p => (string)p.Value!);
            var reason = (string)node["reason"]!;
            Assert.False(RoutingRules.IsValidHeaders(headers, provider, out _), $"Expected invalid ({reason}) for {provider}");
        }
    }

    [Fact]
    public void Header_value_length_and_control_characters_are_checked()
    {
        Assert.False(RoutingRules.IsValidHeaders(new Dictionary<string, string> { ["X-Title"] = new string('a', 129) }, "openrouter", out _));
        Assert.True(RoutingRules.IsValidHeaders(new Dictionary<string, string> { ["X-Title"] = new string('a', 128) }, "openrouter", out _));
        Assert.False(RoutingRules.IsValidHeaders(new Dictionary<string, string> { ["HTTP-Referer"] = new string('a', 257) }, "openrouter", out _));
        Assert.True(RoutingRules.IsValidHeaders(new Dictionary<string, string> { ["HTTP-Referer"] = new string('a', 256) }, "openrouter", out _));
        Assert.False(RoutingRules.IsValidHeaders(new Dictionary<string, string> { ["X-Title"] = "" }, "openrouter", out _));
        Assert.False(RoutingRules.IsValidHeaders(new Dictionary<string, string> { ["X-Title"] = "bad\0val" }, "openrouter", out _));
        Assert.False(RoutingRules.IsValidHeaders(new Dictionary<string, string> { ["X-Title"] = "bad\x1fval" }, "openrouter", out _));
        Assert.False(RoutingRules.IsValidHeaders(new Dictionary<string, string> { ["X-Title"] = "bad\x7fval" }, "openrouter", out _));
    }

    [Fact]
    public void Credential_ref_is_required_only_for_cloud_providers()
    {
        Assert.True(RoutingRules.IsValidCredentialRef("", "fake"));
        Assert.True(RoutingRules.IsValidCredentialRef("", "openai_compatible"));
        Assert.False(RoutingRules.IsValidCredentialRef("", "openai"));
        Assert.False(RoutingRules.IsValidCredentialRef("", "anthropic"));
        Assert.False(RoutingRules.IsValidCredentialRef("", "openrouter"));
        Assert.False(RoutingRules.IsValidCredentialRef("", "gemini"));
        Assert.True(RoutingRules.IsValidCredentialRef("openrouter-prod", "openrouter"));
    }

    [Fact]
    public void Routing_diff_reports_changes_to_enabled_and_headers()
    {
        var baseDep = new Deployment("d_1", "openrouter", "eu", "https://openrouter.ai/api/v1", "openai/gpt-4o", "or-key",
            "zero", 128_000, ["tools"], new Price(1_000, 2_000));
        var before = new RoutingDocument([baseDep], []);
        var disabled = new RoutingDocument([baseDep with { Enabled = false }], []);
        Assert.Single(RoutingDiff.Between(before, disabled));

        var withHeaders = new RoutingDocument([baseDep with { Headers = new() { ["X-Title"] = "Tollgate" } }], []);
        Assert.Single(RoutingDiff.Between(before, withHeaders));

        // When enabled is null and headers is null, serialized JSON has neither key (v0.1.0 byte-identical).
        var json = before.ToJson();
        Assert.DoesNotContain("\"enabled\"", json, StringComparison.Ordinal);
        Assert.DoesNotContain("\"headers\"", json, StringComparison.Ordinal);
    }
}
