import { Component, computed, effect, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { PagedList } from '../core/paged-list';
import { Problem } from '../ui/problem';

type Row = Omit<Schema['OwnTenant'], 'role'> & { role: Schema['OwnTenant']['role'] | 'platform' };

/** A platform administrator sees all tenants, and everybody else their own. */
@Component({
  selector: 'app-tenants',
  imports: [RouterLink, Problem],
  template: `
    <div class="road">
      <h1>{{ t().tenants.title }}</h1>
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
                <th scope="col">{{ t().tenants.role }}</th>
                <th scope="col">{{ t().common.status }}</th>
              </tr>
            </thead>
            <tbody>
              @for (tenant of list.items(); track tenant.id) {
                <tr>
                  <th scope="row">
                    <a [routerLink]="['/tenants', tenant.id, 'projects']">{{ tenant.name }}</a>
                    <div class="mono quiet">{{ tenant.id }}</div>
                  </th>
                  <td>{{ t().roles[tenant.role] }}</td>
                  <td>
                    <span class="tag" [class.go]="tenant.status === 'active'">{{ t().tenants[tenant.status] }}</span>
                  </td>
                </tr>
              } @empty {
                <tr>
                  <td colspan="3">{{ t().tenants.empty }}</td>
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
  `,
})
export class TenantsPage {
  private readonly api = inject(Api);
  private readonly account = inject(Account);
  protected readonly t = inject(Language).texts;
  private readonly platform = computed(() => this.account.me()?.platform_administrator ?? false);

  protected readonly list = new PagedList<Row>(async (cursor) => {
    if (!this.platform()) {
      return { items: this.account.me()!.tenants, next_cursor: null };
    }
    const page = await this.api.get('/admin/v1/tenants', { path: {}, query: { Cursor: cursor } });
    return {
      items: page.items.map((t) => ({ id: t.id, name: t.name, status: t.status, role: 'platform' as const })),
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
}
