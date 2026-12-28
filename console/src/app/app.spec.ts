import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { me, Screen, TENANT } from '../testing';
import { App } from './app';
import { Api } from './api/api';

describe('App', () => {
  it('asks a stranger to sign in, and comes back to the same screen', async () => {
    const screen = await Screen.open(App);
    await TestBed.inject(Router).navigateByUrl('/tenants/ten_1/projects');
    await screen.answer('/me', null, 401);
    const link = screen.button('Sign in with your company account') as unknown as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/signin?return=%2Ftenants%2Ften_1%2Fprojects');
  });

  it('keeps the return address when a lazy route is still loading at sign-in', async () => {
    const screen = await Screen.open(App);
    const pending = TestBed.inject(Router).navigateByUrl('/tenants/ten_1/projects/prj_1/prompts');
    await screen.answer('/me', null, 401);
    await pending;
    const link = screen.button('Sign in with your company account') as unknown as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/signin?return=%2Ftenants%2Ften_1%2Fprojects%2Fprj_1%2Fprompts');
  });

  it('shows a person without a tenant what to send to an administrator', async () => {
    const screen = await Screen.open(App);
    await screen.answer('/me', me(null));
    expect(screen.text).toContain('You have no access yet');
    expect(screen.text).toContain('lan');
  });

  it('sends the header that a foreign page cannot send', async () => {
    const screen = await Screen.open(App);
    const request = await screen.answer('/me', me(null));
    expect(request.headers.get('X-Tollgate-Console')).toBe('1');
  });

  it('opens the only tenant at once', async () => {
    const screen = await Screen.open(App);
    await TestBed.inject(Router).navigateByUrl('/');
    await screen.answer('/me', me('tenant_viewer'));
    await screen.answer('/tenants/ten_1', TENANT);
    expect(TestBed.inject(Router).url).toBe('/tenants/ten_1/projects');
    expect(screen.text).toContain('Viewer');
  });

  it('keeps the screen when the session ends, and goes on after signing in again', async () => {
    const screen = await Screen.open(App);
    await TestBed.inject(Router).navigateByUrl('/');
    await screen.answer('/me', me('tenant_admin'));
    await screen.answer('/tenants/ten_1', TENANT);
    const call = TestBed.inject(Api)
      .get('/admin/v1/tenants/{tenant}/limits', { path: { tenant: 'ten_1' } })
      .catch((e: { status: number }) => e.status);
    await screen.answer('/tenants/ten_1/limits', null, 401);
    expect(await call).toBe(401);
    expect(screen.text).toContain('Your session has ended');
    expect(screen.text).toContain('Acme Health');

    await screen.press('I have signed in again');
    await screen.answer('/me', null, 503);
    expect(screen.text).not.toContain('You are not signed in yet');
    expect(screen.text).toContain('The server is not available for a moment');
    await screen.press('I have signed in again');
    await screen.answer('/me', null, 401);
    expect(screen.text).toContain('You are not signed in yet');
    await screen.press('I have signed in again');
    await screen.answer('/me', me('tenant_admin'));
    await screen.answer('/tenants/ten_1', TENANT); // it may have failed because the session was over
    expect(screen.text).not.toContain('Your session has ended');
  });

  it('changes the language without loading the page again', async () => {
    const screen = await Screen.open(App);
    await screen.answer('/me', me(null));
    await screen.press('Tiếng Việt');
    expect(screen.text).toContain('Bạn chưa có quyền truy cập');
  });

  it('keeps the top-level viewer menu unchanged on tenant projects and adds Prompts and Evaluations inside a project route', async () => {
    const screen = await Screen.open(App);
    await TestBed.inject(Router).navigateByUrl('/tenants/ten_1/projects');
    await screen.answer('/me', me('tenant_viewer'));
    await screen.answer('/tenants/ten_1', TENANT);
    const navTexts = () => [...document.querySelectorAll('nav a')].map((a) => a.textContent!.trim());
    expect(navTexts()).toEqual(['Projects', 'Usage', 'Tenant limits', 'Request lookup']);

    await TestBed.inject(Router).navigateByUrl('/tenants/ten_1/projects/prj_1');
    await screen.settle();
    expect(navTexts()).toEqual(['Projects', 'Prompts', 'Evaluations', 'Usage', 'Tenant limits', 'Request lookup']);
  });
});
