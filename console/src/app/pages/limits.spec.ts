import { TestBed } from '@angular/core/testing';
import { Account } from '../core/account';
import { me, Screen, TENANT } from '../../testing';
import { LimitsPage } from './limits';

const PROJECT = '/tenants/ten_1/projects/prj_1';
const LIMITS = { rpm: 600, burst: 100, tpm: null, concurrency: null, monthly_budget_micro_usd: 2_000_000_000 };
const USAGE = {
  month: '202612',
  groups: [{ key: 'prj_1', cost_micro_usd: 1_240_180_000 }],
  total: { cost_micro_usd: 1 },
};

async function open(role: 'tenant_viewer' | 'tenant_admin') {
  const screen = await Screen.open(LimitsPage, { tenant: 'ten_1', project: 'prj_1' });
  void TestBed.inject(Account).load();
  await screen.answer('/me', me(role));
  await screen.answer('/tenants/ten_1', TENANT);
  await screen.answer(PROJECT + '/limits', LIMITS, 200, { ETag: '"3"' });
  await screen.answer(PROJECT, { id: 'prj_1', name: 'Support assistant', status: 'active' });
  await screen.answer('/usage?group_by=project', USAGE);
  return screen;
}

describe('LimitsPage', () => {
  it('says what a new budget would do before it is saved', async () => {
    const screen = await open('tenant_admin');
    expect(screen.field('Monthly budget').value).toBe('2000');
    expect(screen.text).toContain('Open. $759.82 is left until 1 January.');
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
});
