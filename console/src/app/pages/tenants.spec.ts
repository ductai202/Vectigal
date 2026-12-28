import { TestBed } from '@angular/core/testing';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { me, Screen, TENANT } from '../../testing';
import { TenantsPage } from './tenants';

async function open(platform: boolean) {
  const screen = await Screen.open(TenantsPage);
  void TestBed.inject(Account).load();
  await screen.answer('/me', me('tenant_admin', platform));
  if (platform) {
    await screen.answer('/tenants', { items: [TENANT], next_cursor: null });
  }
  return screen;
}
const versions = async (screen: Awaited<ReturnType<typeof open>>) => {
  await screen.answer('/routing/versions?Limit=1', { items: [{ version: 7 }], next_cursor: null });
  await screen.answer('/routing/versions/7', {
    routing: { deployments: [], aliases: [{ name: 'chat-default' }, { name: 'chat-large' }] },
  });
};

describe('TenantsPage', () => {
  it('has no buttons for a person who is no platform administrator', async () => {
    const screen = await open(false);
    expect(screen.text).toContain('Acme Health');
    expect(screen.button('Create tenant')).toBeUndefined();
    expect(screen.button('Edit')).toBeUndefined();
  });

  it('creates a tenant with its data rules', async () => {
    const screen = await open(true);
    await screen.press('Create tenant');
    await versions(screen);
    await screen.type('Name', 'Northwind');
    await screen.type('Regions', 'eu, us-east');
    screen.field('No storage').click();
    screen.field('chat-large').click();
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    const request = await screen.answer('/tenants', { ...TENANT, id: 'ten_2' }, 201);
    expect(request.body).toEqual({
      name: 'Northwind',
      allowed_regions: ['eu', 'us-east'],
      allowed_retention: ['zero'],
      allowed_aliases: ['chat-large'],
    });
  });

  it('pauses a tenant with the version that was read', async () => {
    const screen = await open(true);
    await screen.press('Edit');
    await screen.answer('/tenants/ten_1', TENANT, 200, { ETag: '"2"' });
    await versions(screen);
    screen.field('Paused').click();
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    const request = await screen.answer('/tenants/ten_1', { ...TENANT, status: 'disabled' });
    expect(request.method).toBe('PATCH');
    expect(request.headers.get('If-Match')).toBe('"2"');
    // Only what changed, so another person's change of another field is not undone. A model that is not in force any more stays.
    expect(request.body).toEqual({ status: 'disabled' });
  });

  it('updates the base and model choices on 412, sending only touched fields even when reverted to original', async () => {
    const screen = await open(true);
    await screen.press('Edit');
    await screen.answer('/tenants/ten_1', TENANT, 200, { ETag: '"2"' });
    await versions(screen);
    await screen.type('Name', 'Acme 2');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    await screen.answer('/tenants/ten_1', {}, 412);
    await screen.answer(
      '/tenants/ten_1',
      { ...TENANT, name: 'Acme Elsewhere', status: 'disabled', allowed_aliases: ['chat-default', 'chat-added'] },
      200,
      { ETag: '"3"' },
    );
    expect(screen.field('chat-added')).toBeDefined();
    // Revert to original name: differs from the server's new name, so it must still be sent; untouched fields stay untouched.
    await screen.type('Name', 'Acme Health');
    await screen.press('Save mine anyway');
    const second = await screen.answer('/tenants/ten_1', { ...TENANT, status: 'disabled' });
    expect(second.headers.get('If-Match')).toBe('"3"');
    expect(second.body).toEqual({ name: 'Acme Health' });
  });

  it('updates the data rules column live when switching language to Vietnamese without reloading the API', async () => {
    const screen = await open(true);
    expect(screen.text).toContain('No storage');

    TestBed.inject(Language).use('vi');
    await screen.settle();

    screen.server.expectNone(() => true);
    expect(screen.text).toContain('Không lưu');
    expect(screen.text).not.toContain('No storage');
  });
});
