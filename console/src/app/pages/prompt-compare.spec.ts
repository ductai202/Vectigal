import { TestBed } from '@angular/core/testing';
import { Account } from '../core/account';
import { me, Screen, TENANT } from '../../testing';
import { PromptComparePage } from './prompt-compare';

const PROMPT_URL = '/tenants/ten_1/projects/prj_1/prompts/prm_1';

const PROMPT_VIEW = {
  id: 'prm_1',
  project_id: 'prj_1',
  name: 'support-reply',
  description: 'Answers customer questions',
  owner: 'Support team',
  latest_version: 2,
  environments: [],
  tenant_prompt_bytes: 2048,
  tenant_prompt_bytes_limit: 1024 * 1024,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-26T09:12:00Z',
  etag: '"2"',
};

const V1 = {
  version: 1,
  messages: [{ role: 'system', content: 'Help {{company}} customers.' }],
  variables: ['company'],
  note: 'Initial version',
  content_sha256: 'a'.repeat(64),
  snapshot_bytes: 1000,
  author_issuer: 'https://idp.test',
  author_subject: 'huy',
  created_at: '2026-12-20T09:00:00Z',
};

const V2 = {
  version: 2,
  messages: [
    { role: 'system', content: 'Help {{company}} customers politely.' },
    { role: 'user', content: 'Product: {{product}}' },
  ],
  variables: ['company', 'product'],
  note: 'Add product variable',
  content_sha256: 'b'.repeat(64),
  snapshot_bytes: 1400,
  author_issuer: 'https://idp.test',
  author_subject: 'lan',
  created_at: '2026-12-25T10:00:00Z',
};

describe('PromptComparePage', () => {
  it('loads two versions from query params and shows messages, variables, and size difference', async () => {
    const screen = await Screen.open(PromptComparePage, {
      tenant: 'ten_1',
      project: 'prj_1',
      prompt: 'prm_1',
      a: '1',
      b: '2',
    });
    void TestBed.inject(Account).load();
    await screen.answer('/me', me('tenant_viewer'));
    await screen.answer('/tenants/ten_1', TENANT);
    await screen.answer(PROMPT_URL, PROMPT_VIEW);
    await screen.answer(PROMPT_URL + '/versions', {
      items: [
        { ...V2, messages: undefined },
        { ...V1, messages: undefined },
      ],
      next_cursor: null,
    });
    await screen.answer(PROMPT_URL + '/versions/1', V1);
    await screen.answer(PROMPT_URL + '/versions/2', V2);

    expect(screen.text).toContain('support-reply');
    expect(screen.text).toContain('Initial version');
    expect(screen.text).toContain('Add product variable');
    expect(screen.text).toContain('Help {{company}} customers.');
    expect(screen.text).toContain('Help {{company}} customers politely.');
    expect(screen.text).toContain('Product: {{product}}');
    expect(screen.text).toContain('Added variables');
    expect(screen.text).toContain('product');
    expect(screen.text).toContain('+400 B');
  });

  it('explains when fewer than two versions exist', async () => {
    const screen = await Screen.open(PromptComparePage, {
      tenant: 'ten_1',
      project: 'prj_1',
      prompt: 'prm_1',
    });
    void TestBed.inject(Account).load();
    await screen.answer('/me', me('tenant_viewer'));
    await screen.answer('/tenants/ten_1', TENANT);
    await screen.answer(PROMPT_URL, { ...PROMPT_VIEW, latest_version: 1 });
    await screen.answer(PROMPT_URL + '/versions', {
      items: [{ ...V1, messages: undefined }],
      next_cursor: null,
    });

    expect(screen.text).toContain('Create at least two versions to compare them.');
  });
});
