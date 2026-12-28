import { formatBytes, hasMidSystemMessage, parseMessages, parseTemplate, renderTemplate } from './template';

describe('prompt templates', () => {
  const validCases: {
    template: string;
    variables: string[];
    values: Record<string, string>;
    result: string;
  }[] = [
    { template: 'Hello', variables: [], values: {}, result: 'Hello' },
    { template: 'Hello {{name}}!', variables: ['name'], values: { name: 'Kim' }, result: 'Hello Kim!' },
    { template: '{{b}}{{a}}{{b}}', variables: ['b', 'a'], values: { a: '1', b: '2' }, result: '212' },
    {
      template: '{{a}} and {{A}}',
      variables: ['a', 'A'],
      values: { a: 'small', A: 'large' },
      result: 'small and large',
    },
    {
      template: '{{text}}',
      variables: ['text'],
      values: { text: '{{other}} {{text}}' },
      result: '{{other}} {{text}}',
    },
    { template: '{{text}}', variables: ['text'], values: { text: '' }, result: '' },
    {
      template: '{"a": {"b": "{{value}}"}}',
      variables: ['value'],
      values: { value: '}}' },
      result: '{"a": {"b": "}}"}}',
    },
    {
      template: 'Xin chào {{ten_khach}}, 你好 😀',
      variables: ['ten_khach'],
      values: { ten_khach: 'Hoà "\\ \n $& $1' },
      result: 'Xin chào Hoà "\\ \n $& $1, 你好 😀',
    },
    { template: '{name} } }} {{_x1}}', variables: ['_x1'], values: { _x1: 'y' }, result: '{name} } }} y' },
    {
      template: `{{${'a'.repeat(64)}}}`,
      variables: ['a'.repeat(64)],
      values: { ['a'.repeat(64)]: 'ok' },
      result: 'ok',
    },
    { template: '{{a}}}', variables: ['a'], values: { a: '1' }, result: '1}' },
  ];

  const invalidCases = [
    '',
    '{{',
    '{{}}',
    '{{ name }}',
    '{{name',
    '{{name}',
    '{{1a}}',
    '{{a-b}}',
    '{{a.b}}',
    '{{{name}}}',
    '{{tên}}',
    `{{${'a'.repeat(65)}}}`,
    '{{#if a}}x{{/if}}',
    'ok {{name}} then {{',
  ];

  it.each(validCases)('extracts variables and renders valid template: $template', (c) => {
    const parsed = parseTemplate(c.template);
    expect(parsed.ok).toBe(true);
    expect(parsed.variables).toEqual(c.variables);
    expect(renderTemplate(c.template, c.values)).toBe(c.result);
  });

  it.each(invalidCases)('rejects invalid template: %j', (template) => {
    const parsed = parseTemplate(template);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).not.toBeNull();
  });

  it('collects unique variables across messages in order of first use', () => {
    const res = parseMessages([
      { role: 'system', content: 'Help {{company}} users about {{product}}.' },
      { role: 'user', content: '{{customer}} asks about {{product}} for {{company}}.' },
    ]);
    expect(res.ok).toBe(true);
    expect(res.variables).toEqual(['company', 'product', 'customer']);
    expect(res.errors).toEqual([null, null]);
  });

  it('reports per-message template errors', () => {
    const res = parseMessages([
      { role: 'system', content: 'Valid {{ok}}' },
      { role: 'user', content: 'Broken {{1bad}}' },
    ]);
    expect(res.ok).toBe(false);
    expect(res.errors[0]).toBeNull();
    expect(res.errors[1]).toBe('invalid');
  });

  it('detects mid-conversation system or developer messages', () => {
    expect(
      hasMidSystemMessage([
        { role: 'system', content: 'a' },
        { role: 'developer', content: 'b' },
        { role: 'user', content: 'c' },
      ]),
    ).toBe(false);
    expect(
      hasMidSystemMessage([
        { role: 'user', content: 'a' },
        { role: 'system', content: 'b' },
      ]),
    ).toBe(true);
    expect(
      hasMidSystemMessage([
        { role: 'assistant', content: 'a' },
        { role: 'developer', content: 'b' },
      ]),
    ).toBe(true);
    expect(
      hasMidSystemMessage([
        { role: 'system', content: 'a' },
        { role: 'user', content: 'b' },
        { role: 'assistant', content: 'c' },
      ]),
    ).toBe(false);
  });

  it('formats byte counts cleanly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1 KiB');
    expect(formatBytes(38 * 1024)).toBe('38 KiB');
    expect(formatBytes(1024 * 1024)).toBe('1 MiB');
    expect(formatBytes(16 * 1024 * 1024)).toBe('16 MiB');
    expect(formatBytes(1_572_864)).toBe('1.5 MiB');
  });
});
