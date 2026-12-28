import { TestBed } from '@angular/core/testing';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { me, Screen, TENANT } from '../../testing';
import { PromptPage } from './prompt';

const PROMPT_URL = '/tenants/ten_1/projects/prj_1/prompts/prm_1';

function env(
  environment: string,
  stable_version: number | null = null,
  new_version: number | null = null,
  percent: number | null = null,
  sequence = 0,
) {
  return {
    environment,
    sequence,
    stable_version,
    new_version,
    percent,
    updated_at: sequence > 0 ? '2026-12-26T09:12:00Z' : null,
    author_subject: sequence > 0 ? 'lan' : null,
    etag: `"${sequence}"`,
  };
}

const PROMPT_VIEW = {
  id: 'prm_1',
  project_id: 'prj_1',
  name: 'support-reply',
  description: 'Answers customer questions',
  owner: 'Support team',
  latest_version: 8,
  environments: [
    env('development', null, null, null, 0),
    env('staging', 8, null, null, 2),
    env('production', 7, 8, 20, 4),
  ],
  tenant_prompt_bytes: 38 * 1024,
  tenant_prompt_bytes_limit: 1024 * 1024,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-26T09:12:00Z',
  etag: '"5"',
};

const VERSIONS = [
  {
    version: 8,
    variables: ['company', 'product'],
    note: 'Ask for serial number first',
    content_sha256: 'a'.repeat(64),
    snapshot_bytes: 1500,
    author_issuer: 'https://idp.test',
    author_subject: 'lan',
    created_at: '2026-12-25T10:00:00Z',
  },
  {
    version: 7,
    variables: ['company'],
    note: 'Shorter answers',
    content_sha256: 'b'.repeat(64),
    snapshot_bytes: 1200,
    author_issuer: 'https://idp.test',
    author_subject: 'huy',
    created_at: '2026-12-20T09:00:00Z',
  },
];

const HISTORY = [
  {
    sequence: 4,
    stable_version: 7,
    new_version: 8,
    percent: 20,
    author_issuer: 'https://idp.test',
    author_subject: 'lan',
    created_at: '2026-12-26T09:12:00Z',
  },
  {
    sequence: 3,
    stable_version: 7,
    new_version: null,
    percent: null,
    author_issuer: 'https://idp.test',
    author_subject: 'huy',
    created_at: '2026-12-21T08:00:00Z',
  },
];

async function open(role: 'tenant_viewer' | 'tenant_admin', view = PROMPT_VIEW) {
  const screen = await Screen.open(PromptPage, { tenant: 'ten_1', project: 'prj_1', prompt: 'prm_1' });
  void TestBed.inject(Account).load();
  await screen.answer('/me', me(role));
  await screen.answer('/tenants/ten_1', TENANT);
  await screen.answer(PROMPT_URL, view, 200, { ETag: view.etag });
  await screen.answer(PROMPT_URL + '/versions', { items: VERSIONS, next_cursor: null });
  await screen.answer(PROMPT_URL + '/environments/production/history', { items: HISTORY, next_cursor: null });
  return screen;
}

describe('PromptPage', () => {
  it('shows visual rollout lanes, versions, history, and switches environments', async () => {
    const screen = await open('tenant_admin');
    expect(screen.text).toContain('support-reply');
    expect(screen.text).toContain('80% of requests');
    expect(screen.text).toContain('20%');
    expect(screen.text).toContain('Ask for serial number first');
    expect(screen.text).toContain('Shorter answers');
    expect(screen.text).toContain('Rollout history (Production)');

    await screen.press('Staging');
    await screen.answer(PROMPT_URL + '/environments/staging/history', {
      items: [
        {
          sequence: 2,
          stable_version: 8,
          new_version: null,
          percent: null,
          author_issuer: 'https://idp.test',
          author_subject: 'lan',
          created_at: '2026-12-25T11:00:00Z',
        },
      ],
      next_cursor: null,
    });
    expect(screen.text).toContain('100% of requests');
    expect(screen.text).toContain('Rollout history (Staging)');

    await screen.press('Development');
    await screen.answer(PROMPT_URL + '/environments/development/history', { items: [], next_cursor: null });
    expect(screen.text).toContain('Development: Not in use');
    expect(screen.text).toContain('No rollout changes in this environment yet.');
  });

  it('hides all write actions from a viewer', async () => {
    const screen = await open('tenant_viewer');
    expect(screen.text).toContain('support-reply');
    for (const label of ['Edit details', 'Change share', 'Roll back to version 7', 'New version']) {
      expect(screen.button(label)).toBeUndefined();
    }
    expect(screen.button('Compare versions')).toBeDefined();
  });

  it('edits prompt details with If-Match and handles 412 without resending automatically', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Edit details');
    await screen.type('Owner', 'Platform team');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();

    const first = await screen.answer(PROMPT_URL, {}, 412);
    expect([first.method, first.headers.get('If-Match'), first.body]).toEqual([
      'PATCH',
      '"5"',
      { owner: 'Platform team' },
    ]);

    const updated = { ...PROMPT_VIEW, description: 'Updated elsewhere', owner: 'Billing', etag: '"6"' };
    await screen.answer(PROMPT_URL, updated, 200, { ETag: '"6"' });
    expect(screen.text).toContain('Somebody else changed this');
    expect(screen.text).toContain('Updated elsewhere');
    expect(screen.field('Owner').value).toBe('Platform team');
    screen.server.expectNone(() => true);

    await screen.press('Save mine anyway');
    const second = await screen.answer(PROMPT_URL, { ...updated, owner: 'Platform team', etag: '"7"' }, 200, {
      ETag: '"7"',
    });
    expect([second.headers.get('If-Match'), second.body]).toEqual(['"6"', { owner: 'Platform team' }]);
    await screen.answer(PROMPT_URL, { ...updated, owner: 'Platform team', etag: '"7"' }, 200, { ETag: '"7"' });
  });

  it('updates rollout with full state, handles 412 conflict, and shows 409 byte-cap numbers', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Change share');
    expect(screen.text).toContain('New state for Production: Version 7 (80% stable) and version 8 (20% new)');

    const pctInput = screen.field('Share of requests');
    pctInput.value = '50';
    pctInput.dispatchEvent(new Event('input'));
    await screen.settle();
    expect(screen.text).toContain('Version 7 (50% stable) and version 8 (50% new)');

    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    const first = await screen.answer(PROMPT_URL + '/environments/production', {}, 412);
    expect([first.method, first.headers.get('If-Match'), first.body]).toEqual([
      'PUT',
      '"4"',
      { stable_version: 7, new_version: 8, percent: 50 },
    ]);

    const conflictView = {
      ...PROMPT_VIEW,
      environments: [
        env('development', null, null, null, 0),
        env('staging', 8, null, null, 2),
        env('production', 7, 8, 30, 5),
      ],
    };
    await screen.answer(PROMPT_URL, conflictView, 200, { ETag: '"5"' });
    expect(screen.text).toContain('Somebody else changed this');
    expect(screen.text).toContain('Version 7 (70% stable) and version 8 (30% new)');
    screen.server.expectNone(() => true);

    await screen.press('Save mine anyway');
    const second = await screen.answer(
      PROMPT_URL + '/environments/production',
      {
        detail:
          'Active prompts for this tenant would use 1100000 bytes, above the limit of 1048576 bytes (currently 1000000 bytes, need 100000 more).',
      },
      409,
    );
    expect(second.headers.get('If-Match')).toBe('"5"');
    expect(screen.text).toContain('1100000 bytes');
    expect(screen.text).toContain('1048576 bytes');
  });

  it('rolls back to stable version with If-Match and uses Khôi phục in Vietnamese', async () => {
    const screen = await open('tenant_admin');
    TestBed.inject(Language).use('vi');
    await screen.settle();
    expect(screen.text).toContain('Khôi phục phiên bản 7');
    expect(screen.text).not.toContain('Quay lại phiên bản 7');

    await screen.press('Khôi phục phiên bản 7');
    expect(screen.text).toContain('Khôi phục phiên bản 7?');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    const req = await screen.answer(PROMPT_URL + '/environments/production', env('production', 7, null, null, 5), 200, {
      ETag: '"5"',
    });
    expect([req.method, req.headers.get('If-Match'), req.body]).toEqual([
      'PUT',
      '"4"',
      { stable_version: 7, new_version: null, percent: null },
    ]);
    await screen.answer(
      PROMPT_URL,
      {
        ...PROMPT_VIEW,
        environments: [env('development'), env('staging', 8, null, null, 2), env('production', 7, null, null, 5)],
      },
      200,
      { ETag: '"5"' },
    );
    await screen.answer(PROMPT_URL + '/environments/production/history', { items: HISTORY, next_cursor: null });
  });

  it('can take an environment out of use by sending all-null rollout state', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Change share');
    const stableSelect = screen.field('Stable version') as unknown as HTMLSelectElement;
    stableSelect.value = '';
    stableSelect.dispatchEvent(new Event('change'));
    await screen.settle();
    expect(screen.text).toContain('New state for Production: Not in use');

    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    const req = await screen.answer(
      PROMPT_URL + '/environments/production',
      env('production', null, null, null, 5),
      200,
      { ETag: '"5"' },
    );
    expect([req.method, req.headers.get('If-Match'), req.body]).toEqual([
      'PUT',
      '"4"',
      { stable_version: null, new_version: null, percent: null },
    ]);
    await screen.answer(
      PROMPT_URL,
      {
        ...PROMPT_VIEW,
        environments: [env('development'), env('staging', 8, null, null, 2), env('production', null, null, null, 5)],
      },
      200,
      { ETag: '"5"' },
    );
    await screen.answer(PROMPT_URL + '/environments/production/history', { items: HISTORY, next_cursor: null });
    expect(screen.text).toContain('Production: Not in use');
  });

  it('uses an accessible button group with aria-pressed for the environment switcher', async () => {
    const screen = await open('tenant_admin');
    expect(document.querySelector('[role="tablist"]')).toBeNull();
    expect(document.querySelector('[role="tab"]')).toBeNull();
    expect(document.querySelector('.env-tabs')?.getAttribute('role')).toBe('group');
    expect(document.querySelector('[data-testid="env-tab-production"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-testid="env-tab-staging"]')?.getAttribute('aria-pressed')).toBe('false');

    await screen.press('Staging');
    await screen.answer(PROMPT_URL + '/environments/staging/history', { items: [], next_cursor: null });
    expect(document.querySelector('[data-testid="env-tab-production"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(document.querySelector('[data-testid="env-tab-staging"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('shows server 400 ValidationProblem field error on rollout save', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Change share');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    await screen.answer(
      PROMPT_URL + '/environments/production',
      { errors: { percent: ['Percent must be between 0 and 99.'] } },
      400,
    );
    expect(screen.text).toContain('Percent must be between 0 and 99.');
  });

  it('ignores a stale 412 re-read when switching to another prompt', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Edit details');
    await screen.type('Owner', 'First change');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();

    await screen.answer(PROMPT_URL, {}, 412);
    // The 412 triggers a re-read GET for prm_1; hold it pending while switching to prm_2.
    const staleReread = screen.server.expectOne((r) => r.method === 'GET' && r.urlWithParams.endsWith(PROMPT_URL));

    const prompt2Url = '/tenants/ten_1/projects/prj_1/prompts/prm_2';
    const prompt2View = {
      ...PROMPT_VIEW,
      id: 'prm_2',
      name: 'billing-reply',
      description: 'Prompt 2 description',
      owner: 'Billing team',
      etag: '"10"',
    };
    screen.fixture.componentRef.setInput('prompt', 'prm_2');
    await screen.answer(prompt2Url, prompt2View, 200, { ETag: '"10"' });

    await screen.press('Edit details');

    // Now the stale prm_1 re-read arrives; it must NOT overwrite prm_2's ETag or base values.
    staleReread.flush(
      { ...PROMPT_VIEW, description: 'Stale description', owner: 'Stale owner', etag: '"6"' },
      { status: 200, statusText: '200', headers: { ETag: '"6"' } },
    );
    await screen.settle();

    expect(screen.field('Description').value).toBe('Prompt 2 description');
    expect(screen.field('Owner').value).toBe('Billing team');

    await screen.type('Owner', 'Updated Billing');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    const patch = await screen.answer(prompt2Url, { ...prompt2View, owner: 'Updated Billing', etag: '"11"' }, 200, {
      ETag: '"11"',
    });
    expect(patch.headers.get('If-Match')).toBe('"10"');
  });
});
