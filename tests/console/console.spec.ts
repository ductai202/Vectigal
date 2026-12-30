import AxeBuilder from '@axe-core/playwright';
import { expect, Locator, Page, test as base } from '@playwright/test';

const { ACME, SUPPORT, NORTHWIND, SECRET_PROJECT, SHARED, REQUEST, CONSOLE_PASSWORD } = process.env as Record<string, string>;
const API = '**/admin/v1';

// Every test fails if the browser refused something or a script broke, also if the screen looks right.
function watch(page: Page, problems: string[]) {
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    // The browser itself writes a line for each answer that is an error.
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      problems.push(message.text());
    }
  });
}

const test = base.extend<{ quiet: string[] }>({
  quiet: [
    async ({ page }, use) => {
      const problems: string[] = [];
      watch(page, problems);
      await use(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

async function signIn(page: Page, email: string, address = '/') {
  await page.goto(address);
  await page.getByRole('link', { name: 'Sign in with your company account' }).click();
  await atProvider(page, email);
}

async function atProvider(page: Page, email: string) {
  await page.getByPlaceholder('email address').fill(email);
  await page.getByPlaceholder('password').fill(CONSOLE_PASSWORD);
  await page.getByRole('button', { name: 'Login' }).click();
  await page.waitForURL('http://localhost:18090/**');
}

async function chat(page: Page, key: string) {
  const answer = await page.request.post('http://127.0.0.1:18080/v1/chat/completions', {
    headers: { Authorization: `Bearer ${key}` },
    data: { model: 'chat', messages: [{ role: 'user', content: 'hi' }] },
  });
  return answer.status();
}

async function accessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([]);
}

test('a key from its creation to its revocation', async ({ page }) => {
  await signIn(page, 'lan@acme.example');
  await expect(page).toHaveURL(`${ACME}/projects`);

  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByLabel('Name').fill('Batch import');
  await page.getByRole('dialog').getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: 'Batch import' })).toBeVisible();

  await page.getByRole('button', { name: 'Issue key' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Name').fill('Nightly job');
  await form.getByLabel('chat').check();
  await form.getByRole('button', { name: 'Issue key' }).click();
  await expect(page.getByRole('heading', { name: 'Your key is ready' })).toBeVisible();
  const key = (await page.locator('.secret').textContent())!.trim();
  await accessible(page);
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Escape'); // too easy to press, so it must not lose the key
  }
  await expect(page.locator('.secret')).toBeVisible();
  page.once('dialog', (question) => question.dismiss());
  await page.goBack(); // asks first
  await expect(page.locator('.secret')).toBeVisible();
  await page.getByRole('button', { name: 'I have saved the key' }).click();
  await expect(page.locator('.secret')).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'Active' })).toBeVisible();
  expect((await page.content()).includes(key)).toBe(false); // this way a failure does not print it
  await page.reload();
  await expect(page.getByRole('cell', { name: 'Active' })).toBeVisible();
  expect((await page.content()).includes(key)).toBe(false); // this way a failure does not print it

  await expect.poll(() => chat(page, key)).toBe(200);
  await page.getByRole('button', { name: 'Revoke Nightly job' }).click();
  await page.getByRole('button', { name: 'Revoke key' }).click();
  await expect(page.getByRole('cell', { name: 'Revoked' })).toBeVisible();
  await expect.poll(() => chat(page, key)).toBe(401);
});

test('a viewer looks, and changes nothing', async ({ page }) => {
  await signIn(page, 'minh@acme.example');
  await expect(page.getByText('Viewer')).toBeVisible();
  await expect(page.getByText('Refusing requests')).toHaveCount(1);
  await expect(page.locator('.tag.wait')).toContainText('% spent');
  await expect(page.getByRole('button', { name: 'Create project' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Support assistant' }).click();
  await expect(page.getByRole('cell', { name: 'Active' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('button')).toHaveCount(0);

  // The buttons are only comfort. The server refuses.
  const refused = await page.request.post(`/admin/v1${SUPPORT}/keys`, {
    headers: { 'X-Tollgate-Console': '1' },
    data: { name: 'Mine' },
  });
  expect(refused.status()).toBe(403);
});

test('another tenant does not exist for a person', async ({ page }) => {
  await signIn(page, 'lan@acme.example');
  for (const address of [`${NORTHWIND}/projects`, SECRET_PROJECT]) {
    await page.goto(address);
    await expect(page.getByRole('alert')).toContainText('It does not exist, or you have no access to it.');
    expect(await page.content()).not.toMatch(/Northwind|Secret project/);
  }
});

test('a person without a tenant learns what to do', async ({ page }) => {
  await signIn(page, 'new@acme.example');
  await expect(page.getByRole('heading', { name: 'You have no access yet' })).toBeVisible();
  await accessible(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('link', { name: 'Sign in with your company account' })).toBeVisible();
});

test('a link opens after signing in, and after loading it again', async ({ page, context }) => {
  await signIn(page, 'lan@acme.example', SUPPORT);
  await expect(page).toHaveURL(SUPPORT);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Support assistant' })).toBeVisible();

  const [cookie] = await context.cookies();
  expect(cookie).toMatchObject({
    name: '__Host-tollgate',
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
    path: '/',
    expires: -1,
  });
  expect(await context.cookies()).toHaveLength(1);
  expect(await page.evaluate(() => ({ ...localStorage, ...sessionStorage }))).toEqual({});

  // A page of another site cannot send the header, so the cookie alone is nothing.
  expect((await page.request.get('/admin/v1/me')).status()).toBe(401);
});

test('a session that ends keeps what was typed', async ({ page, context }) => {
  await signIn(page, 'lan@acme.example', SUPPORT);
  await page.getByRole('button', { name: 'Issue key' }).click();
  await page.getByLabel('Name').fill('Half written');
  await context.clearCookies({ name: '__Host-tollgate' });
  await page.getByRole('dialog').getByRole('button', { name: 'Issue key' }).click();
  await expect(page.getByRole('heading', { name: 'Your session has ended' })).toBeVisible();
  await accessible(page);

  const opened = context.waitForEvent('page');
  await page.getByRole('link', { name: 'Sign in in a new tab' }).click();
  const tab = await opened;
  await atProvider(tab, 'lan@acme.example');
  await tab.close();
  await page.getByRole('button', { name: 'I have signed in again' }).click();
  await expect(page.getByLabel('Name')).toHaveValue('Half written');
  await page.getByRole('dialog').getByRole('button', { name: 'Issue key' }).click();
  await expect(page.getByRole('heading', { name: 'Your key is ready' })).toBeVisible();
});

test('a lost answer says what to do about the key', async ({ page }) => {
  await signIn(page, 'lan@acme.example', SUPPORT);
  await page.route(`${API}${SUPPORT}/keys`, async (route) => {
    if (route.request().method() === 'POST') {
      await route.fetch(); // the server issues the key
      await route.abort(); // and nobody hears of it
    } else {
      await route.continue();
    }
  });
  await page.getByRole('button', { name: 'Issue key' }).click();
  await page.getByLabel('Name').fill('Lost');
  await page.getByRole('dialog').getByRole('button', { name: 'Issue key' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Nobody knows whether the key was issued' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Revoke Lost' })).toBeVisible();
});

test('the keyboard is enough', async ({ page }) => {
  await signIn(page, 'lan@acme.example', SUPPORT);
  await expect(page.getByRole('button', { name: 'Issue key' })).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter'); // "Go to the content"
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Issue key' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Issue key' })).toBeFocused();
});

test('two people change the same limits, and the second one decides', async ({ page, browser, quiet }) => {
  const second = await browser.newContext();
  const other = await second.newPage();
  watch(other, quiet);
  await signIn(page, 'lan@acme.example', `${SHARED}/limits`);
  await signIn(other, 'lan@acme.example', `${SHARED}/limits`);
  const requests = (tab: Page) => tab.getByLabel('Requests', { exact: true });
  await requests(page).fill('100');
  await requests(other).fill('200');
  await page.getByRole('button', { name: 'Save limits' }).click();
  await expect(page.getByText('Saved. The gateways have it within seconds.')).toBeVisible();

  await other.getByRole('button', { name: 'Save limits' }).click();
  await expect(other.getByRole('heading', { name: 'These limits just changed' })).toBeVisible();
  await expect(
    other
      .getByRole('row', { name: /^Requests (?!at)/ })
      .first()
      .getByRole('cell'),
  ).toHaveText(['100 a minute', '200 a minute']);
  await page.reload();
  await expect(requests(page)).toHaveValue('100'); // nothing was sent again by itself

  await other.getByRole('radio', { name: /^Yours/ }).check();
  await other.getByRole('button', { name: 'Save my choice' }).click();
  await expect(other.getByText('Saved. The gateways have it within seconds.')).toBeVisible();
  await other.reload();
  await expect(requests(other)).toHaveValue('200');
  await second.close();
});

test('the platform publishes the routing, and rolls it back', async ({ page }) => {
  await signIn(page, 'admin@tollgate.example', '/routing/draft');
  const draft = page.getByLabel('Draft as JSON');
  await expect(draft).toHaveValue(/"chat"/);
  const routing = JSON.parse(await draft.inputValue());
  routing.aliases.push({
    ...routing.aliases.find((a: { name: string }) => a.name === 'chat'),
    name: 'chat-two',
  });
  await draft.fill(JSON.stringify(routing, null, 2));
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText('The draft is saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Review changes' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Model chat-two New' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Publish' }).click();
  const published = page.getByText(/Version \d+ is published/);
  await expect(published).toBeVisible();
  const version = Number((await published.textContent())!.match(/Version (\d+)/)![1]);

  await page.getByRole('main').getByRole('link', { name: 'Routing versions' }).click();
  const previousRow = page.getByRole('row').nth(2);
  await expect(previousRow).toBeVisible();
  const previous = Number((await previousRow.getByRole('rowheader').textContent())!.trim().match(/^\d+/)![0]);
  await page.getByRole('button', { name: `Roll back to version ${previous}` }).click();
  await expect(dialog.getByRole('heading', { name: 'Model chat-two Removed' })).toBeVisible();
  await dialog.getByRole('button', { name: `Roll back to version ${previous}` }).click();
  const newest = page.getByRole('row').nth(1);
  await expect(newest.getByRole('rowheader')).toContainText(`${version + 1}`);
  await expect(newest).toContainText(`Same routing as version ${previous}`);
  await expect(newest).toContainText('In force');

  // Alias "chat" must still work through the gateway after rollback.
  const api = { 'X-Tollgate-Console': '1' };
  const issued = await page.request.post(`/admin/v1${SHARED}/keys`, {
    headers: api,
    data: { name: `rollback-check-${Date.now()}`, aliases: ['chat'] },
  });
  expect(issued.status()).toBe(201);
  const { id: keyId, token } = await issued.json();
  try {
    await expect.poll(() => chat(page, token), { timeout: 15_000 }).toBe(200);
  } finally {
    await page.request.post(`/admin/v1${SHARED}/keys/${keyId}/revoke`, { headers: api });
  }
});

test('the platform adds a provider account, records a top-up, and reads its credit history', async ({ page }) => {
  await signIn(page, 'admin@tollgate.example', '/providers');
  await expect(page.getByTestId('providers-facts')).toBeVisible();
  await page.getByTestId('add-provider').click();
  await page.getByTestId('preset-openrouter').click();
  await expect(page.getByTestId('add-name')).toHaveValue('OpenRouter Free Pool');
  await page.getByTestId('add-name').fill('OpenRouter Test Pool');
  await expect(page.getByTestId('add-name')).toHaveValue('OpenRouter Test Pool');
  await page.getByTestId('add-billing').selectOption('tracked_ledger');
  await page.getByTestId('add-credential-ref').fill('openrouter_test');
  await expect(page.getByTestId('add-credential-ref')).toHaveValue('openrouter_test');
  await page.getByTestId('add-submit').click();
  await expect(page.getByRole('dialog')).toContainText('Provider account created');
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('providers-table')).toContainText('OpenRouter Test Pool');

  const api = { 'X-Tollgate-Console': '1' };
  const overview = await (await page.request.get('/admin/v1/providers/overview', { headers: api })).json();
  const created = overview.accounts.find((a: { name: string; id: string }) => a.name === 'OpenRouter Test Pool');
  expect(created).toBeTruthy();

  await page.getByTestId(`topup-${created.id}`).click();
  await page.getByTestId('topup-amount').fill('25');
  await page.getByTestId('topup-note').fill('Initial credit');
  await page.getByTestId('topup-submit').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('providers-table')).toContainText('$25.00');

  await page.goto(`/providers/${created.id}`);
  await expect(page.getByTestId('credit-gate-lane')).toContainText('$25.00');
  await expect(page.getByTestId('detail-history')).toContainText('Initial credit');
});

test('a viewer finds no button that the server would refuse', async ({ page }) => {
  await signIn(page, 'minh@acme.example');
  const menu = page.getByRole('navigation').getByRole('link');
  await expect(menu).toHaveText(['Projects', 'Usage', 'Tenant limits', 'Request lookup']);
  const main = page.getByRole('main');
  const look = async (buttons: string[]) => {
    await expect(main.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(main.getByText('Loading…')).toHaveCount(0);
    await expect(main.getByRole('button')).toHaveText(buttons);
    await expect(main.getByRole('slider')).toHaveCount(0);
  };
  for (const [link, buttons] of [
    ['Projects', []],
    ['Usage', []],
    ['Tenant limits', []],
    ['Request lookup', ['Find']],
  ] as const) {
    await menu.filter({ hasText: link }).click();
    await expect(
      main.getByRole('heading', {
        level: 1,
        name: new RegExp(link === 'Tenant limits' ? 'limits' : link),
      }),
    ).toBeVisible();
    await look([...buttons]);
  }
  for (const address of [SUPPORT, `${SUPPORT}/limits`]) {
    await page.goto(address);
    await look([]);
  }
  await page.getByRole('main').getByRole('link', { name: 'Support assistant' }).click();
  await page
    .getByRole('link', { name: /^Limits of / })
    .first()
    .click();
  await look([]);
  await page.goto(`${SUPPORT}/evaluations`);
  await expect(main.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(main.getByText('Loading…')).toHaveCount(0);
  await expect(page.getByTestId('upload-evaluation')).toHaveCount(0);
});

test('members come and go, and the audit log says who did it', async ({ page }) => {
  await signIn(page, 'lan@acme.example', `${ACME}/members`);
  const person = `guest-${Date.now()}`;
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Add member' }).click();
  await dialog.getByLabel('ID', { exact: true }).fill(person);
  await dialog.getByRole('button', { name: 'Add member' }).click();
  const row = page.getByRole('row').filter({ hasText: person });
  await expect(row).toContainText('Viewer');
  await page.getByRole('button', { name: `Change role of ${person}` }).click();
  await dialog.getByRole('radio', { name: /^Tenant administrator/ }).check();
  await dialog.getByRole('button', { name: 'Save role' }).click();
  await expect(row).toContainText('Tenant administrator');
  await page.getByRole('button', { name: `Remove ${person}` }).click();
  await dialog.getByRole('button', { name: 'Remove member' }).click();
  await expect(row).toHaveCount(0);

  await page.getByRole('navigation').getByRole('link', { name: 'Audit log' }).click();
  for (const action of ['added a member', 'changed a role', 'removed a member']) {
    await expect(page.getByRole('article').filter({ hasText: action }).first()).toContainText(`You ${action}`);
  }
});

test('one request can be looked up by its ID', async ({ page }) => {
  await signIn(page, 'lan@acme.example', `${ACME}/requests`);
  await page.getByLabel('Request ID').fill(REQUEST);
  await page.getByRole('button', { name: 'Find' }).click();
  await expect(page.getByRole('heading', { name: 'Attempt 1' })).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'Attempt 1' })).toContainText(/Completed.*\$0\.\d+/s);
  await expect(page.getByText('charged for this request')).toBeVisible();

  await page.getByLabel('Request ID').fill('req_of_nobody');
  await page.getByRole('button', { name: 'Find' }).click();
  await expect(page.getByText('Nothing was charged, it is not recorded yet, or there is no such request in this tenant.')).toBeVisible();
});

test('a new tenant goes straight to its limits', async ({ page }) => {
  await signIn(page, 'admin@tollgate.example', '/tenants');
  await page.getByRole('button', { name: 'Create tenant' }).click();
  const dialog = page.getByRole('dialog');
  const name = `Globex ${Date.now()}`;
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByLabel('Regions').fill('eu');
  await dialog.getByLabel('No storage').check();
  await dialog.getByLabel('chat', { exact: true }).check();
  await dialog.getByRole('button', { name: 'Create tenant' }).click();
  await expect(page).toHaveURL(/\/tenants\/[^/]+\/limits$/);
  await expect(page.getByRole('heading', { name: `${name} limits` })).toBeVisible();
  await page.getByLabel('Monthly budget').fill('500');
  await page.getByRole('button', { name: 'Save limits' }).click();
  await expect(page.getByText('Saved. The gateways have it within seconds.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Monthly budget')).toHaveValue('500');
});

test('a prompt is rolled out to 20%, called through the gateway, and rolled back', async ({ page }) => {
  await signIn(page, 'lan@acme.example', `${SHARED}/prompts`);
  await page.getByTestId('create-prompt').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('support-reply');
  await dialog.getByLabel('Description').fill('Answers customer questions');
  await dialog.getByLabel('Owner').fill('Support team');
  await dialog.locator('button[type=submit]').click();
  await expect(page.getByRole('heading', { name: 'support-reply' })).toBeVisible();

  await page.getByTestId('new-version').click();
  await page.locator('textarea').first().fill('Help {{customer}}.');
  await page.getByTestId('save-version').click();
  await expect(page.getByTestId('versions-table')).toContainText('1');

  await page.getByTestId('new-version').click();
  await page.locator('textarea').first().fill('Greet {{customer}} warmly.');
  await page.getByTestId('save-version').click();
  await expect(page.getByTestId('versions-table')).toContainText('2');

  await page.getByTestId('change-rollout').click();
  await dialog.locator('#rollout-stable').selectOption('1');
  await dialog.locator('#rollout-new').selectOption('2');
  await dialog.locator('#rollout-percent').fill('20');
  await dialog.locator('button[type=submit]').click();
  await expect(page.getByTestId('rollout-lanes')).toContainText('80%');
  await expect(page.getByTestId('rollout-lanes')).toContainText('20%');

  const api = { 'X-Tollgate-Console': '1' };
  const issued = await page.request.post(`/admin/v1${SHARED}/keys`, {
    headers: api,
    data: { name: `prompt-check-${Date.now()}`, aliases: ['chat'] },
  });
  expect(issued.status()).toBe(201);
  const { id: keyId, token } = await issued.json();
  const callPrompt = async (rolloutKey: string) => {
    const res = await page.request.post('http://127.0.0.1:18080/v1/chat/completions', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        model: 'chat',
        prompt: { id: 'support-reply', variables: { customer: 'Kim' }, rollout_key: rolloutKey },
        messages: [{ role: 'user', content: 'hi' }],
      },
    });
    return { status: res.status(), version: res.headers()['x-tollgate-prompt-version'] ?? '' };
  };
  try {
    await expect.poll(async () => (await callPrompt('conv-0')).status, { timeout: 15_000 }).toBe(200);
    const seen = new Set<string>();
    let keyOnV2 = 'conv-0';
    for (let i = 0; i < 40 && seen.size < 2; i++) {
      const k = `conv-${i}`;
      const r = await callPrompt(k);
      expect(r.status).toBe(200);
      seen.add(r.version);
      if (r.version === '2') {
        keyOnV2 = k;
      }
    }
    expect([...seen].sort()).toEqual(['1', '2']);

    await page.getByTestId('rollback-rollout').click();
    await dialog.locator('button[type=submit]').click();
    await expect(page.getByTestId('rollout-lanes')).toContainText('100%');
    await expect.poll(async () => (await callPrompt(keyOnV2)).version, { timeout: 15_000 }).toBe('1');
  } finally {
    await page.request.post(`/admin/v1${SHARED}/keys/${keyId}/revoke`, { headers: api });
  }
});

test('evaluations are uploaded, show live ledger cost, and compare worse cases and errors apart', async ({ page }) => {
  const hash = 'a'.repeat(64);
  const baseline = {
    schema_version: 1,
    test_set_name: 'support-golden',
    test_set_sha256: hash,
    model: 'chat',
    prompt_version: 1,
    repeat: 1,
    incomplete: false,
    started_at: '2026-12-28T08:00:00Z',
    finished_at: '2026-12-28T08:00:05Z',
    cases: [
      {
        id: 'case-regress',
        status: 'passed',
        passed_runs: 1,
        failed_runs: 0,
        error_runs: 0,
        median_latency_ms: 120,
        runs: [
          {
            attempt: 1,
            status: 'passed',
            request_id: REQUEST,
            prompt_version: 1,
            latency_ms: 120,
            checks: [{ kind: 'contains', passed: true }],
          },
        ],
      },
      {
        id: 'case-improve',
        status: 'failed',
        passed_runs: 0,
        failed_runs: 1,
        error_runs: 0,
        median_latency_ms: 130,
        runs: [
          {
            attempt: 1,
            status: 'failed',
            latency_ms: 130,
            checks: [{ kind: 'exact', passed: false, detail: 'mismatch' }],
          },
        ],
      },
      {
        id: 'case-err',
        status: 'passed',
        passed_runs: 1,
        failed_runs: 0,
        error_runs: 0,
        median_latency_ms: 110,
        runs: [
          {
            attempt: 1,
            status: 'passed',
            latency_ms: 110,
            checks: [{ kind: 'finish_reason', passed: true }],
          },
        ],
      },
    ],
  };
  const candidate = {
    ...baseline,
    prompt_version: 2,
    started_at: '2026-12-28T08:05:00Z',
    finished_at: '2026-12-28T08:05:06Z',
    cases: [
      {
        id: 'case-regress',
        status: 'failed',
        passed_runs: 0,
        failed_runs: 1,
        error_runs: 0,
        median_latency_ms: 140,
        runs: [
          {
            attempt: 1,
            status: 'failed',
            prompt_version: 2,
            latency_ms: 140,
            checks: [{ kind: 'contains', passed: false, detail: 'missing substring' }],
          },
        ],
      },
      {
        id: 'case-improve',
        status: 'passed',
        passed_runs: 1,
        failed_runs: 0,
        error_runs: 0,
        median_latency_ms: 125,
        runs: [
          {
            attempt: 1,
            status: 'passed',
            prompt_version: 2,
            latency_ms: 125,
            checks: [{ kind: 'exact', passed: true }],
          },
        ],
      },
      {
        id: 'case-err',
        status: 'error',
        passed_runs: 0,
        failed_runs: 0,
        error_runs: 1,
        median_latency_ms: 0,
        runs: [
          {
            attempt: 1,
            status: 'error',
            prompt_version: 2,
            latency_ms: 500,
            error_code: 'http_503',
            checks: [],
          },
        ],
      },
    ],
  };

  await signIn(page, 'lan@acme.example', `${SUPPORT}/evaluations`);
  const upload = async (payload: object) => {
    await page.getByTestId('upload-evaluation').click();
    await page.getByTestId('upload-json-input').fill(JSON.stringify(payload));
    await page.getByTestId('upload-submit').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  await upload(baseline);
  await upload(candidate);

  await expect(page.getByTestId('evaluations-table').locator('tbody tr')).toHaveCount(2);
  const api = { 'X-Tollgate-Console': '1' };
  const { items: runs } = await (await page.request.get(`/admin/v1${SUPPORT}/evaluations`, { headers: api })).json();
  expect(runs.length).toBeGreaterThanOrEqual(2);
  const candidateId = runs[0].id;
  const baselineId = runs[1].id;

  await page.getByTestId('compare-baseline').selectOption(baselineId);
  await page.getByTestId('compare-candidate').selectOption(candidateId);
  await page.getByTestId('compare-runs').click();

  await expect(page.getByTestId('compare-headline')).toContainText('1 case got worse');
  const changedRows = page.getByTestId('changed-cases-table').locator('tbody tr');
  await expect(changedRows).toHaveCount(2);
  await expect(changedRows.nth(0)).toContainText('case-regress');
  await expect(changedRows.nth(1)).toContainText('case-improve');
  await expect(page.getByTestId('errors-section')).toContainText('case-err');
  await expect(page.getByTestId('cost-time-table')).toContainText('1 of 3');
});

for (const look of ['light', 'dark'] as const) {
  test(`every screen can be read in the ${look} look, in both languages, and on a phone`, async ({ page }, info) => {
    test.setTimeout(8 * 60_000); // every screen, four times
    await page.emulateMedia({ colorScheme: look });
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Sign in with your company account' })).toBeVisible();
    await accessible(page);
    await signIn(page, 'admin@tollgate.example');
    await expect(page.getByRole('heading', { name: 'Tenants' })).toBeVisible();

    const main = page.getByRole('main');
    const dialog = page.getByRole('dialog');
    const see = (locator: Locator) => expect(locator.first()).toBeVisible({ timeout: 15_000 });
    const open = async (button: Locator, then: Locator) => {
      await button.first().click();
      await see(then);
    };
    const api = { 'X-Tollgate-Console': '1' };
    const { items } = await (await page.request.get(`/admin/v1${SUPPORT}/keys`, { headers: api })).json();
    const { items: prompts } = await (await page.request.get(`/admin/v1${SHARED}/prompts`, { headers: api })).json();
    const promptId = prompts[0].id;
    const { items: evals } = await (await page.request.get(`/admin/v1${SUPPORT}/evaluations`, { headers: api })).json();
    const evalNew = evals[0].id;
    const evalOld = evals[1].id;
    const providerOverview = await (await page.request.get('/admin/v1/providers/overview', { headers: api })).json();
    const providerId = providerOverview.accounts[0].id;
    // Somebody else saves the limits between opening and saving, so the screen asks which should stay.
    const conflict = async () => {
      await see(page.locator('#limit-rpm'));
      const now = await page.request.get(`/admin/v1${SHARED}/limits`, {
        headers: api,
      });
      const current = await now.json();
      const changed = await page.request.put(`/admin/v1${SHARED}/limits`, {
        headers: { ...api, 'If-Match': now.headers()['etag'] },
        data: { rpm: (current.rpm ?? 300) + 1, concurrency: 5 },
      });
      expect(changed.status()).toBe(200);
      await open(main.locator('button[type=submit]'), page.locator('.choices'));
    };

    const screens: [string, string, () => Promise<void>][] = [
      ['tenants', '/tenants', () => see(page.getByRole('link', { name: 'Northwind' }))],
      ['providers', '/providers', () => see(page.getByTestId('providers-table'))],
      ['provider-detail', `/providers/${providerId}`, () => see(page.getByTestId('credit-gate-lane'))],
      ['tenant-create', '/tenants', () => open(main.locator('.road button.main'), dialog.locator('input'))],
      ['tenant-edit', '/tenants', () => open(main.locator('tbody button'), dialog.locator('input'))],
      ['projects', `${ACME}/projects`, () => expect(page.locator('.tag.stop')).toHaveCount(1)],
      ['no-budget', `${NORTHWIND}/projects`, () => see(page.locator('.note'))],
      ['project', SUPPORT, () => see(page.locator('tbody tr'))],
      ['project-edit', SUPPORT, () => open(main.locator('.road button:not(.main)'), dialog.locator('input'))],
      ['prompts', `${SHARED}/prompts`, () => see(page.getByTestId('prompts-table'))],
      ['prompt', `${SHARED}/prompts/${promptId}`, () => see(page.getByTestId('versions-table'))],
      ['prompt-version', `${SHARED}/prompts/${promptId}/versions/new`, () => see(page.getByTestId('save-version'))],
      ['prompt-compare', `${SHARED}/prompts/${promptId}/compare?a=1&b=2`, () => see(page.getByTestId('compare-grid'))],
      ['evaluations', `${SUPPORT}/evaluations`, () => see(page.getByTestId('evaluations-table'))],
      ['evaluation', `${SUPPORT}/evaluations/${evalOld}`, () => see(page.getByTestId('evaluation-facts'))],
      [
        'evaluation-compare',
        `${SUPPORT}/evaluations/${evalOld}/compare/${evalNew}`,
        () => see(page.getByTestId('compare-headline')),
      ],
      ['key-models', SUPPORT, () => open(main.locator('tbody button'), dialog.locator('input'))],
      ['tenant-limits', `${ACME}/limits`, () => see(page.locator('#limit-rpm'))],
      ['project-limits', `${SUPPORT}/limits`, () => see(page.locator('#limit-rpm'))],
      ['key-limits', `${SUPPORT}/keys/${items[0].id}/limits`, () => see(page.locator('#limit-rpm'))],
      ['limits-conflict', `${SHARED}/limits`, conflict],
      ['usage', `${ACME}/usage`, () => see(page.locator('table.figures'))],
      ['members', `${ACME}/members`, () => see(page.locator('tbody tr'))],
      ['member-add', `${ACME}/members`, () => open(main.locator('.road button.main'), dialog.locator('input'))],
      ['request', `${ACME}/requests?id=${REQUEST}`, () => see(page.locator('.attempt'))],
      ['request-unknown', `${ACME}/requests?id=nothing`, () => see(page.locator('.note'))],
      ['audit', `${ACME}/audit`, () => see(page.locator('.event'))],
      ['platform-audit', '/audit', () => see(page.locator('.event'))],
      ['routing', '/routing/draft', () => see(page.locator('textarea'))],
      // The draft still has the model of the version that was rolled back, so there is something to publish.
      ['publish', '/routing/draft', () => open(main.locator('.road button.main'), dialog.locator('.changes'))],
      ['versions', '/routing/versions', () => see(page.locator('tbody tr'))],
      ['rollback', '/routing/versions', () => open(main.locator('tbody button'), dialog.locator('.changes'))],
    ];
    for (const language of ['English', 'Tiếng Việt']) {
      await page.setViewportSize({ width: 1280, height: 900 });
      if (await dialog.isVisible()) {
        await page.keyboard.press('Escape');
      }
      await page.getByRole('button', { name: language }).click();
      for (const [name, address, ready] of screens) {
        for (const width of [1280, 360]) {
          await page.setViewportSize({ width, height: 900 });
          await page.goto(address);
          await ready();
          await accessible(page);
          // Neither the page nor an open dialog scrolls sideways.
          const wider = await page.evaluate(() =>
            Math.max(...[document.documentElement, ...document.querySelectorAll('dialog[open]')].map((e) => e.scrollWidth - e.clientWidth)),
          );
          expect(wider, `${name} at ${width} is too wide`).toBe(0);
          await page.screenshot({
            path: info.outputPath(`${name}-${look}-${language === 'English' ? 'en' : 'vi'}-${width}.png`),
            fullPage: true,
          });
        }
      }
    }
  });
}
