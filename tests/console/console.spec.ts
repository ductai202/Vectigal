import AxeBuilder from '@axe-core/playwright';
import { expect, Page, test as base } from '@playwright/test';

const { ACME, SUPPORT, NORTHWIND, SECRET_PROJECT, CONSOLE_PASSWORD } = process.env as Record<string, string>;
const API = '**/admin/v1';

// Every test fails if the browser refused something or a script broke, also if the screen looks right.
const test = base.extend<{ quiet: string[] }>({
  quiet: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on('pageerror', (error) => problems.push(error.message));
      page.on('console', (message) => {
        // The browser itself writes a line for each answer that is an error.
        if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
          problems.push(message.text());
        }
      });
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
  const refused = await page.request.post(`/admin/v1${SUPPORT}/keys`, { headers: { 'X-Tollgate-Console': '1' }, data: { name: 'Mine' } });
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
  expect(cookie).toMatchObject({ name: '__Host-tollgate', httpOnly: true, secure: true, sameSite: 'Strict', path: '/', expires: -1 });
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
  await expect(page.getByRole('button', { name: 'Issue key' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Issue key' })).toBeFocused();
});

for (const look of ['light', 'dark'] as const) {
  test(`every screen can be read in the ${look} look, in both languages, and on a phone`, async ({ page }, info) => {
    test.slow();
    await page.emulateMedia({ colorScheme: look });
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Sign in with your company account' })).toBeVisible();
    await accessible(page);
    await signIn(page, 'admin@tollgate.example');
    await expect(page.getByRole('heading', { name: 'Tenants' })).toBeVisible();

    const screens: [string, string, () => Promise<void>][] = [
      ['tenants', '/tenants', () => expect(page.getByRole('link', { name: 'Northwind' })).toBeVisible()],
      ['projects', `${ACME}/projects`, () => expect(page.locator('.tag.stop')).toHaveCount(1)],
      ['no-budget', `${NORTHWIND}/projects`, () => expect(page.locator('.note')).toBeVisible()],
      ['project', SUPPORT, () => expect(page.getByRole('row')).not.toHaveCount(0)],
    ];
    for (const language of ['English', 'Tiếng Việt']) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.getByRole('button', { name: language }).click();
      for (const [name, address, ready] of screens) {
        for (const width of [1280, 360]) {
          await page.setViewportSize({ width, height: 900 });
          await page.goto(address);
          await ready();
          await accessible(page);
          const wider = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(wider, `${name} at ${width} is too wide`).toBe(0);
          await page.screenshot({ path: info.outputPath(`${name}-${look}-${language === 'English' ? 'en' : 'vi'}-${width}.png`), fullPage: true });
        }
      }
    }
  });
}
