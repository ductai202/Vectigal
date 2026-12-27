import { HttpErrorResponse } from '@angular/common/http';
import { computed, inject, Injectable, resource, signal } from '@angular/core';
import { Api, ApiError, Schema } from '../api/api';

type Role = Schema['OwnTenant']['role'] | 'platform';

/** Who is signed in, and the tenant that is open. */
@Injectable({ providedIn: 'root' })
export class Account {
  private readonly api = inject(Api);

  readonly me = signal<Schema['OwnAccount'] | null>(null);
  readonly state = signal<'loading' | 'signed-out' | 'ready' | 'failed'>('loading');
  readonly error = signal<unknown>(null);

  /** Taken from the address, so a link opens the right tenant. */
  readonly tenantId = signal<string | null>(null);
  readonly tenant = resource({
    params: () => (this.me() && this.tenantId()) || undefined,
    loader: ({ params: tenant }) => this.api.get('/admin/v1/tenants/{tenant}', { path: { tenant } }),
  });

  readonly role = computed<Role | undefined>(() => {
    const me = this.me();
    return me?.platform_administrator ? 'platform' : me?.tenants.find((t) => t.id === this.tenantId())?.role;
  });

  /** Only hides what the server would refuse. The server decides. */
  readonly mayEdit = computed(() => this.role() === 'platform' || this.role() === 'tenant_admin');

  isMe(issuer: string, subject: string): boolean {
    return issuer === this.me()?.issuer && subject === this.me()?.subject;
  }

  async load() {
    this.state.set('loading');
    try {
      this.me.set(await this.api.get('/admin/v1/me', { path: {} }));
      this.state.set('ready');
    } catch (error) {
      this.error.set(error);
      this.state.set(error instanceof ApiError && error.status === 401 ? 'signed-out' : 'failed');
      this.api.signedOut.set(false); // the whole page says it already
    }
  }

  async signOut() {
    try {
      await this.api.signOut();
    } catch (error) {
      if (!(error instanceof HttpErrorResponse && error.status === 401)) {
        this.error.set(error);
        this.state.set('failed'); // the session may still be open, so do not say that it is over
        return;
      }
    }
    location.assign('/');
  }

  /** After signing in again in another tab. It throws if there is still no session. */
  async resume() {
    const me = await this.api.get('/admin/v1/me', { path: {} });
    if (me.subject !== this.me()?.subject || me.issuer !== this.me()?.issuer) {
      location.assign('/'); // another person must not go on with this one's work
      return;
    }
    this.me.set(me);
    this.api.signedOut.set(false);
    this.tenant.reload(); // it may have failed while there was no session
  }
}
