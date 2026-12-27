import { TestBed } from '@angular/core/testing';
import { Account } from '../core/account';
import { me, Screen, TENANT } from '../../testing';
import { MembersPage } from './members';

const LIST = '/tenants/ten_1/members';
const LAN = {
  id: 'mem_1',
  issuer: 'https://idp.test',
  subject: 'lan',
  role: 'tenant_admin',
  created_at: '2026-12-01T00:00:00Z',
  etag: '"1"',
};
const MINH = { ...LAN, id: 'mem_2', subject: 'minh', role: 'tenant_viewer', etag: '"5"' };
const page = (...items: object[]) => ({ items, next_cursor: null });

async function open() {
  const screen = await Screen.open(MembersPage, { tenant: 'ten_1' });
  void TestBed.inject(Account).load();
  await screen.answer('/me', me('tenant_admin'));
  await screen.answer('/tenants/ten_1', TENANT);
  await screen.answer(LIST, page(LAN, MINH));
  return screen;
}

describe('MembersPage', () => {
  it('adds a person with the sign-in service of whoever adds them', async () => {
    const screen = await open();
    expect(screen.text).toContain('lan (you)');
    await screen.press('Add member');
    expect(screen.field('Sign-in service').value).toBe('https://idp.test');
    await screen.type('ID', 'huy');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    const request = await screen.answer(LIST, { ...MINH, id: 'mem_3', subject: 'huy' }, 201);
    expect(request.body).toEqual({ issuer: 'https://idp.test', subject: 'huy', role: 'tenant_viewer' });
    await screen.answer(LIST, page(LAN, MINH));
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('shows the new role when somebody else changed it first', async () => {
    const screen = await open();
    document.querySelector<HTMLButtonElement>('[aria-label="Change the role of minh"]')!.click();
    await screen.settle();
    screen.field('Tenant administrator').click();
    await screen.press('Save role');
    const first = await screen.answer(LIST + '/mem_2', {}, 412);
    expect(first.headers.get('If-Match')).toBe('"5"');
    await screen.answer(LIST, page(LAN, { ...MINH, role: 'tenant_admin', etag: '"6"' }));
    expect(screen.text).toContain('Somebody else changed this while you were editing');
    expect(screen.text).toContain('It is now: Tenant administrator');
    screen.server.expectNone(() => true);
    await screen.press('Save mine anyway');
    const second = await screen.answer(LIST + '/mem_2', { ...MINH, role: 'tenant_admin', etag: '"7"' });
    expect(second.headers.get('If-Match')).toBe('"6"');
  });

  it('removes a member only after a question', async () => {
    const screen = await open();
    document.querySelector<HTMLButtonElement>('[aria-label="Remove minh"]')!.click();
    await screen.settle();
    screen.server.expectNone(() => true);
    expect(screen.text).toContain('Keys that this person issued go on working');
    await screen.press('Remove member');
    expect((await screen.answer(LIST + '/mem_2', null, 204)).method).toBe('DELETE');
    await screen.answer(LIST, page(LAN));
    expect(screen.text).not.toContain('minh');
  });
});
