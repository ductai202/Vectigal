import { Component, computed, effect, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { PagedList } from '../core/paged-list';
import { Problem } from '../ui/problem';
import { TenantForm } from './tenant-form';

type Row = Omit<Schema['OwnTenant'], 'role'> &
  Partial<Pick<Schema['TenantView'], 'allowed_regions' | 'allowed_retention'>> & {
    role: Schema['OwnTenant']['role'] | 'platform';
  };

/** A platform administrator sees all tenants, and everybody else their own. */
@Component({
  selector: 'app-tenants',
  imports: [Problem, RouterLink, TenantForm],
  template: `
    <div class="road">
      <div class="row between">
        <h1>{{ t().tenants.title }}</h1>
        @if (platform()) {
          <button type="button" class="btn main" (click)="form.set({ tenant: null })">
            {{ t().tenantForm.create }}
          </button>
        }
      </div>
    </div>
    <div class="body">
      @if (list.state() === 'failed') {
        <app-problem [error]="list.error()" (again)="list.reload()" />
      } @else if (list.state() === 'loading') {
        <p role="status">{{ t().common.loading }}</p>
      } @else {
        <div class="card" tabindex="0" role="region" [attr.aria-label]="t().tenants.title">
          <table>
            <thead>
              <tr>
                <th scope="col">{{ t().tenants.tenant }}</th>
                <th scope="col">{{ platform() ? t().tenantForm.rules : t().tenants.role }}</th>
                <th scope="col">{{ t().common.status }}</th>
                @if (platform()) {
                  <th scope="col">{{ t().common.action }}</th>
                }
              </tr>
            </thead>
            <tbody>
              @for (tenant of list.items(); track tenant.id) {
                <tr>
                  <th scope="row">
                    <a [routerLink]="['/tenants', tenant.id, 'projects']">{{ tenant.name }}</a>
                    <div class="mono quiet">{{ tenant.id }}</div>
                  </th>
                  <td>{{ rules(tenant) }}</td>
                  <td>
                    <span class="tag" [class.go]="tenant.status === 'active'">{{ t().tenants[tenant.status] }}</span>
                  </td>
                  @if (platform()) {
                    <td>
                      <button
                        type="button"
                        class="btn"
                        [attr.aria-label]="t().edit.tenant + ' ' + tenant.name"
                        (click)="form.set({ tenant: tenant.id })"
                      >
                        {{ t().tenants.edit }}
                      </button>
                    </td>
                  }
                </tr>
              } @empty {
                <tr>
                  <td colspan="4">{{ t().tenants.empty }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        @if (list.next()) {
          <button type="button" class="btn" (click)="list.more()">{{ t().common.more }}</button>
        }
      }
    </div>
    @if (form(); as open) {
      <app-tenant-form [tenant]="open.tenant" (created)="openLimits($event.id)" (closed)="stop()" />
    }
  `,
})
export class TenantsPage {
  private readonly api = inject(Api);
  private readonly account = inject(Account);
  protected readonly t = inject(Language).texts;
  private readonly router = inject(Router);
  protected readonly form = signal<{ tenant: string | null } | null>(null);
  protected readonly platform = computed(() => this.account.me()?.platform_administrator ?? false);

  protected readonly list = new PagedList<Row>(async (cursor) => {
    if (!this.platform()) {
      return { items: this.account.me()!.tenants, next_cursor: null };
    }
    const page = await this.api.get('/admin/v1/tenants', { path: {}, query: { Cursor: cursor } });
    return {
      items: page.items.map((t) => ({
        id: t.id,
        name: t.name,
        status: t.status,
        role: 'platform' as const,
        allowed_regions: t.allowed_regions,
        allowed_retention: t.allowed_retention,
      })),
      next_cursor: page.next_cursor,
    };
  });

  constructor() {
    this.account.tenantId.set(null);
    effect(() => {
      if (this.account.me()) {
        void this.list.reload();
      }
    });
  }

  protected rules(tenant: Row): string {
    if (!tenant.allowed_regions || !tenant.allowed_retention) {
      return this.t().roles[tenant.role];
    }
    const retention = tenant.allowed_retention
      .map((r) => (r === 'zero' ? this.t().tenantForm.zero : this.t().tenantForm.days))
      .join(', ');
    return `${tenant.allowed_regions.join(', ')} · ${retention}`;
  }

  protected stop() {
    this.form.set(null);
    void this.list.reload();
  }

  /** Without a budget the gateway refuses the new tenant, so this is the next step. */
  protected openLimits(tenant: string) {
    void this.router.navigate(['/tenants', tenant, 'limits']);
  }
}
