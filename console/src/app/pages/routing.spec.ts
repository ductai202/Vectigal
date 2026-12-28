import { TestBed } from '@angular/core/testing';
import { Account } from '../core/account';
import { me, Screen } from '../../testing';
import { DraftPage, VersionsPage } from './routing';

const DRAFT = {
  deployments: [{ id: 'd_1', price: { input_micro_usd_per_mtok: 1 } }],
  aliases: [{ name: 'chat', strategy: 'priority' }],
};
const CHANGES = {
  current_version: 7,
  changes: [
    {
      kind: 'alias',
      id: 'chat',
      from: { name: 'chat', deployments: [{ id: 'd_1' }] },
      to: { name: 'chat', deployments: [{ id: 'd_1' }, { id: 'd_2' }] },
    },
    { kind: 'deployment', id: 'd_2', from: null, to: { id: 'd_2', region: 'eu' } },
  ],
};
const area = () => document.querySelector<HTMLTextAreaElement>('textarea:not([readonly])')!;

async function open() {
  const screen = await Screen.open(DraftPage);
  void TestBed.inject(Account).load();
  await screen.answer('/me', me(null, true));
  await screen.answer('/routing/draft', DRAFT, 200, { ETag: '"3"' });
  return screen;
}
async function write(screen: Awaited<ReturnType<typeof open>>, text: string) {
  area().value = text;
  area().dispatchEvent(new Event('input'));
  await screen.settle();
}

describe('DraftPage', () => {
  it('keeps what was typed when it is not valid', async () => {
    const screen = await open();
    await write(screen, '{ "aliases": [');
    await screen.press('Save draft');
    screen.server.expectNone(() => true);
    expect(area().value).toBe('{ "aliases": [');
    expect(area().getAttribute('aria-invalid')).toBe('true');

    const text = JSON.stringify({ ...DRAFT, aliases: [] });
    await write(screen, text);
    await screen.press('Save draft');
    const request = await screen.answer(
      '/routing/draft',
      { errors: { 'aliases.0.strategy': ['Use priority or weighted.'] } },
      400,
    );
    expect([request.method, request.headers.get('If-Match'), request.body]).toEqual([
      'PUT',
      '"3"',
      { ...DRAFT, aliases: [] },
    ]);
    expect(screen.text).toContain('aliases.0.strategy: Use priority or weighted.');
    expect(area().value).toBe(text);
  });

  it('shows the draft of somebody else next to the own one', async () => {
    const screen = await open();
    await write(screen, JSON.stringify({ ...DRAFT, aliases: [] }));
    await screen.press('Save draft');
    await screen.answer('/routing/draft', {}, 412);
    await screen.answer('/routing/draft', { ...DRAFT, deployments: [] }, 200, { ETag: '"8"' });
    expect(screen.text).toContain('Somebody else changed this while you were editing');
    expect(document.querySelector<HTMLTextAreaElement>('textarea[readonly]')!.value).toContain('"deployments": []');
    screen.server.expectNone(() => true);
    await screen.press('Save mine anyway');
    const request = await screen.answer('/routing/draft', { ...DRAFT, aliases: [] }, 200, { ETag: '"9"' });
    expect(request.headers.get('If-Match')).toBe('"8"');
  });

  it('publishes exactly the changes that were shown', async () => {
    const screen = await open();
    await screen.press('Review changes');
    await screen.answer('/routing/draft/changes', CHANGES, 200, { ETag: '"3"' });
    expect(screen.text).toContain('deployments.1.id');
    expect(screen.text).toContain('d_2');
    await screen.press('Publish');
    const request = await screen.answer('/routing/draft/publish', {}, 409);
    expect(request.headers.get('If-Match')).toBe('"3"');
    expect(request.body).toEqual({ current_version: 7 });
    // It loads the new list, and waits for the person.
    await screen.answer('/routing/draft/changes', { ...CHANGES, current_version: 8 }, 200, { ETag: '"3"' });
    expect(screen.text).toContain('Look at the list again');
    screen.server.expectNone(() => true);
    await screen.press('Publish');
    expect((await screen.answer('/routing/draft/publish', { version: 9 }, 201)).body).toEqual({ current_version: 8 });
    expect(screen.text).toContain('Version 9 is published');
  });

  it('saves first when there are changes that are not saved', async () => {
    const screen = await open();
    await write(screen, JSON.stringify({ ...DRAFT, aliases: [] }));
    await screen.press('Review changes');
    await screen.answer('/routing/draft', { ...DRAFT, aliases: [] }, 200, { ETag: '"4"' });
    await screen.answer('/routing/draft/changes', { current_version: 7, changes: [] }, 200, { ETag: '"4"' });
    expect(screen.text).toContain('The draft is the same as the routing in force');
    expect(screen.button('Publish')).toBeUndefined();
  });

  it('explains on 409 during publish that this attempt changed nothing rather than claiming nothing was published', async () => {
    const screen = await open();
    await screen.press('Review changes');
    await screen.answer('/routing/draft/changes', CHANGES, 200, { ETag: '"3"' });
    await screen.press('Publish');
    await screen.answer('/routing/draft/publish', {}, 409);
    await screen.answer('/routing/draft/changes', { ...CHANGES, current_version: 8 }, 200, { ETag: '"3"' });

    const alerts = [...document.querySelectorAll('dialog [role="alert"]')]
      .map((el) => el.textContent!.trim())
      .join(' ');
    expect(alerts).toContain(
      'This attempt changed nothing because a version was published or the draft changed meanwhile. Look at the list again.',
    );
    expect(alerts).not.toContain('Nothing was published.');
  });
});

describe('VersionsPage', () => {
  it('rolls back after showing what changes', async () => {
    const screen = await Screen.open(VersionsPage);
    void TestBed.inject(Account).load();
    await screen.answer('/me', me(null, true));
    const version = (v: number, more = {}) => ({
      version: v,
      published_at: '2026-12-24T09:12:00Z',
      publisher_issuer: 'https://idp.test',
      publisher_subject: 'huy',
      rolled_back_from: null,
      ...more,
    });
    await screen.answer('/routing/versions', {
      items: [version(46, { publisher_subject: 'lan' }), version(43)],
      next_cursor: null,
    });
    expect(screen.text).toContain('In force');
    expect(screen.text).toContain('You');
    expect(document.querySelectorAll('[aria-label^="Roll back to version"]')).toHaveLength(1);
    await screen.press('Roll back');
    await screen.answer('/routing/versions/43/changes', { ...CHANGES, current_version: 46 });
    await screen.press('Roll back to version 43');
    const request = await screen.answer('/routing/versions/43/rollback', version(47, { rolled_back_from: 43 }), 201);
    expect(request.body).toEqual({ current_version: 46 });
    await screen.answer('/routing/versions', { items: [version(47, { rolled_back_from: 43 })], next_cursor: null });
    expect(screen.text).toContain('Same routing as version 43');
  });
});
