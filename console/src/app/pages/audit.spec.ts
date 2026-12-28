import { TestBed } from '@angular/core/testing';
import { Account } from '../core/account';
import { me, Screen, TENANT } from '../../testing';
import { AuditPage } from './audit';

const EVENT = {
  id: 'evt_1',
  actor_issuer: 'https://idp.test',
  actor_subject: 'lan',
  action: 'limits.updated',
  target: 'prj_1',
  changes: { monthly_budget_micro_usd: { from: null, to: 2_500_000_000 }, rpm: { from: 600, to: 700 } },
  trace_id: 'a'.repeat(32),
  occurred_at: '2026-12-24T14:06:00Z',
};

describe('AuditPage', () => {
  it('says who changed what, in words', async () => {
    const screen = await Screen.open(AuditPage, { tenant: 'ten_1' });
    void TestBed.inject(Account).load();
    await screen.answer('/me', me('tenant_admin'));
    await screen.answer('/tenants/ten_1', TENANT);
    const other = {
      ...EVENT,
      id: 'evt_0',
      actor_subject: 'huy',
      action: 'something.new',
      changes: {},
      occurred_at: '2026-12-23T08:00:00Z',
    };
    await screen.answer('/tenants/ten_1/audit-events', { items: [EVENT, other], next_cursor: null });
    expect(screen.text).toContain('24 December 2026');
    expect(screen.text).toContain('14:06');
    expect(screen.text).toContain('You changed limits');
    expect(screen.text).toContain('$2,500.00');
    expect(screen.text).toContain('700');
    expect(screen.text).toContain('something.new'); // a newer server may know more actions
    expect(document.querySelectorAll('h2')).toHaveLength(2);
  });

  it('has the events of the platform without a tenant', async () => {
    const screen = await Screen.open(AuditPage);
    void TestBed.inject(Account).load();
    await screen.answer('/me', me(null, true));
    await screen.answer('/v1/audit-events', { items: [], next_cursor: null });
    expect(screen.text).toContain('Nothing was changed yet');
  });
});
