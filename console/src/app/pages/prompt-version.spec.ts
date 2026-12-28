import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Account } from '../core/account';
import { me, Screen, TENANT } from '../../testing';
import { PromptVersionPage } from './prompt-version';

const PROMPT_URL = '/tenants/ten_1/projects/prj_1/prompts/prm_1';

const PROMPT_VIEW = {
  id: 'prm_1',
  project_id: 'prj_1',
  name: 'support-reply',
  description: 'Answers customer questions',
  owner: 'Support team',
  latest_version: 8,
  environments: [],
  tenant_prompt_bytes: 1024,
  tenant_prompt_bytes_limit: 1024 * 1024,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-26T09:12:00Z',
  etag: '"5"',
};

const VERSION_8 = {
  version: 8,
  messages: [
    { role: 'system', content: 'You answer customers of {{company}}.' },
    { role: 'user', content: '{{customer_name}} asks about {{product}}.' },
  ],
  variables: ['company', 'customer_name', 'product'],
  note: 'Previous note',
  content_sha256: 'a'.repeat(64),
  snapshot_bytes: 512,
  author_issuer: 'https://idp.test',
  author_subject: 'lan',
  created_at: '2026-12-25T10:00:00Z',
};

async function open(role: 'tenant_viewer' | 'tenant_admin', latestVersion = 8) {
  const screen = await Screen.open(PromptVersionPage, { tenant: 'ten_1', project: 'prj_1', prompt: 'prm_1' });
  void TestBed.inject(Account).load();
  await screen.answer('/me', me(role));
  await screen.answer('/tenants/ten_1', TENANT);
  await screen.answer(PROMPT_URL, { ...PROMPT_VIEW, latest_version: latestVersion });
  if (latestVersion > 0) {
    await screen.answer(`${PROMPT_URL}/versions/${latestVersion}`, VERSION_8);
  }
  return screen;
}

describe('PromptVersionPage', () => {
  it('prefills from latest version, extracts variables, previews, and saves a new version', async () => {
    const screen = await open('tenant_admin', 8);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

    expect(screen.text).toContain('Starts from version 8');
    expect(screen.text).toContain('company');
    expect(screen.text).toContain('customer_name');
    expect(screen.text).toContain('product');
    expect(screen.text).toContain('Values can hold instructions from a stranger');
    expect(screen.button('Save as version 9')).toBeDefined();

    await screen.type('What changed', 'Never promise a refund');
    await screen.press('Save as version 9');

    const req = await screen.answer(
      PROMPT_URL + '/versions',
      { ...VERSION_8, version: 9, note: 'Never promise a refund' },
      201,
    );
    expect(req.method).toBe('POST');
    expect(req.body).toEqual({
      messages: VERSION_8.messages,
      note: 'Never promise a refund',
    });
    expect(navigate).toHaveBeenCalledWith(['/tenants', 'ten_1', 'projects', 'prj_1', 'prompts', 'prm_1']);
  });

  it('warns when a system message follows a user message', async () => {
    const screen = await open('tenant_admin', 8);
    expect(document.querySelector('[data-testid="mid-system-warning"]')).toBeNull();

    await screen.press('Add message');
    const selects = [...document.querySelectorAll<HTMLSelectElement>('select')];
    const lastSelect = selects.at(-1)!;
    lastSelect.value = 'system';
    lastSelect.dispatchEvent(new Event('change'));
    await screen.settle();

    expect(document.querySelector('[data-testid="mid-system-warning"]')).not.toBeNull();
  });

  it('blocks saving when template syntax is invalid', async () => {
    const screen = await open('tenant_admin', 0);
    const textarea = document.querySelector<HTMLTextAreaElement>('textarea')!;
    textarea.value = 'Hello {{1bad}}';
    textarea.dispatchEvent(new Event('input'));
    await screen.settle();

    expect(screen.text).toContain('Invalid variable syntax');
    await screen.press('Save as version 1');
    screen.server.expectNone(PROMPT_URL + '/versions');
  });

  it('blocks viewers from saving a version', async () => {
    const screen = await open('tenant_viewer', 8);
    expect(screen.text).toContain('Your role cannot create prompt versions');
    expect(screen.button('Save as version 9')).toBeUndefined();
  });

  it('displays the field validation error from a 400 ValidationProblem response', async () => {
    const screen = await open('tenant_admin', 8);
    await screen.press('Save as version 9');
    await screen.answer(
      PROMPT_URL + '/versions',
      { errors: { messages: ['Total prompt text must be at most 32768 UTF-8 bytes.'] } },
      400,
    );
    expect(screen.text).toContain('Total prompt text must be at most 32768 UTF-8 bytes.');
  });
});
