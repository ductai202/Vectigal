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

/** The allowed models can have changed since the page was opened, so the form asks again. */
async function startIssuing(screen: Awaited<ReturnType<typeof open>>, status = 200) {
  await screen.press('Issue key');
  await screen.answer('/tenants/ten_1', TENANT, status);
}

const submit = () => document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!;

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
    await startIssuing(screen);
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
    await startIssuing(screen);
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

  it('cannot be cancelled while a key is on its way', async () => {
    const screen = await open('tenant_admin');
    await startIssuing(screen);
    await screen.type('Name', 'Batch jobs');
    submit().click();
    await screen.settle();
    expect(screen.button('Cancel')!.disabled).toBe(true);
    document.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    await screen.answer(PROJECT + '/keys', ISSUED, 201);
    expect(screen.text).toContain(TOKEN);
  });

  it('cannot be cancelled while a key is being revoked', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Revoke');
    await screen.press('Revoke key');
    expect(screen.button('Cancel')!.disabled).toBe(true);
  });

  for (const [name, button, address] of [
    ['Replace', 'Issue the new key', '/keys/key_1/rotate'],
    ['Revoke', 'Revoke key', '/keys/key_1/revoke'],
  ]) {
    it(`shows the list again after a lost answer to "${name}"`, async () => {
      const screen = await open('tenant_admin');
      await screen.press(name);
      await screen.press(button);
      await screen.lose(PROJECT + address);
      await screen.press('Cancel');
      await screen.answer(PROJECT + '/keys', {
        items: [KEY, { ...KEY, id: 'key_2', name: 'New one' }],
        next_cursor: null,
      });
      expect(screen.text).toContain('New one');
    });
  }

  it('does not say that no model is allowed when it does not know', async () => {
    const screen = await open('tenant_admin');
    await startIssuing(screen, 503);
    expect(screen.text).not.toContain('may not use any model');
    expect(submit().disabled).toBe(true);
    await screen.press('Try again');
    await screen.answer('/tenants/ten_1', TENANT);
    expect(screen.field('chat-fast')).toBeDefined();
    expect(submit().disabled).toBe(false);
  });

  it('asks before leaving with a key that nobody has saved', async () => {
    const screen = await open('tenant_admin');
    const page = screen.fixture.componentInstance;
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    expect(page.mayLeave()).toBe(true);
    expect(ask).not.toHaveBeenCalled();

    await startIssuing(screen);
    await screen.type('Name', 'Batch jobs');
    submit().click();
    await screen.settle();
    expect(page.mayLeave()).toBe(false);
    await screen.answer(PROJECT + '/keys', ISSUED, 201);
    expect(page.mayLeave()).toBe(false);
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    ask.mockRestore();
  });

  it('pauses a project with the version that was read', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Edit project');
    const now = { id: 'prj_1', name: 'Support assistant', status: 'active', created_at: '2026-12-01T00:00:00Z' };
    await screen.answer(PROJECT, now, 200, { ETag: '"4"' });
    screen.field('Paused').click();
    submit().click();
    const request = await screen.answer(PROJECT, {}, 412);
    expect([request.method, request.headers.get('If-Match'), request.body]).toEqual([
      'PATCH',
      '"4"',
      { status: 'disabled' },
    ]);
    await screen.answer(PROJECT, { ...now, name: 'Help desk' }, 200, { ETag: '"5"' });
    expect(screen.text).toContain('It is now: Help desk, Active');
    expect(screen.field('Paused').checked).toBe(true);
    screen.server.expectNone(() => true);
    await screen.press('Save mine anyway');
    const second = await screen.answer(PROJECT, { ...now, name: 'Help desk', status: 'disabled' }, 200);
    // The name was not touched here, so the new one stays.
    expect([second.headers.get('If-Match'), second.body]).toEqual(['"5"', { status: 'disabled' }]);
  });

  it('updates the base on 412 so reverting a touched field still sends it while untouched fields stay untouched', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Edit project');
    const now = { id: 'prj_1', name: 'Support assistant', status: 'active', created_at: '2026-12-01T00:00:00Z' };
    await screen.answer(PROJECT, now, 200, { ETag: '"4"' });
    await screen.type('Name', 'Help desk');
    submit().click();
    await screen.answer(PROJECT, {}, 412);
    await screen.answer(PROJECT, { ...now, name: 'Renamed elsewhere', status: 'disabled' }, 200, { ETag: '"5"' });
    // User reverts Name back to the original value; it differs from the new server value, so it must still be sent.
    await screen.type('Name', 'Support assistant');
    await screen.press('Save mine anyway');
    const second = await screen.answer(PROJECT, { ...now, name: 'Support assistant', status: 'disabled' }, 200);
    expect([second.headers.get('If-Match'), second.body]).toEqual(['"5"', { name: 'Support assistant' }]);
  });

  it('changes the models of a key', async () => {
    const screen = await open('tenant_admin');
    document.querySelector<HTMLButtonElement>('[aria-label="Change the models of Production"]')!.click();
    await screen.answer('/tenants/ten_1', TENANT);
    screen.field('chat-fast').click();
    await screen.press('Save models');
    const request = await screen.answer(PROJECT + '/keys/key_1', { ...KEY, aliases: ['chat-default', 'chat-fast'] });
    expect([request.method, request.headers.get('If-Match'), request.body]).toEqual([
      'PATCH',
      '"1"',
      { aliases: ['chat-default', 'chat-fast'] },
    ]);
  });

  it('reloads allowed models and waits before claiming none exist when changing key models', async () => {
    const screen = await open('tenant_admin');
    document.querySelector<HTMLButtonElement>('[aria-label="Change the models of Production"]')!.click();
    await screen.answer('/tenants/ten_1', {}, 503);
    expect(screen.text).not.toContain('may not use any model');
    expect(submit().disabled).toBe(true);
    await screen.press('Try again');
    await screen.answer('/tenants/ten_1', TENANT);
    expect(screen.field('chat-fast')).toBeDefined();
    expect(submit().disabled).toBe(false);
  });

  it('shows models added by another administrator after a 412 on key models', async () => {
    const screen = await open('tenant_admin');
    document.querySelector<HTMLButtonElement>('[aria-label="Change the models of Production"]')!.click();
    await screen.answer('/tenants/ten_1', TENANT);
    screen.field('chat-fast').click();
    await screen.press('Save models');
    await screen.answer(PROJECT + '/keys/key_1', {}, 412);
    await screen.answer(PROJECT + '/keys', {
      items: [{ ...KEY, aliases: ['chat-default', 'chat-new'], etag: '"2"' }],
      next_cursor: null,
    });
    expect(screen.field('chat-new')).toBeDefined();
    await screen.press('Save mine anyway');
    const second = await screen.answer(PROJECT + '/keys/key_1', { ...KEY, aliases: ['chat-default', 'chat-fast'] });
    expect(second.headers.get('If-Match')).toBe('"2"');
  });

  it('resets working and ignores a stale revoke reply when switching projects', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Revoke');
    await screen.press('Revoke key');
    const staleRevoke = screen.server.expectOne(
      (r) => r.method === 'POST' && r.urlWithParams.endsWith(PROJECT + '/keys/key_1/revoke'),
    );

    const project2 = '/tenants/ten_1/projects/prj_2';
    screen.fixture.componentRef.setInput('project', 'prj_2');
    await screen.answer(project2, {
      id: 'prj_2',
      name: 'Billing',
      status: 'active',
      created_at: '2026-12-01T00:00:00Z',
    });
    await screen.answer(project2 + '/limits', { rpm: 600, monthly_budget_micro_usd: 2_000_000_000 });
    await screen.answer('/usage?group_by=project', {
      month: '202612',
      monthly_budget_micro_usd: 4_000_000_000,
      total: { cost_micro_usd: 1 },
      groups: [{ key: 'prj_2', cost_micro_usd: 0 }],
    });
    await screen.answer(project2 + '/keys', {
      items: [{ ...KEY, id: 'key_2', project_id: 'prj_2', name: 'Staging' }],
      next_cursor: null,
    });

    await screen.press('Revoke');
    expect(screen.button('Cancel')!.disabled).toBe(false);

    staleRevoke.flush({ ...KEY, revoked_at: '2026-12-27T00:00:00Z' }, { status: 200, statusText: '200' });
    await screen.settle();

    expect(document.querySelector('dialog')).not.toBeNull();
    screen.server.expectNone(() => true);
  });

  it('does not set an error on the new project dialog when a stale revoke fails', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Revoke');
    await screen.press('Revoke key');
    const staleRevoke = screen.server.expectOne(
      (r) => r.method === 'POST' && r.urlWithParams.endsWith(PROJECT + '/keys/key_1/revoke'),
    );

    const project2 = '/tenants/ten_1/projects/prj_2';
    screen.fixture.componentRef.setInput('project', 'prj_2');
    await screen.answer(project2, {
      id: 'prj_2',
      name: 'Billing',
      status: 'active',
      created_at: '2026-12-01T00:00:00Z',
    });
    await screen.answer(project2 + '/limits', { rpm: 600, monthly_budget_micro_usd: 2_000_000_000 });
    await screen.answer('/usage?group_by=project', {
      month: '202612',
      monthly_budget_micro_usd: 4_000_000_000,
      total: { cost_micro_usd: 1 },
      groups: [{ key: 'prj_2', cost_micro_usd: 0 }],
    });
    await screen.answer(project2 + '/keys', {
      items: [{ ...KEY, id: 'key_2', project_id: 'prj_2', name: 'Staging' }],
      next_cursor: null,
    });

    await screen.press('Revoke');
    expect(screen.button('Cancel')!.disabled).toBe(false);

    staleRevoke.flush({}, { status: 500, statusText: '500' });
    await screen.settle();

    expect(document.querySelector('dialog')).not.toBeNull();
    expect(document.querySelector('dialog [role="alert"]')!.textContent!.trim()).toBe('');
  });
});
