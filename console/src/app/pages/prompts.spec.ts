import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Account } from '../core/account';
import { me, Screen, TENANT } from '../../testing';
import { PromptsPage } from './prompts';

const PROJECT = '/tenants/ten_1/projects/prj_1';

function env(
  environment: string,
  stable_version: number | null = null,
  new_version: number | null = null,
  percent: number | null = null,
) {
  return {
    environment,
    sequence: stable_version ? 1 : 0,
    stable_version,
    new_version,
    percent,
    updated_at: stable_version ? '2026-12-26T09:12:00Z' : null,
    author_subject: stable_version ? 'lan' : null,
    etag: stable_version ? '"1"' : '"0"',
  };
}

const PROMPT_1 = {
  id: 'prm_1',
  project_id: 'prj_1',
  name: 'support-reply',
  description: 'Answers customer questions about routers',
  owner: 'Support team',
  latest_version: 8,
  environments: [env('development'), env('staging', 8), env('production', 7, 8, 20)],
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-26T09:12:00Z',
  etag: '"2"',
};

const PROMPT_2 = {
  id: 'prm_2',
  project_id: 'prj_1',
  name: 'refund-check',
  description: 'Checks refund eligibility',
  owner: 'Payments',
  latest_version: 1,
  environments: [env('development'), env('staging', 1), env('production')],
  created_at: '2026-12-02T00:00:00Z',
  updated_at: '2026-12-20T08:00:00Z',
  etag: '"1"',
};

async function open(role: 'tenant_viewer' | 'tenant_admin', items = [PROMPT_1, PROMPT_2]) {
  const screen = await Screen.open(PromptsPage, { tenant: 'ten_1', project: 'prj_1' });
  void TestBed.inject(Account).load();
  await screen.answer('/me', me(role));
  await screen.answer('/tenants/ten_1', TENANT);
  await screen.answer(PROJECT, {
    id: 'prj_1',
    name: 'Support assistant',
    status: 'active',
    created_at: '2026-12-01T00:00:00Z',
  });
  await screen.answer(PROJECT + '/prompts', {
    items,
    next_cursor: null,
    tenant_prompt_bytes: 38 * 1024,
    tenant_prompt_bytes_limit: 1024 * 1024,
  });
  return screen;
}

describe('PromptsPage', () => {
  it('lists prompts, rollout states, latest versions, and tenant prompt byte usage', async () => {
    const screen = await open('tenant_admin');
    expect(screen.text).toContain('Support assistant');
    expect(screen.text).toContain('support-reply');
    expect(screen.text).toContain('Answers customer questions about routers');
    expect(screen.text).toContain('Support team');
    expect(screen.text).toContain('20% on version 8');
    expect(screen.text).toContain('Version 8');
    expect(screen.text).toContain('Not in use');
    expect(screen.text).toContain('Versions in use: 38 KiB of 1 MiB.');
  });

  it('hides Create prompt from a viewer', async () => {
    const screen = await open('tenant_viewer');
    expect(screen.text).toContain('support-reply');
    expect(screen.button('Create prompt')).toBeUndefined();
  });

  it('validates prompt name locally and creates a prompt then navigates to it', async () => {
    const screen = await open('tenant_admin');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

    await screen.press('Create prompt');
    await screen.type('Name', 'Bad Name!');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    await screen.settle();
    expect(screen.text).toContain('lowercase letters, digits, or hyphens');
    screen.server.expectNone(PROJECT + '/prompts');

    await screen.type('Name', 'triage-bot');
    await screen.type('Description', 'Triages inbound tickets');
    await screen.type('Owner', 'Ops');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();

    const req = await screen.answer(
      PROJECT + '/prompts',
      {
        ...PROMPT_1,
        id: 'prm_new',
        name: 'triage-bot',
        description: 'Triages inbound tickets',
        owner: 'Ops',
        latest_version: 0,
      },
      201,
    );
    expect(req.method).toBe('POST');
    expect(req.body).toEqual({
      name: 'triage-bot',
      description: 'Triages inbound tickets',
      owner: 'Ops',
    });
    expect(navigate).toHaveBeenCalledWith(['/tenants', 'ten_1', 'projects', 'prj_1', 'prompts', 'prm_new']);
  });

  it('shows server 409 detail when name is duplicate or project hits 200 cap', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Create prompt');
    await screen.type('Name', 'support-reply');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    await screen.answer(PROJECT + '/prompts', { detail: 'A project may have at most 200 prompts.' }, 409);
    expect(screen.text).toContain('A project may have at most 200 prompts.');
    expect(screen.field('Name').value).toBe('support-reply');
  });

  it('shows an empty state when a project has no prompts', async () => {
    const screen = await open('tenant_admin', []);
    expect(screen.text).toContain('No prompts yet');
  });

  it('shows server 400 ValidationProblem field message when create is rejected', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Create prompt');
    await screen.type('Name', 'valid-name');
    document.querySelector<HTMLButtonElement>('dialog button[type=submit]')!.click();
    await screen.answer(
      PROJECT + '/prompts',
      { errors: { description: ['Description must be at most 500 characters.'] } },
      400,
    );
    expect(screen.text).toContain('Description must be at most 500 characters.');
  });

  it('ignores stale list bytes when switching to another project while a list request is in flight', async () => {
    const screen = await Screen.open(PromptsPage, { tenant: 'ten_1', project: 'prj_1' });
    void TestBed.inject(Account).load();
    await screen.answer('/me', me('tenant_admin'));
    await screen.answer('/tenants/ten_1', TENANT);
    await screen.answer(PROJECT, {
      id: 'prj_1',
      name: 'First project',
      status: 'active',
      created_at: '2026-12-01T00:00:00Z',
    });

    // Leave prj_1's prompts list request pending while switching to prj_2.
    await screen.settle();
    const staleList = screen.server.expectOne((r) => r.urlWithParams.endsWith(PROJECT + '/prompts'));

    screen.fixture.componentRef.setInput('project', 'prj_2');
    await screen.settle();

    await screen.answer('/tenants/ten_1/projects/prj_2', {
      id: 'prj_2',
      name: 'Second project',
      status: 'active',
      created_at: '2026-12-02T00:00:00Z',
    });
    await screen.answer('/tenants/ten_1/projects/prj_2/prompts', {
      items: [],
      next_cursor: null,
      tenant_prompt_bytes: 2 * 1024,
      tenant_prompt_bytes_limit: 1024 * 1024,
    });
    expect(screen.text).toContain('Versions in use: 2 KiB of 1 MiB.');

    // Now the stale prj_1 response arrives and must NOT overwrite prj_2's bytes.
    staleList.flush({
      items: [PROMPT_1],
      next_cursor: null,
      tenant_prompt_bytes: 99 * 1024,
      tenant_prompt_bytes_limit: 1024 * 1024,
    });
    await screen.settle();
    expect(screen.text).toContain('Versions in use: 2 KiB of 1 MiB.');
    expect(screen.text).not.toContain('99 KiB');
  });
});
