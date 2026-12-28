const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export type TemplateError = 'empty' | 'invalid';

export interface TemplateSegment {
  kind: 'text' | 'var';
  value: string;
}

export interface ParsedTemplate {
  ok: boolean;
  error: TemplateError | null;
  variables: string[];
  segments: TemplateSegment[];
}

/**
 * Parses a prompt message template according to contracts/prompts/templates.json:
 * Every `{{` must start `{{name}}` where `name` is `[A-Za-z_][A-Za-z0-9_]{0,63}`.
 * Everything else is literal text. Variables are unique in order of first use.
 */
export function parseTemplate(template: string): ParsedTemplate {
  if (template.length === 0) {
    return { ok: false, error: 'empty', variables: [], segments: [] };
  }
  const variables: string[] = [];
  const seen = new Set<string>();
  const segments: TemplateSegment[] = [];

  let i = 0;
  while (i < template.length) {
    const start = template.indexOf('{{', i);
    if (start === -1) {
      segments.push({ kind: 'text', value: template.slice(i) });
      break;
    }
    if (start > i) {
      segments.push({ kind: 'text', value: template.slice(i, start) });
    }
    const close = template.indexOf('}}', start + 2);
    if (close === -1) {
      return { ok: false, error: 'invalid', variables, segments };
    }
    const name = template.slice(start + 2, close);
    if (!NAME.test(name)) {
      return { ok: false, error: 'invalid', variables, segments };
    }
    if (!seen.has(name)) {
      seen.add(name);
      variables.push(name);
    }
    segments.push({ kind: 'var', value: name });
    i = close + 2;
  }

  return { ok: true, error: null, variables, segments };
}

/** Inserts values once without re-reading them as templates or special replacement patterns. */
export function renderTemplate(template: string, values: Readonly<Record<string, string>>): string {
  const parsed = parseTemplate(template);
  if (!parsed.ok) {
    return template;
  }
  return parsed.segments.map((s) => (s.kind === 'var' ? (values[s.value] ?? '') : s.value)).join('');
}

export interface ParsedMessages {
  ok: boolean;
  variables: string[];
  errors: (TemplateError | null)[];
  segments: TemplateSegment[][];
}

export function parseMessages(messages: readonly { role: string; content: string }[]): ParsedMessages {
  const variables: string[] = [];
  const seen = new Set<string>();
  const errors: (TemplateError | null)[] = [];
  const segments: TemplateSegment[][] = [];
  let ok = messages.length > 0;

  for (const m of messages) {
    const parsed = parseTemplate(m.content);
    errors.push(parsed.error);
    segments.push(parsed.segments);
    if (!parsed.ok) {
      ok = false;
    }
    for (const v of parsed.variables) {
      if (!seen.has(v)) {
        seen.add(v);
        variables.push(v);
      }
    }
  }
  return { ok, variables, errors, segments };
}

/** True if any system or developer message follows a user or assistant message. */
export function hasMidSystemMessage(messages: readonly { role: string; content?: string }[]): boolean {
  let seenConversation = false;
  for (const m of messages) {
    if (m.role === 'user' || m.role === 'assistant') {
      seenConversation = true;
    } else if (seenConversation && (m.role === 'system' || m.role === 'developer')) {
      return true;
    }
  }
  return false;
}

const KIB = 1024;
const MIB = 1024 * 1024;

/** Formats byte counts using binary units (B, KiB, MiB). */
export function formatBytes(bytes: number): string {
  const sign = bytes < 0 ? '-' : '';
  const abs = Math.abs(bytes);
  if (abs < KIB) {
    return `${sign}${abs} B`;
  }
  if (abs < MIB) {
    return `${sign}${Math.round(abs / KIB)} KiB`;
  }
  const mib = abs / MIB;
  const text = Number.isInteger(mib) ? String(mib) : mib.toFixed(1);
  return `${sign}${text} MiB`;
}
