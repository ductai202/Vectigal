import { Component, computed, effect, ElementRef, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { Api, ApiError } from './api/api';
import { Account } from './core/account';
import { Language } from './core/language';
import { NoAccess, SignIn } from './pages/entry';
import { Dialog } from './ui/dialog';
import { Preferences } from './ui/preferences';
import { Problem } from './ui/problem';

@Component({
  selector: 'app-root',
  imports: [Dialog, NoAccess, Preferences, Problem, RouterLink, RouterLinkActive, RouterOutlet, SignIn],
  template: `
    @switch (view()) {
      @case ('signed-out') {
        <app-sign-in />
      }
      @case ('no-access') {
        <app-no-access />
      }
      @case ('failed') {
        <main class="road center"><app-problem [error]="account.error()" (again)="account.load()" /></main>
      }
      @case ('ready') {
        <a class="skip" href="#content" (click)="skip($event)">{{ t().menu.skip }}</a>
        <div class="app" [class.platform]="account.tenantId() === null && account.role() === 'platform'">
          <header class="sign">
            <div>
              <div class="name">Vectigal</div>
              <button
                type="button"
                class="menu-button"
                aria-controls="menu"
                [attr.aria-expanded]="menu()"
                (click)="menu.set(!menu())"
              >
                {{ t().menu.open }}
              </button>
              <div id="menu" class="menu" [class.open]="menu()">
                @if (account.tenantId(); as tenant) {
                  <div class="who">
                    <b>{{ account.tenant.hasValue() ? account.tenant.value().name : tenant }}</b>
                    @if (account.role(); as role) {
                      {{ t().roles[role] }}
                    }
                  </div>
                }
                <nav [attr.aria-label]="t().menu.label">
                  @if (account.tenantId(); as tenant) {
                    @for (page of pages(); track page) {
                      <a
                        [routerLink]="['/tenants', tenant, page]"
                        routerLinkActive
                        [routerLinkActiveOptions]="{ exact: page === 'projects' && onProjectSubRoute() }"
                        ariaCurrentWhenActive="page"
                        >{{ t().menu[page] }}</a
                      >
                      @if (page === 'projects' && projectId(); as project) {
                        <a
                          [routerLink]="['/tenants', tenant, 'projects', project, 'prompts']"
                          routerLinkActive
                          ariaCurrentWhenActive="page"
                          >{{ t().menu.prompts }}</a
                        >
                        <a
                          [routerLink]="['/tenants', tenant, 'projects', project, 'evaluations']"
                          routerLinkActive
                          ariaCurrentWhenActive="page"
                          >{{ t().menu.evaluations }}</a
                        >
                      }
                    }
                  }
                  @if (many()) {
                    <a
                      routerLink="/tenants"
                      routerLinkActive
                      [routerLinkActiveOptions]="{ exact: true }"
                      ariaCurrentWhenActive="page"
                      >{{ t().menu.tenants }}</a
                    >
                  }
                  @if (account.tenantId() === null && account.role() === 'platform') {
                    <a routerLink="/providers" routerLinkActive ariaCurrentWhenActive="page">{{
                      t().menu.providers
                    }}</a>
                    <a routerLink="/routing/draft" routerLinkActive ariaCurrentWhenActive="page">{{
                      t().menu.routing
                    }}</a>
                    <a routerLink="/routing/versions" routerLinkActive ariaCurrentWhenActive="page">{{
                      t().menu.versions
                    }}</a>
                    <a routerLink="/audit" routerLinkActive ariaCurrentWhenActive="page">{{ t().menu.audit }}</a>
                  }
                </nav>
                <div class="foot">
                  <app-preferences />
                  <div>{{ account.me()!.name ?? account.me()!.subject }}</div>
                  <button type="button" class="link" (click)="account.signOut()">{{ t().menu.signOut }}</button>
                </div>
              </div>
            </div>
          </header>
          <main #content id="content" tabindex="-1"><router-outlet /></main>
        </div>
        @if (api.signedOut()) {
          <app-dialog [title]="t().sessionOver.title" [locked]="true">
            <p>{{ t().sessionOver.about }}</p>
            <p class="err" role="alert">{{ notYet() }}</p>
            <div class="actions">
              <a class="btn" href="/signin" target="_blank" rel="noopener">{{ t().sessionOver.open }}</a>
              <button type="button" class="btn main" (click)="resume()">{{ t().sessionOver.done }}</button>
            </div>
          </app-dialog>
        }
      }
      @default {
        <main class="road center">
          <p role="status">{{ t().common.loading }}</p>
        </main>
      }
    }
  `,
})
export class App {
  protected readonly api = inject(Api);
  protected readonly account = inject(Account);
  private readonly language = inject(Language);
  protected readonly t = this.language.texts;
  private readonly router = inject(Router);

  protected readonly menu = signal(false);
  protected readonly notYet = signal('');
  private readonly content = viewChild<ElementRef<HTMLElement>>('content');
  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects),
    ),
  );

  protected readonly many = computed(() => {
    const me = this.account.me();
    return !!me && (me.platform_administrator || me.tenants.length > 1);
  });
  /** Active project ID from the URL, so Prompts and Evaluations only appear in the sidebar inside a project route. */
  protected readonly projectId = computed(() => {
    const path = this.url()?.split('?')[0] ?? '';
    const match = /^\/tenants\/[^/]+\/projects\/([^/]+)/.exec(path);
    return match ? decodeURIComponent(match[1]) : null;
  });
  protected readonly onProjectSubRoute = computed(() =>
    /^\/tenants\/[^/]+\/projects\/[^/]+\/(prompts|evaluations)(\/|$)/.test(this.url()?.split('?')[0] ?? ''),
  );
  /** Only what the server lets this person read. */
  protected readonly pages = computed(() =>
    this.account.mayEdit()
      ? (['projects', 'usage', 'limits', 'members', 'requests', 'audit'] as const)
      : (['projects', 'usage', 'limits', 'requests'] as const),
  );
  protected readonly view = computed(() => {
    const me = this.account.me();
    // An open screen stays when its session ends, so "ready" does not look at the session.
    return this.account.state() === 'ready' && !me!.platform_administrator && me!.tenants.length === 0
      ? 'no-access'
      : this.account.state();
  });

  constructor() {
    void this.account.load();
    effect(() => {
      const [url, me] = [this.url(), this.account.me()];
      if (me && url?.split('?')[0] === '/') {
        const only = !me.platform_administrator && me.tenants.length === 1 ? [me.tenants[0].id, 'projects'] : [];
        void this.router.navigate(['/tenants', ...only], { replaceUrl: true });
      }
    });
    // A screen reader starts reading at the new screen, and not at the menu again.
    let opened = false;
    effect(() => {
      const [url, content] = [this.url(), this.content()];
      if (url && content) {
        this.menu.set(false);
        if (opened) {
          content.nativeElement.focus({ preventScroll: true });
          window.scrollTo(0, 0);
        }
        opened = true;
      }
    });
  }

  protected skip(event: Event) {
    event.preventDefault(); // the address belongs to the router
    this.content()?.nativeElement.focus();
  }

  protected async resume() {
    this.notYet.set('');
    try {
      await this.account.resume();
    } catch (error) {
      const still = error instanceof ApiError && error.status === 401;
      this.notYet.set(still ? this.t().sessionOver.notYet : this.language.problem(error));
    }
  }
}
