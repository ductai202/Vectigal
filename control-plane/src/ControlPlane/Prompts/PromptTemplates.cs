using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http.HttpResults;
using Tollgate.ControlPlane.Access;
using Tollgate.ControlPlane.Snapshots;

namespace Tollgate.ControlPlane.Prompts;

public sealed record PromptMessage(string Role, string Content);

/// <summary>One literal or variable piece of a parsed template.</summary>
public readonly record struct TemplatePart(string Value, bool IsVariable);

public sealed record ParsedTemplate(bool IsValid, IReadOnlyList<string> Variables, IReadOnlyList<TemplatePart> Parts, string? Error)
{
    /// <summary>Replaces each variable once. Inserted values are never read as templates.</summary>
    public string Render(IReadOnlyDictionary<string, string> values)
    {
        var result = new StringBuilder();
        foreach (var part in Parts)
        {
            result.Append(part.IsVariable ? values[part.Value] : part.Value);
        }
        return result.ToString();
    }
}

public sealed record ValidatedMessages(ValidationProblem? Problem, string[] Variables, string MessagesJson, string ContentSha256);

/// <summary>Parses and validates prompt templates according to contracts/prompts/templates.json.</summary>
public static class PromptTemplates
{
    public const int MaxMessages = 20;
    public const int MaxVariables = 50;
    public const int MaxContentBytes = 32 * 1024;
    private const int MaxVariableNameLength = 64;

    private static readonly string[] AllowedRoles = ["system", "developer", "user", "assistant"];

    public static ParsedTemplate Parse(string? template)
    {
        if (string.IsNullOrEmpty(template))
        {
            return new(false, [], [], "Content must not be empty.");
        }

        var variables = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var parts = new List<TemplatePart>();
        var position = 0;

        while (position < template.Length)
        {
            var open = template.IndexOf("{{", position, StringComparison.Ordinal);
            if (open < 0)
            {
                parts.Add(new(template[position..], false));
                break;
            }
            if (open > position)
            {
                parts.Add(new(template[position..open], false));
            }

            var nameStart = open + 2;
            var close = template.IndexOf("}}", nameStart, StringComparison.Ordinal);
            if (close < 0)
            {
                return new(false, [], [], "Every {{ must be closed with }}.");
            }

            var nameSpan = template.AsSpan(nameStart, close - nameStart);
            if (!IsVariableName(nameSpan))
            {
                return new(false, [], [], "Variable names must start with an ASCII letter or _, contain only ASCII letters, digits, or _, and have at most 64 characters.");
            }

            var name = nameSpan.ToString();
            if (seen.Add(name))
            {
                variables.Add(name);
            }
            parts.Add(new(name, true));
            position = close + 2;
        }

        return new(true, variables, parts, null);
    }

    public static ValidatedMessages ValidateMessages(IReadOnlyList<PromptMessage>? messages)
    {
        var input = new Input();
        if (messages is null || messages.Count == 0 || messages.Count > MaxMessages)
        {
            input.Check("messages", false, $"Use 1 to {MaxMessages} messages.");
            return new(input.Problem, [], "", "");
        }

        var variables = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        long totalBytes = 0;

        for (var i = 0; i < messages.Count; i++)
        {
            var message = messages[i];
            if (message is null)
            {
                input.Check($"messages[{i}]", false, "A message is required.");
                continue;
            }
            if (!AllowedRoles.Contains(message.Role))
            {
                input.Check($"messages[{i}].role", false, "Use system, developer, user, or assistant.");
            }
            var parsed = Parse(message.Content);
            if (!parsed.IsValid)
            {
                input.Check($"messages[{i}].content", false, parsed.Error!);
                continue;
            }
            totalBytes += Encoding.UTF8.GetByteCount(message.Content);
            foreach (var variable in parsed.Variables)
            {
                if (seen.Add(variable))
                {
                    variables.Add(variable);
                }
            }
        }

        input.Check("messages", totalBytes <= MaxContentBytes, $"Total UTF-8 text of all messages must be at most {MaxContentBytes} bytes.");
        input.Check("messages", variables.Count <= MaxVariables, $"Use at most {MaxVariables} unique variables.");
        if (input.Problem is { } problem)
        {
            return new(problem, [], "", "");
        }

        var json = JsonSerializer.Serialize(messages, Snapshot.Json);
        var sha256 = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(json)));
        return new(null, [.. variables], json, sha256);
    }

    /// <summary>Exact UTF-8 byte length of the version entry as written into the compiled snapshot.</summary>
    public static long SnapshotBytes(long version, IReadOnlyList<PromptMessage> messages) =>
        Encoding.UTF8.GetByteCount(JsonSerializer.Serialize(new SnapshotPromptVersion(version, messages), Snapshot.Json));

    private static bool IsVariableName(ReadOnlySpan<char> name)
    {
        if (name.Length is < 1 or > MaxVariableNameLength)
        {
            return false;
        }
        var first = name[0];
        if (first is not ((>= 'A' and <= 'Z') or (>= 'a' and <= 'z') or '_'))
        {
            return false;
        }
        for (var i = 1; i < name.Length; i++)
        {
            var c = name[i];
            if (c is not ((>= 'A' and <= 'Z') or (>= 'a' and <= 'z') or (>= '0' and <= '9') or '_'))
            {
                return false;
            }
        }
        return true;
    }
}
