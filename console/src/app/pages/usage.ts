import { Component, computed, effect, inject, input, resource, signal } from '@angular/core';
import { Api } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { findItem } from '../core/paged-list';
import { Problem } from '../ui/problem';

const GROUPS = ['project', 'api_key', 'alias', 'deployment', 'prompt', 'prompt_version'] as const;
type Group = (typeof GROUPS)[number];

/** What a tenant spent in one month. */
@Component({
  selector: 'app-usage',
  imports: [Problem],
  template: `
    <div class="road">
      <h1>{{ t().usage.title }}</h1>
      @if (days.error(); as error) {
        <app-problem [error]="error" (again)="days.reload()" />
      } @else {
        <p class="headline">
          <strong>{{ days.hasValue() ? language.money(days.value().total.cost_micro_usd) : '…' }}</strong>
          <span>{{
            month() === now ? t().usage.soFar(language.month(month())) : t().usage.during(language.month(month()))
          }}</span>
        </p>
      }
      <div>
        <label for="usage-month">{{ t().usage.month }}</label>
        <select id="usage-month" (change)="month.set(value($event))">
          @for (m of months; track m) {
            <option [value]="m" [selected]="m === month()">{{ language.month(m) }} {{ m.slice(0, 4) }}</option>
          }
        </select>
      </div>
      @if (days.hasValue()) {
        <div>
          <div class="bars" role="img" [attr.aria-label]="perDay()">
            @for (bar of bars(); track bar.day) {
              <div class="bar" [class.today]="bar.today" [title]="bar.label">
                @if (bar.highest) {
                  <span class="bar-value">{{ language.money(bar.cost) }}</span>
                }
                <div class="bar-space"><div class="bar-fill" [style.height.%]="bar.height"></div></div>
                <span class="bar-day">{{ bar.name }}</span>
              </div>
            }
          </div>
          <p>{{ perDay() }}</p>
        </div>
      }
    </div>
    <div class="body">
      <div>
        <h2>{{ t().usage.sure }}</h2>
        <p class="quiet">{{ t().usage.sureAbout }}</p>
      </div>
      <div>
        <label for="usage-group">{{ t().usage.by }}</label>
        <select id="usage-group" (change)="group.set(asGroup(value($event)))">
          @for (g of groups; track g) {
            <option [value]="g" [selected]="g === group()">{{ t().usage.groups[g] }}</option>
          }
        </select>
      </div>
      @if (parts.error(); as error) {
        <app-problem [error]="error" (again)="parts.reload()" />
      } @else if (!parts.hasValue()) {
        <p role="status">{{ t().common.loading }}</p>
      } @else if (parts.value().groups.length === 0) {
        <p>{{ t().usage.empty }}</p>
      } @else {
        <div class="card" tabindex="0" role="region" [attr.aria-label]="t().usage.sure">
          <table class="figures">
            <thead>
              <tr>
                <th scope="col">{{ t().usage.groups[group()] }}</th>
                <th scope="col">{{ t().usage.requests }}</th>
                <th scope="col">{{ t().usage.attempts }}</th>
                <th scope="col">{{ t().usage.input }}</th>
                <th scope="col">{{ t().usage.output }}</th>
                <th scope="col">{{ t().usage.estimated }}</th>
                <th scope="col">{{ t().usage.uncertain }}</th>
                <th scope="col">{{ t().usage.total }}</th>
              </tr>
            </thead>
            <tbody>
              @for (row of rows(); track row.key) {
                <tr [class.sum]="row.sum">
                  <th scope="row">
                    <strong>{{ row.name }}</strong>
                    @if (row.name !== row.key && !row.sum) {
                      <div class="mono quiet">{{ row.key }}</div>
                    }
                  </th>
                  <td>{{ language.number(row.requests) }}</td>
                  <td>{{ language.number(row.attempts) }}</td>
                  <td>{{ language.number(row.input_tokens) }}</td>
                  <td>{{ language.number(row.output_tokens) }}</td>
                  <td>{{ language.money(row.estimated_cost_micro_usd) }}</td>
                  <td>{{ language.money(row.uncertain_cost_micro_usd) }}</td>
                  <td>
                    <strong>{{ language.money(row.cost_micro_usd) }}</strong>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
      @if (days.hasValue() && days.value().groups.length > 0) {
        <details>
          <summary>{{ t().usage.dayTable }}</summary>
          <table class="figures">
            <thead>
              <tr>
                <th scope="col">{{ t().usage.day }}</th>
                <th scope="col">{{ t().usage.requests }}</th>
                <th scope="col">{{ t().usage.total }}</th>
              </tr>
            </thead>
            <tbody>
              @for (day of days.value().groups; track day.key) {
                <tr>
                  <th scope="row">{{ language.date(day.key) }}</th>
                  <td>{{ language.number(day.requests) }}</td>
                  <td>{{ language.money(day.cost_micro_usd) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </details>
      }
    </div>
  `,
})
export class UsagePage {
  readonly tenant = input.required<string>();

  private readonly api = inject(Api);
  private readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;

  protected readonly months = lastMonths(12);
  protected readonly now = this.months[0];
  protected readonly month = signal(this.now);
  protected readonly perDay = computed(() =>
    this.month() === this.now ? this.t().usage.perDay : this.t().usage.perDayPast,
  );
  protected readonly groups = GROUPS;
  protected readonly group = signal<Group>('project');

  protected readonly days = resource({
    params: () => ({ tenant: this.tenant(), month: this.month() }),
    loader: ({ params: { tenant, month } }) => this.report(tenant, month, 'day'),
  });
  protected readonly parts = resource({
    params: () => ({ tenant: this.tenant(), month: this.month(), group: this.group() }),
    loader: async ({ params: { tenant, month, group } }) => ({ ...(await this.report(tenant, month, group)), group }),
  });
  /** The report has only IDs. Without the names it is still right, so an error here is not shown. */
  private readonly names = resource({
    params: () => (this.group() === 'project' ? this.tenant() : undefined),
    loader: async ({ params: tenant }) => {
      const names = new Map<string, string>();
      await findItem(
        (cursor) =>
          this.api.get('/admin/v1/tenants/{tenant}/projects', { path: { tenant }, query: { Cursor: cursor } }),
        (project) => {
          names.set(project.id, project.name);
          return false;
        },
      );
      return names;
    },
  });

  protected readonly rows = computed(() => {
    const report = this.parts.value()!;
    const names = report.group === 'project' && this.names.hasValue() ? this.names.value() : null;
    return [
      ...report.groups.map((g) => ({ ...g, name: names?.get(g.key) ?? g.key, sum: false })),
      { ...report.total, key: '', name: this.t().usage.total, sum: true },
    ];
  });

  protected readonly bars = computed(() => {
    const report = this.days.value()!;
    const costs = new Map(report.groups.map((g) => [g.key, g.cost_micro_usd]));
    // A request at the end of the month can end on the first day of the next one.
    const all = [...new Set([...daysOf(report.month), ...costs.keys()])].sort();
    const highest = Math.max(...all.map((d) => costs.get(d) ?? 0));
    const top = all.find((d) => costs.get(d) === highest);
    const today = new Date().toISOString().slice(0, 10);
    return all.map((day) => {
      const cost = costs.get(day) ?? 0;
      const number = Number(day.slice(8));
      return {
        day,
        cost,
        today: day === today,
        highest: highest > 0 && day === top,
        height: highest > 0 ? Math.max(0, (cost / highest) * 100) : 0,
        name: number % 7 === 1 ? String(number) : '',
        label: `${this.language.date(day)}: ${this.language.money(cost)}`,
      };
    });
  });

  constructor() {
    effect(() => this.account.tenantId.set(this.tenant()));
  }

  protected value = (event: Event) => (event.target as HTMLSelectElement).value;
  protected asGroup = (value: string) => value as Group;

  private report(tenant: string, month: string, group: string) {
    return this.api.get('/admin/v1/tenants/{tenant}/usage', { path: { tenant }, query: { month, group_by: group } });
  }
}

/** This month and the ones before it, in UTC as budgets are. */
function lastMonths(count: number): string[] {
  const now = new Date();
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7).replace('-', ''),
  );
}

function daysOf(month: string): string[] {
  const [year, number] = [Number(month.slice(0, 4)), Number(month.slice(4))];
  const count = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.UTC(year, number - 1, i + 1)).toISOString().slice(0, 10),
  );
}
