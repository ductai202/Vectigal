import { TestBed } from '@angular/core/testing';
import { Account } from '../core/account';
import { me, Screen, TENANT } from '../../testing';
import { LimitsPage } from './limits';

const PROJECT = '/tenants/ten_1/projects/prj_1';
const KEY_PATH = PROJECT + '/keys/key_1';
const LIMITS = { rpm: 600, burst: 100, tpm: null, concurrency: null, monthly_budget_micro_usd: 2_000_000_000 };
const USAGE = {
  month: '202612',
  monthly_budget_micro_usd: 10_000_000_000,
  groups: [{ key: 'prj_1', cost_micro_usd: 1_240_180_000 }],
  total: { cost_micro_usd: 1 },
};
const KEY = {
  id: 'key_1',
  project_id: 'prj_1',
  name: 'Production',
  aliases: ['chat-default'],
  created_at: '2026-12-01T00:00:00Z',
  expires_at: '2099-03-01T00:00:00Z',
  revoked_at: null,
  rotated_at: null,
  rotated_from: null,
  etag: '"1"',
};

async function open(
  role: 'tenant_viewer' | 'tenant_admin' | 'platform',
  { limits = LIMITS, usage = USAGE }: { limits?: object; usage?: object } = {},
) {
  const screen = await Screen.open(LimitsPage, { tenant: 'ten_1', project: 'prj_1' });
  void TestBed.inject(Account).load();
  await screen.answer('/me', role === 'platform' ? me(null, true) : me(role));
  await screen.answer('/tenants/ten_1', TENANT);
  await screen.answer(PROJECT + '/limits', limits, 200, { ETag: '"3"' });
  await screen.answer(PROJECT, { id: 'prj_1', name: 'Support assistant', status: 'active' });
  await screen.answer('/usage?group_by=project', usage);
  return screen;
}

async function openTenant({
  limits = LIMITS,
  usage = { month: '202612', monthly_budget_micro_usd: null, groups: [], total: { cost_micro_usd: 0 } },
}: { limits?: object; usage?: object } = {}) {
  const screen = await Screen.open(LimitsPage, { tenant: 'ten_1' });
  void TestBed.inject(Account).load();
  await screen.answer('/me', me(null, true));
  await screen.answer('/tenants/ten_1', TENANT);
  await screen.answer('/tenants/ten_1/limits', limits, 200, { ETag: '"3"' });
  await screen.answer('/tenants/ten_1/usage', usage);
  await screen.answer('/tenants/ten_1', TENANT);
  return screen;
}

async function openKey(
  key: Omit<typeof KEY, 'revoked_at'> & { revoked_at: string | null } = KEY,
  usage: object = { ...USAGE, groups: [{ key: 'key_1', cost_micro_usd: 1_240_180_000 }] },
  limits: object = LIMITS,
  projectLimits: object = LIMITS,
  projectUsage: object = USAGE,
) {
  const screen = await Screen.open(LimitsPage, { tenant: 'ten_1', project: 'prj_1', key: key.id });
  void TestBed.inject(Account).load();
  await screen.answer('/me', me('tenant_admin'));
  await screen.answer('/tenants/ten_1', TENANT);
  await screen.answer(KEY_PATH + '/limits', limits, 200, { ETag: '"3"' });
  await screen.answer(PROJECT, { id: 'prj_1', name: 'Support assistant', status: 'active' });
  await screen.answer(PROJECT + '/keys', { items: [key], next_cursor: null });
  await screen.answer('/usage?group_by=api_key', usage);
  await screen.answer(PROJECT + '/limits', projectLimits, 200, { ETag: '"2"' });
  await screen.answer('/usage?group_by=project', projectUsage);
  return screen;
}

describe('LimitsPage', () => {
  it('says what a new budget would do before it is saved', async () => {
    const screen = await open('tenant_admin');
    expect(screen.field('Monthly budget').value).toBe('2000');
    expect(screen.text).toContain('Open. $759.82 is left of this budget until 1 January.');
    await screen.type('Monthly budget', '1200');
    expect(screen.text).toContain(
      'Closed. $1,240.18 is already spent, so saving this stops new requests until 1 January.',
    );
    await screen.type('Monthly budget', '');
    expect(screen.text).toContain('No budget of its own');
  });

  it('sends every limit with the version it was read from', async () => {
    const screen = await open('tenant_admin');
    await screen.type('Monthly budget', '1500.5');
    await screen.type('Tokens', '400000');
    await screen.press('Save limits');
    const request = await screen.answer(PROJECT + '/limits', { ...LIMITS, tpm: 400_000 }, 200, { ETag: '"4"' });
    expect(request.method).toBe('PUT');
    expect(request.headers.get('If-Match')).toBe('"3"');
    expect(request.body).toEqual({ ...LIMITS, tpm: 400_000, monthly_budget_micro_usd: 1_500_500_000 });
    expect(screen.text).toContain('Saved.');
  });

  it('sends nothing that it does not understand', async () => {
    const screen = await open('tenant_admin');
    await screen.type('Monthly budget', '1,200');
    await screen.press('Save limits');
    screen.server.expectNone(() => true);
    expect(screen.field('Monthly budget').getAttribute('aria-invalid')).toBe('true');
    expect(screen.field('Monthly budget').value).toBe('1,200');
  });

  it('shows both versions when somebody else was faster, and overwrites nothing by itself', async () => {
    const screen = await open('tenant_admin');
    await screen.type('Monthly budget', '1200');
    await screen.press('Save limits');
    await screen.answer(PROJECT + '/limits', { title: 'x' }, 412);
    const theirs = { ...LIMITS, rpm: 700, monthly_budget_micro_usd: 2_500_000_000 };
    await screen.answer(PROJECT + '/limits', theirs, 200, { ETag: '"9"' });

    expect(screen.text).toContain('These limits just changed');
    for (const value of ['$1,200.00', '$2,500.00', '600', '700']) {
      expect(screen.text).toContain(value);
    }
    screen.server.expectNone(() => true);

    screen.field('Yours').click();
    await screen.press('Save my choice');
    const request = await screen.answer(
      PROJECT + '/limits',
      { ...LIMITS, monthly_budget_micro_usd: 1_200_000_000 },
      200,
      { ETag: '"10"' },
    );
    expect(request.headers.get('If-Match')).toBe('"9"');
    expect(request.body).toEqual({ ...LIMITS, monthly_budget_micro_usd: 1_200_000_000 });
    expect(screen.text).toContain('Saved.');
  });

  it('takes the other version without a request', async () => {
    const screen = await open('tenant_admin');
    await screen.type('Monthly budget', '1200');
    await screen.press('Save limits');
    await screen.answer(PROJECT + '/limits', {}, 412);
    await screen.answer(PROJECT + '/limits', { ...LIMITS, monthly_budget_micro_usd: 2_500_000_000 }, 200, {
      ETag: '"9"',
    });
    await screen.press('Save my choice');
    screen.server.expectNone(() => true);
    expect(screen.field('Monthly budget').value).toBe('2500');
  });

  it('puts the answer of the server next to the field', async () => {
    const screen = await open('tenant_admin');
    await screen.type('Requests', '90000');
    await screen.press('Save limits');
    await screen.answer(PROJECT + '/limits', { errors: { rpm: ['Use 1000 or less, the limit of the tenant.'] } }, 400);
    expect(screen.field('Requests').getAttribute('aria-invalid')).toBe('true');
    expect(screen.field('Requests').value).toBe('90000');
  });

  it('lets a viewer only read', async () => {
    const screen = await open('tenant_viewer');
    expect(screen.button('Save limits')).toBeUndefined();
    expect(screen.field('Monthly budget').readOnly).toBe(true);
  });

  it('starts the slider scale at a usable floor, grows when typing, and stays fixed while dragging', async () => {
    const screen = await open('tenant_admin', {
      limits: { ...LIMITS, monthly_budget_micro_usd: null },
      usage: { ...USAGE, groups: [], total: { cost_micro_usd: 0 } },
    });
    const slider = (screen.fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[type=range]')!;
    expect(Number(slider.max)).toBeGreaterThanOrEqual(100_000_000);

    await screen.type('Monthly budget', '500');
    const grown = Number(slider.max);
    expect(grown).toBeGreaterThanOrEqual(500_000_000);

    slider.value = String(grown);
    slider.dispatchEvent(new Event('input'));
    await screen.settle();
    expect(Number(slider.max)).toBe(grown);
  });

  it('explains that an empty tenant budget refuses all and labels null budget and burst accurately in a 412 conflict', async () => {
    const screen = await openTenant({
      limits: { rpm: 600, burst: null, tpm: null, concurrency: null, monthly_budget_micro_usd: null },
    });
    expect(screen.field('Monthly budget').placeholder).toBe('Refuses all');
    expect(screen.text).toContain('An empty monthly budget refuses all requests');

    await screen.type('Monthly budget', '1000');
    await screen.press('Save limits');
    await screen.answer('/tenants/ten_1/limits', {}, 412);
    await screen.answer(
      '/tenants/ten_1/limits',
      { rpm: 700, burst: null, tpm: null, concurrency: null, monthly_budget_micro_usd: null },
      200,
      { ETag: '"9"' },
    );

    expect(screen.text).toContain('No budget (refuses all)');
    expect(screen.text).toContain('Same as requests');
  });

  it.each([
    ['has no budget', null],
    ['has used up its budget', 1],
  ])('warns on a project when the tenant %s', async (_, tenantBudget) => {
    const screen = await open('tenant_admin', {
      usage: { ...USAGE, monthly_budget_micro_usd: tenantBudget, total: { cost_micro_usd: 1 } },
    });
    expect(screen.text).toContain('The tenant has no budget left, so requests are still refused.');
  });

  it('locks the inputs and slider while a save is in flight and ignores mid-save input events', async () => {
    const screen = await open('tenant_admin');
    await screen.type('Monthly budget', '1500');
    await screen.press('Save limits');

    const budget = screen.field('Monthly budget');
    const requests = screen.field('Requests');
    const slider = (screen.fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[type=range]')!;
    expect(budget.readOnly || budget.disabled).toBe(true);
    expect(requests.readOnly || requests.disabled).toBe(true);
    expect(slider.disabled).toBe(true);

    await screen.type('Monthly budget', '1200');
    expect(screen.text).not.toContain('Closed.');

    await screen.answer(PROJECT + '/limits', { ...LIMITS, monthly_budget_micro_usd: 1_500_000_000 }, 200, {
      ETag: '"4"',
    });
    expect(screen.field('Monthly budget').value).toBe('1500');
    expect(screen.field('Monthly budget').readOnly).toBe(false);
    expect(slider.disabled).toBe(false);
  });

  it('ignores a late save reply from the previous tenant after switching tenants', async () => {
    const screen = await open('platform');
    await screen.type('Monthly budget', '1500');
    await screen.press('Save limits');
    const stalePut = screen.server.expectOne(
      (r) => r.method === 'PUT' && r.urlWithParams.endsWith(PROJECT + '/limits'),
    );

    screen.fixture.componentRef.setInput('tenant', 'ten_2');
    await screen.settle();
    await screen.answer('/tenants/ten_2', { ...TENANT, id: 'ten_2', name: 'Beta Corp' });
    const ten2Limits = { ...LIMITS, rpm: 900, monthly_budget_micro_usd: 5_000_000_000 };
    await screen.answer('/tenants/ten_2/projects/prj_1/limits', ten2Limits, 200, { ETag: '"20"' });
    await screen.answer('/tenants/ten_2/projects/prj_1', { id: 'prj_1', name: 'Other project', status: 'active' });
    await screen.answer('/tenants/ten_2/usage?group_by=project', USAGE);
    expect(screen.field('Monthly budget').value).toBe('5000');

    stalePut.flush(
      { ...LIMITS, monthly_budget_micro_usd: 1_500_000_000 },
      { status: 200, statusText: '200', headers: { ETag: '"4"' } },
    );
    await screen.settle();

    expect(screen.field('Monthly budget').value).toBe('5000');
    expect(screen.field('Requests').value).toBe('900');
    expect(screen.text).not.toContain('Saved.');

    await screen.press('Save limits');
    const nextPut = await screen.answer('/tenants/ten_2/projects/prj_1/limits', ten2Limits, 200, { ETag: '"21"' });
    expect(nextPut.headers.get('If-Match')).toBe('"20"');
  });

  it('ignores a late 412 from the previous tenant after switching tenants', async () => {
    const screen = await open('platform');
    await screen.type('Monthly budget', '1500');
    await screen.press('Save limits');
    const stalePut = screen.server.expectOne(
      (r) => r.method === 'PUT' && r.urlWithParams.endsWith(PROJECT + '/limits'),
    );

    screen.fixture.componentRef.setInput('tenant', 'ten_2');
    await screen.settle();
    await screen.answer('/tenants/ten_2', { ...TENANT, id: 'ten_2', name: 'Beta Corp' });
    const ten2Limits = { ...LIMITS, rpm: 900, monthly_budget_micro_usd: 5_000_000_000 };
    await screen.answer('/tenants/ten_2/projects/prj_1/limits', ten2Limits, 200, { ETag: '"20"' });
    await screen.answer('/tenants/ten_2/projects/prj_1', { id: 'prj_1', name: 'Other project', status: 'active' });
    await screen.answer('/tenants/ten_2/usage?group_by=project', USAGE);

    stalePut.flush({}, { status: 412, statusText: '412' });
    await screen.settle();

    screen.server.expectNone(() => true);
    expect(screen.text).not.toContain('These limits just changed');
    expect(screen.field('Monthly budget').value).toBe('5000');
  });

  it('inserts a fresh conflict alert and focuses the heading after its title updates on 412', async () => {
    const screen = await open('tenant_admin');
    const root = screen.fixture.nativeElement as HTMLElement;
    const beforeParagraph = root.querySelector('.road p');
    const heading = root.querySelector('h1')!;
    let titleWhenFocused = '';
    heading.addEventListener('focus', () => {
      titleWhenFocused = heading.textContent?.trim() ?? '';
    });

    await screen.type('Monthly budget', '1200');
    await screen.press('Save limits');
    await screen.answer(PROJECT + '/limits', {}, 412);
    await screen.answer(PROJECT + '/limits', { ...LIMITS, monthly_budget_micro_usd: 2_500_000_000 }, 200, {
      ETag: '"9"',
    });

    const alert = root.querySelector('.road p[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert).not.toBe(beforeParagraph);
    expect(alert!.textContent).toContain('Somebody else saved new limits');
    expect(document.activeElement).toBe(heading);
    expect(document.activeElement?.textContent).toContain('These limits just changed');
    expect(titleWhenFocused).toContain('These limits just changed');
  });

  it('keeps the newer ETag after choosing Yours results in a 400 validation error', async () => {
    const screen = await open('tenant_admin');
    await screen.type('Requests', '90000');
    await screen.press('Save limits');
    await screen.answer(PROJECT + '/limits', {}, 412);
    await screen.answer(PROJECT + '/limits', { ...LIMITS, rpm: 700 }, 200, { ETag: '"9"' });

    screen.field('Yours').click();
    await screen.press('Save my choice');
    const retry = await screen.answer(PROJECT + '/limits', { errors: { rpm: ['Too high'] } }, 400);
    expect(retry.headers.get('If-Match')).toBe('"9"');
    expect(screen.field('Requests').getAttribute('aria-invalid')).toBe('true');

    await screen.type('Requests', '500');
    await screen.press('Save limits');
    const next = await screen.answer(PROJECT + '/limits', { ...LIMITS, rpm: 500 }, 200, { ETag: '"10"' });
    expect(next.headers.get('If-Match')).toBe('"9"');
    expect(screen.text).toContain('Saved.');
  });

  it('shows the conflict again with the newest values if a second 412 happens after choosing Yours', async () => {
    const screen = await open('tenant_admin');
    await screen.type('Monthly budget', '1200');
    await screen.press('Save limits');
    await screen.answer(PROJECT + '/limits', {}, 412);
    await screen.answer(PROJECT + '/limits', { ...LIMITS, rpm: 700, monthly_budget_micro_usd: 2_500_000_000 }, 200, {
      ETag: '"9"',
    });

    screen.field('Yours').click();
    await screen.press('Save my choice');
    const secondAttempt = await screen.answer(PROJECT + '/limits', {}, 412);
    expect(secondAttempt.headers.get('If-Match')).toBe('"9"');
    await screen.answer(PROJECT + '/limits', { ...LIMITS, rpm: 800, monthly_budget_micro_usd: 3_000_000_000 }, 200, {
      ETag: '"12"',
    });

    expect(screen.text).toContain('These limits just changed');
    expect(screen.text).toContain('$3,000.00');
    expect(screen.text).toContain('800');
    expect(screen.text).toContain('$1,200.00');

    screen.field('Yours').click();
    await screen.press('Save my choice');
    const thirdAttempt = await screen.answer(
      PROJECT + '/limits',
      { ...LIMITS, monthly_budget_micro_usd: 1_200_000_000 },
      200,
      { ETag: '"13"' },
    );
    expect(thirdAttempt.headers.get('If-Match')).toBe('"12"');
    expect(screen.text).toContain('Saved.');
  });

  it('still reports the conflict if re-reading limits after a 412 fails', async () => {
    const screen = await open('tenant_admin');
    await screen.type('Monthly budget', '1200');
    await screen.press('Save limits');
    await screen.answer(PROJECT + '/limits', {}, 412);
    await screen.answer(PROJECT + '/limits', {}, 503);

    expect(screen.text).toContain('Somebody changed it after you opened it');
    expect(screen.text).toContain('The server is not available for a moment');
  });

  it('does not show $0.00 spent when a key is missing from a truncated 1000-item usage list', async () => {
    const groups = Array.from({ length: 1000 }, (_, i) => ({ key: `other_${i}`, cost_micro_usd: 1000 }));
    const screen = await openKey(KEY, { ...USAGE, groups });

    expect(screen.text).toContain('Spent amount is not shown');
    expect(screen.text).not.toContain('$0.00 spent');
  });

  it.each([
    ['revoked', { ...KEY, revoked_at: '2026-12-20T00:00:00Z' }],
    ['expired', { ...KEY, expires_at: '2020-01-01T00:00:00Z' }],
  ])('does not let a %s key be edited', async (_, key) => {
    const screen = await openKey(key);
    expect(screen.button('Save limits')).toBeUndefined();
    expect(screen.field('Monthly budget').readOnly).toBe(true);
    expect(screen.text).toContain('The key is revoked or expired, so its limits cannot be changed.');
  });

  it('explains a 409 when saving limits of a key that ended', async () => {
    const screen = await openKey();
    await screen.type('Monthly budget', '1500');
    await screen.press('Save limits');
    await screen.answer(KEY_PATH + '/limits', { detail: 'Key is revoked.' }, 409);
    expect(screen.text).toContain('The key is revoked or expired, so its limits cannot be changed.');
  });

  it('warns on a key when the parent project has no budget left while the tenant still has budget', async () => {
    const screen = await openKey(
      KEY,
      { ...USAGE, groups: [{ key: 'key_1', cost_micro_usd: 500_000_000 }] },
      { ...LIMITS, monthly_budget_micro_usd: 1_000_000_000 },
      { ...LIMITS, monthly_budget_micro_usd: 1_240_180_000 },
      USAGE,
    );
    expect(screen.text).toContain('The project has no budget left, so requests are still refused.');
    expect(screen.text).not.toContain('The tenant has no budget left');
  });
});
