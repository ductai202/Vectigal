import { TestBed } from '@angular/core/testing';
import { Account } from '../core/account';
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
});
