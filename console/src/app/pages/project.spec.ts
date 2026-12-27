import { TestBed } from '@angular/core/testing';
import { Account } from '../core/account';
import { me, Screen, TENANT } from '../../testing';
import { ProjectPage } from './project';

const PROJECT = '/tenants/ten_1/projects/prj_1';
const TOKEN = 'tgw_key_9_canarycanarycanary';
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
const ISSUED = { ...KEY, id: 'key_9', name: 'Batch jobs', token: TOKEN };

async function open(role: 'tenant_viewer' | 'tenant_admin') {
  const screen = await Screen.open(ProjectPage, { tenant: 'ten_1', project: 'prj_1' });
  void TestBed.inject(Account).load();
  await screen.answer('/me', me(role));
  await screen.answer('/tenants/ten_1', TENANT);
  await screen.answer(PROJECT, {
    id: 'prj_1',
    name: 'Support assistant',
    status: 'active',
    created_at: '2026-12-01T00:00:00Z',
  });
  await screen.answer(PROJECT + '/limits', { rpm: 600, monthly_budget_micro_usd: 2_000_000_000 });
  await screen.answer('/usage?group_by=project', {
    month: '202612',
    monthly_budget_micro_usd: 4_000_000_000,
    total: { cost_micro_usd: 1 },
    groups: [{ key: 'prj_1', cost_micro_usd: 1_240_180_000 }],
  });
  await screen.answer(PROJECT + '/keys', { items: [KEY], next_cursor: null });
  return screen;
}

describe('ProjectPage', () => {
  it('shows the budget and the keys', async () => {
    const screen = await open('tenant_admin');
    expect(screen.text).toContain('$1,240.18');
    expect(screen.text).toContain('$2,000.00');
    expect(screen.text).toContain('Production');
  });

  it('shows a viewer nothing that would be refused', async () => {
    const screen = await open('tenant_viewer');
    expect(screen.text).toContain('Production');
    for (const name of ['Issue key', 'Revoke', 'Replace']) {
      expect(screen.button(name)).toBeUndefined();
    }
  });

  it('shows a new key once, and forgets it', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Issue key');
    await screen.type('Name', 'Batch jobs');
    screen.field('chat-fast').click();
    await screen.type('Expires on', '2027-03-01');
    const button = [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find((b) => b.type === 'submit')!;
    button.click();
    const request = await screen.answer(PROJECT + '/keys', ISSUED, 201);
    expect(request.body).toEqual({ name: 'Batch jobs', aliases: ['chat-fast'], expires_at: '2027-03-01T00:00:00Z' });
    await screen.answer(PROJECT + '/keys', { items: [KEY], next_cursor: null });

    expect(screen.text).toContain(TOKEN);
    await screen.press('I have saved the key');
    expect(document.documentElement.outerHTML).not.toContain('canary');
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('canary');
    expect(location.href).not.toContain('canary');
  });

  it('says what to do when the answer with the key is lost', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Issue key');
    await screen.type('Name', 'Batch jobs');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    await screen.lose(PROJECT + '/keys');
    expect(screen.text).toContain('Nobody knows whether the key was issued');
    expect(screen.field('Name').value).toBe('Batch jobs');
    screen.server.expectNone(PROJECT + '/keys'); // it never tries again by itself
  });

  it('asks before it revokes', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Revoke');
    screen.server.verify();
    await screen.press('Revoke key');
    await screen.answer(PROJECT + '/keys/key_1/revoke', { ...KEY, revoked_at: '2026-12-27T00:00:00Z' });
    await screen.answer(PROJECT + '/keys', {
      items: [{ ...KEY, revoked_at: '2026-12-27T00:00:00Z' }],
      next_cursor: null,
    });
    expect(screen.text).toContain('Revoked');
    expect(screen.button('Revoke')).toBeUndefined();
  });
});
