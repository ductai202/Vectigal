import { Component, computed, effect, inject, input } from '@angular/core';
import { Api, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { PagedList } from '../core/paged-list';
import { ChangeList, differences } from '../ui/change-list';
import { Problem } from '../ui/problem';

type Event = Schema['AuditEventView'];

/** Who changed what: in one tenant, or in what belongs to no tenant. */
@Component({
  selector: 'app-audit',
  imports: [ChangeList, Problem],
  template: `
    <div class="road">
      <div>
        <h1>{{ t().audit.title }}</h1>
        <p>{{ t().audit.about }}</p>
      </div>
    </div>
    <div class="body">
      @if (list.state() === 'failed') {
        <app-problem [error]="list.error()" (again)="list.reload()" />
      } @else if (list.state() === 'loading') {
        <p role="status">{{ t().common.loading }}</p>
      } @else {
        @for (day of days(); track day.name) {
          <section class="stack wide">
            <h2>{{ day.name }}</h2>
            <div class="card">
              @for (event of day.events; track event.id) {
                <article class="event">
                  <time [attr.datetime]="event.occurred_at">{{ language.time(event.occurred_at) }}</time>
                  <div class="grow">
                    <p>
                      @if (account.isMe(event.actor_issuer, event.actor_subject)) {
                        <strong>{{ t().members.you }}</strong>
                      } @else {
                        <strong class="mono" [title]="event.actor_issuer">{{ event.actor_subject }}</strong>
                      }
                      {{ t().audit.actions[event.action] ?? event.action }}
                      <span class="mono">{{ event.target }}</span>
                    </p>
                    @if (event.count > 6) {
                      <details>
                        <summary>{{ t().routing.updated }}: {{ language.number(event.count) }}</summary>
                        <app-change-list [from]="event.from" [to]="event.to" />
                      </details>
                    } @else {
                      <app-change-list [from]="event.from" [to]="event.to" />
                    }
                    @if (event.trace_id) {
                      <p class="quiet small">
                        {{ t().audit.trace }} <span class="mono">{{ event.trace_id }}</span>
                      </p>
                    }
                  </div>
                </article>
              }
            </div>
          </section>
        } @empty {
          <p>{{ t().audit.empty }}</p>
        }
        @if (list.next()) {
          <button type="button" class="btn" (click)="list.more()">{{ t().common.more }}</button>
        }
      }
    </div>
  `,
})
export class AuditPage {
  readonly tenant = input<string>();

  private readonly api = inject(Api);
  protected readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;

  protected readonly list = new PagedList<Event>((cursor) => {
    const tenant = this.tenant();
    const query = { Cursor: cursor };
    return tenant
      ? this.api.get('/admin/v1/tenants/{tenant}/audit-events', { path: { tenant }, query })
      : this.api.get('/admin/v1/audit-events', { path: {}, query });
  });
  protected readonly days = computed(() => {
    const days: { name: string; events: (Event & Sides)[] }[] = [];
    for (const event of this.list.items()) {
      const name = this.language.day(event.occurred_at);
      if (days.at(-1)?.name !== name) {
        days.push({ name, events: [] });
      }
      days.at(-1)!.events.push({ ...event, ...sides(event.changes) });
    }
    return days;
  });

  constructor() {
    effect(() => {
      this.account.tenantId.set(this.tenant() ?? null);
      void this.list.restart();
    });
  }
}

interface Sides {
  from: unknown;
  to: unknown;
  count: number;
}

/** An event has { field: { from, to } }, and the list of changes wants all of before and all of after. */
function sides(changes: unknown): Sides {
  const fields = Object.entries((changes ?? {}) as Record<string, { from?: unknown; to?: unknown }>);
  const from = Object.fromEntries(fields.map(([name, change]) => [name, change?.from]));
  const to = Object.fromEntries(fields.map(([name, change]) => [name, change?.to]));
  return { from, to, count: differences(from, to).length };
}
