import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Account } from '../core/account';
import { me, Screen, TENANT } from '../../testing';
import { ProjectsPage } from './projects';

const OVERVIEW = '/tenants/ten_1/overview';
const project = (id: string, cost: number, budget: number | null, status = 'active') => ({
  id,
  name: 'Project ' + id,
  status,
  monthly_budget_micro_usd: budget,
  cost_micro_usd: cost,
  active_keys: 1,
});

async function open(items: object[], budget: number | null, next: string | null = null, tenant = TENANT) {
  const screen = await Screen.open(ProjectsPage, { tenant: 'ten_1' });
  void TestBed.inject(Account).load();
  await screen.answer('/me', me('tenant_admin'));
  await screen.answer('/tenants/ten_1', tenant);
  await screen.answer(OVERVIEW, { items, next_cursor: next });
  await screen.answer('/usage', {
    month: '202612',
    monthly_budget_micro_usd: budget,
    total: { cost_micro_usd: 60 },
    groups: [],
  });
  return screen;
}

describe('ProjectsPage', () => {
  it('says which gate is open, nearly closed, or closed', async () => {
    const items = [
      project('a', 10, 100),
      project('b', 94, 100),
      project('c', 100, 100),
      project('d', 5, null),
      project('e', 0, 9, 'disabled'),
    ];
    const screen = await open(items, 1000);
    const rows = [...document.querySelectorAll('.gate-row:not(.head)')].map((r) => r.textContent!.replace(/\s+/g, ' '));
    expect(rows[0]).toContain('Open');
    expect(rows[1]).toContain('94% spent');
    expect(rows[2]).toContain('Refusing requests');
    expect(rows[3]).toContain('No budget of its own');
    expect(rows[4]).toContain('Paused');
    expect(screen.text).not.toContain('has no monthly budget');
  });

  it.each([
    ['has no budget', null, TENANT, 'Refusing requests'],
    ['has used up its budget', 60, TENANT, 'Refusing requests'],
    ['is paused', 1000, { ...TENANT, status: 'disabled' }, 'Paused'],
  ])('shows no open gate when the tenant %s', async (_, budget, tenant, text) => {
    await open([project('a', 0, null)], budget, null, tenant);
    const row = document.querySelector('.gate-row:not(.head)')!.textContent;
    expect(row).toContain(text);
    expect(row).not.toContain('Open');
  });

  it('explains why a tenant without a budget cannot call a model', async () => {
    const screen = await open([project('a', 0, null)], null);
    expect(screen.text).toContain('has no monthly budget');
  });

  it('loads the next page only when asked', async () => {
    const screen = await open([project('a', 0, null)], 1, 'prj_a');
    screen.server.verify();
    await screen.press('Show more');
    await screen.answer(OVERVIEW + '?Cursor=prj_a', { items: [project('b', 0, null)], next_cursor: null });
    expect(screen.text).toContain('Project a');
    expect(screen.text).toContain('Project b');
    expect(screen.button('Show more')).toBeUndefined();
  });

  it('keeps the typed name when it is taken', async () => {
    const screen = await open([], 1);
    await screen.press('Create project');
    await screen.type('Name', 'Search');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    await screen.answer('/tenants/ten_1/projects', { detail: 'It already exists.' }, 409);
    expect(screen.text).toContain('A project with this name exists already');
    expect(screen.field('Name').value).toBe('Search');
  });

  it('cannot be cancelled while a project is being created', async () => {
    const screen = await open([], 1);
    await screen.press('Create project');
    await screen.type('Name', 'Search');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    await screen.settle();
    expect(screen.button('Cancel')!.disabled).toBe(true);
  });

  it('closes the create dialog when switching to another tenant', async () => {
    const screen = await open([], 1);
    await screen.press('Create project');
    expect(document.querySelector('dialog')).not.toBeNull();
    screen.fixture.componentRef.setInput('tenant', 'ten_2');
    await screen.settle();
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('resets working and ignores a stale create reply after switching ten_1 -> ten_2 -> ten_1', async () => {
    const screen = await open([], 1);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
    await screen.press('Create project');
    await screen.type('Name', 'Search');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    await screen.settle();
    const stalePost = screen.server.expectOne(
      (r) => r.method === 'POST' && r.urlWithParams.endsWith('/tenants/ten_1/projects'),
    );

    screen.fixture.componentRef.setInput('tenant', 'ten_2');
    await screen.answer('/tenants/ten_2', { ...TENANT, id: 'ten_2', name: 'Northwind' });
    await screen.answer('/tenants/ten_2/overview', { items: [], next_cursor: null });
    await screen.answer('/tenants/ten_2/usage', {
      month: '202612',
      monthly_budget_micro_usd: 1,
      total: { cost_micro_usd: 0 },
      groups: [],
    });

    screen.fixture.componentRef.setInput('tenant', 'ten_1');
    await screen.answer('/tenants/ten_1', TENANT);
    await screen.answer(OVERVIEW, { items: [], next_cursor: null });
    await screen.answer('/tenants/ten_1/usage', {
      month: '202612',
      monthly_budget_micro_usd: 1,
      total: { cost_micro_usd: 0 },
      groups: [],
    });

    await screen.press('Create project');
    expect(screen.button('Cancel')!.disabled).toBe(false);

    stalePost.flush({ id: 'prj_9', name: 'Search', status: 'active' }, { status: 201, statusText: '201' });
    await screen.settle();

    expect(navigate).not.toHaveBeenCalled();
    expect(document.querySelector('dialog')).not.toBeNull();
  });
});
