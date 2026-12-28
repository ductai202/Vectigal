import { Component, computed, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { CopyButton } from '../ui/copy-button';
import { Preferences } from '../ui/preferences';

@Component({
  selector: 'app-sign-in',
  imports: [Preferences],
  template: `
    <main class="road center">
      <div class="big-sign">
        <h1>Tollgate AI</h1>
        <p>{{ t().signIn.about }}</p>
        @if (problem(); as text) {
          <p class="note" role="alert">{{ text }}</p>
        }
        <a class="btn" [href]="address">{{ t().signIn.button }}</a>
        <app-preferences />
      </div>
    </main>
  `,
})
export class SignIn {
  protected readonly t = inject(Language).texts;
  private readonly router = inject(Router);
  // The browser goes to the identity provider, so this is a real address and not a route.
  private readonly target =
    this.router.currentNavigation()?.extractedUrl.toString() ||
    (this.router.url !== '/' ? this.router.url : location.pathname + location.search);
  protected readonly address = '/signin?return=' + encodeURIComponent(this.target.startsWith('/?') ? '/' : this.target);
  private readonly result = this.router.parseUrl(this.target).queryParams['signin'];
  protected readonly problem = computed(() =>
    this.result === 'failed'
      ? this.t().signIn.failed
      : this.result === 'unavailable'
        ? this.t().signIn.unavailable
        : null,
  );
}

@Component({
  selector: 'app-no-access',
  imports: [CopyButton, Preferences],
  template: `
    <main class="road center">
      <div class="big-sign">
        <h1>{{ t().noAccess.title }}</h1>
        <p>{{ t().noAccess.about(me().name ?? me().subject) }}</p>
        <p class="mono plate">{{ me().subject }}</p>
        <div class="row">
          <app-copy [value]="me().subject" [label]="t().noAccess.copy" />
          <button type="button" class="btn" (click)="account.signOut()">{{ t().menu.signOut }}</button>
        </div>
        <app-preferences />
      </div>
    </main>
  `,
})
export class NoAccess {
  protected readonly t = inject(Language).texts;
  protected readonly account = inject(Account);
  protected readonly me = computed(() => this.account.me()!);
}
