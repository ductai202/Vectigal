import { TestBed } from '@angular/core/testing';
import { Account } from '../core/account';
import { me, Screen, TENANT } from '../../testing';
import { UsagePage } from './usage';

const sum = (cost: number, more = {}) => ({
  requests: 2,
  attempts: 3,
  input_tokens: 40,
  output_tokens: 500,
  cost_micro_usd: cost,
  estimated_cost_micro_usd: 0,
  uncertain_cost_micro_usd: 0,
  ...more,
});

describe('UsagePage', () => {
  it('shows the month by day and by project, and says how sure the figures are', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T10:00:00Z') });
    const screen = await Screen.open(UsagePage, { tenant: 'ten_1' });
    void TestBed.inject(Account).load();
    await screen.answer('/me', me('tenant_viewer'));
    await screen.answer('/tenants/ten_1', TENANT);
    const total = sum(1_500_000, { estimated_cost_micro_usd: 250_000, uncertain_cost_micro_usd: 50_000 });
    await screen.answer('/usage?month=202612&group_by=day', {
      month: '202612',
      monthly_budget_micro_usd: null,
      total,
      groups: [
        { key: '2026-12-05', ...sum(1_600_000) },
        { key: '2026-12-09', ...sum(-100_000) },
      ],
    });
    await screen.answer('/usage?month=202612&group_by=project', {
      month: '202612',
      monthly_budget_micro_usd: null,
      total,
      groups: [{ key: 'prj_1', ...total }],
    });
    await screen.answer('/tenants/ten_1/projects', {
      items: [{ id: 'prj_1', name: 'Support assistant' }],
      next_cursor: null,
    });

    expect(screen.text).toMatch(/\$1\.50 ?so far in December/);
    expect(screen.text).toContain('Support assistant');
    expect(screen.text).toContain('$0.25');
    expect(screen.text).toContain('$0.05');
    const bars = [...document.querySelectorAll<HTMLElement>('.bar')];
    expect(bars).toHaveLength(31);
    expect(bars[4].querySelector<HTMLElement>('.bar-fill')!.style.height).toBe('100%');
    expect(bars[8].querySelector<HTMLElement>('.bar-fill')!.style.height).toBe('0%'); // a correction is no bar, but it is in the table
    expect(bars[23].classList).toContain('today');
    expect(screen.text).toContain('-$0.10');

    const month = screen.field('Month') as unknown as HTMLSelectElement;
    month.value = '202611';
    month.dispatchEvent(new Event('change'));
    await screen.answer('/usage?month=202611&group_by=day', {
      month: '202611',
      monthly_budget_micro_usd: null,
      total: sum(0),
      groups: [],
    });
    expect(screen.text).toContain('in November');
  });

  it('labels estimated and uncertain columns and explains they are before corrections', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T10:00:00Z') });
    const screen = await Screen.open(UsagePage, { tenant: 'ten_1' });
    void TestBed.inject(Account).load();
    await screen.answer('/me', me('tenant_viewer'));
    await screen.answer('/tenants/ten_1', TENANT);
    const total = sum(1_500_000, { estimated_cost_micro_usd: 250_000, uncertain_cost_micro_usd: 50_000 });
    await screen.answer('/usage?month=202612&group_by=day', {
      month: '202612',
      monthly_budget_micro_usd: null,
      total,
      groups: [{ key: '2026-12-05', ...total }],
    });
    await screen.answer('/usage?month=202612&group_by=project', {
      month: '202612',
      monthly_budget_micro_usd: null,
      total,
      groups: [{ key: 'prj_1', ...total }],
    });
    await screen.answer('/tenants/ten_1/projects', {
      items: [{ id: 'prj_1', name: 'Support assistant' }],
      next_cursor: null,
    });

    const headers = [...document.querySelectorAll('thead th')].map((th) => th.textContent!.trim());
    expect(headers).toContain('Charged as an estimate');
    expect(headers).toContain('Charged as uncertain');
    expect(screen.text).toContain('before corrections');
  });

  it('omits the today note from the daily chart caption for past months', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T10:00:00Z') });
    const screen = await Screen.open(UsagePage, { tenant: 'ten_1' });
    void TestBed.inject(Account).load();
    await screen.answer('/me', me('tenant_viewer'));
    await screen.answer('/tenants/ten_1', TENANT);
    await screen.answer('/usage?month=202612&group_by=day', {
      month: '202612',
      monthly_budget_micro_usd: null,
      total: sum(0),
      groups: [],
    });
    await screen.answer('/usage?month=202612&group_by=project', {
      month: '202612',
      monthly_budget_micro_usd: null,
      total: sum(0),
      groups: [],
    });
    await screen.answer('/tenants/ten_1/projects', { items: [], next_cursor: null });

    const month = screen.field('Month') as unknown as HTMLSelectElement;
    month.value = '202611';
    month.dispatchEvent(new Event('change'));
    await screen.answer('/usage?month=202611&group_by=day', {
      month: '202611',
      monthly_budget_micro_usd: null,
      total: sum(0),
      groups: [],
    });
    await screen.answer('/usage?month=202611&group_by=project', {
      month: '202611',
      monthly_budget_micro_usd: null,
      total: sum(0),
      groups: [],
    });

    expect(screen.text).toContain('Cost per day, UTC.');
    expect(screen.text).not.toContain('The striped bar is today');
  });

  it('groups usage by prompt and prompt version', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T10:00:00Z') });
    const screen = await Screen.open(UsagePage, { tenant: 'ten_1' });
    void TestBed.inject(Account).load();
    await screen.answer('/me', me('tenant_viewer'));
    await screen.answer('/tenants/ten_1', TENANT);
    await screen.answer('/usage?month=202612&group_by=day', {
      month: '202612',
      monthly_budget_micro_usd: null,
      total: sum(2_000_000),
      groups: [],
    });
    await screen.answer('/usage?month=202612&group_by=project', {
      month: '202612',
      monthly_budget_micro_usd: null,
      total: sum(2_000_000),
      groups: [],
    });
    await screen.answer('/tenants/ten_1/projects', { items: [], next_cursor: null });

    const group = screen.field('Show by') as unknown as HTMLSelectElement;
    expect([...group.options].map((o) => o.value)).toContain('prompt');
    expect([...group.options].map((o) => o.value)).toContain('prompt_version');

    group.value = 'prompt';
    group.dispatchEvent(new Event('change'));
    await screen.answer('/usage?month=202612&group_by=prompt', {
      month: '202612',
      monthly_budget_micro_usd: null,
      total: sum(2_000_000),
      groups: [{ key: 'prm_1', ...sum(2_000_000) }],
    });
    expect(screen.text).toContain('prm_1');

    group.value = 'prompt_version';
    group.dispatchEvent(new Event('change'));
    await screen.answer('/usage?month=202612&group_by=prompt_version', {
      month: '202612',
      monthly_budget_micro_usd: null,
      total: sum(2_000_000),
      groups: [{ key: 'prm_1@v3', ...sum(2_000_000) }],
    });
    expect(screen.text).toContain('prm_1@v3');
  });

  afterEach(() => vi.useRealTimers());
});
