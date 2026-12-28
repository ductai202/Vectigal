import { Component, computed, effect, inject, input, resource, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, ApiError, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { PagedList } from '../core/paged-list';
import { BudgetLane, share } from '../ui/budget-lane';
import { Dialog } from '../ui/dialog';
import { Problem } from '../ui/problem';

/** From this share on, the row warns. */
const NEARLY = 80;

@Component({
  selector: 'app-projects',
  imports: [BudgetLane, Dialog, Problem, RouterLink],
  template: `
    <div class="road full">
      <div class="row between">
        <h1>{{ t().projects.title }}</h1>
        @if (account.mayEdit()) {
          <button type="button" class="btn main" (click)="start()">{{ t().projects.create }}</button>
        }
      </div>
      @if (usage.hasValue()) {
        @let month = language.month(usage.value().month);
        @let budget = usage.value().monthly_budget_micro_usd;
        <p class="headline">
          <strong>{{ language.money(usage.value().total.cost_micro_usd) }}</strong>
          <span>{{
            budget === null ? t().projects.spent(month) : t().projects.spentOf(language.money(budget), month)
          }}</span>
        </p>
        @if (budget === null) {
          <p class="note" role="status">{{ t().projects.noTenantBudget }}</p>
        }
      }
      @if (list.state() === 'failed') {
        <app-problem [error]="list.error()" (again)="reload()" />
      } @else if (list.state() === 'loading') {
        <p role="status">{{ t().common.loading }}</p>
      } @else if (list.items().length === 0) {
        <div class="stack">
          <h2>{{ t().projects.emptyTitle }}</h2>
          <p>{{ t().projects.empty }}</p>
        </div>
      } @else {
        <div class="gates" role="table" [attr.aria-label]="t().projects.title">
          <div class="gate-row head" role="row">
            <span role="columnheader">{{ t().projects.project }}</span>
            <span role="columnheader">{{ t().projects.cost }}</span>
            <span role="columnheader">{{ t().projects.road }}</span>
            <span role="columnheader">{{ t().projects.gate }}</span>
          </div>
          @for (project of rows(); track project.id) {
            <div class="gate-row" role="row">
              <div role="cell">
                <a class="big" [routerLink]="['/tenants', tenant(), 'projects', project.id]">{{ project.name }}</a>
                <div class="mono">{{ project.id }}</div>
              </div>
              <div role="cell">
                <strong class="big">{{ language.money(project.cost_micro_usd) }}</strong>
                <div>
                  {{
                    project.monthly_budget_micro_usd === null
                      ? t().projects.noBudget
                      : t().projects.of(language.money(project.monthly_budget_micro_usd))
                  }}
                </div>
              </div>
              <app-budget-lane
                role="cell"
                [spent]="project.cost_micro_usd"
                [budget]="project.monthly_budget_micro_usd"
              />
              <div role="cell">
                @switch (project.gate) {
                  @case ('paused') {
                    <span class="tag">{{ t().projects.paused }}</span>
                  }
                  @case ('refusing') {
                    <span class="tag stop">{{ t().projects.refusing }}</span>
                  }
                  @case ('nearly') {
                    <span class="tag wait">{{ t().projects.nearly(project.percent) }}</span>
                  }
                  @default {
                    <strong class="open">{{ t().projects.open }}</strong>
                  }
                }
                <div>{{ t().projects.keys(project.active_keys) }}</div>
              </div>
            </div>
          }
        </div>
        @if (list.next()) {
          <button type="button" class="btn" (click)="list.more()">{{ t().common.more }}</button>
        }
        <p>{{ t().projects.utc }}</p>
      }
    </div>

    @if (creating()) {
      <app-dialog [title]="t().projects.createTitle" [locked]="working()" (closed)="creating.set(false)">
        <form class="stack" (submit)="create($event, name.value)">
          <label>
            {{ t().common.name }}
            <input
              #name
              maxlength="100"
              autocomplete="off"
              aria-describedby="project-hint project-problem"
              [attr.aria-invalid]="!!problem()"
            />
          </label>
          <p id="project-hint" class="quiet small">{{ t().projects.nameHint }}</p>
          <p id="project-problem" class="err" role="alert">{{ problem() }}</p>
          <div class="actions">
            <button type="button" class="btn" [disabled]="working()" (click)="creating.set(false)">
              {{ t().common.cancel }}
            </button>
            <button type="submit" class="btn main" [disabled]="working()">
              {{ working() ? t().common.working : t().projects.create }}
            </button>
          </div>
        </form>
      </app-dialog>
    }
  `,
})
export class ProjectsPage {
  readonly tenant = input.required<string>();

  private readonly api = inject(Api);
  private readonly router = inject(Router);
  protected readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;

  protected readonly list = new PagedList((cursor) =>
    this.api.get('/admin/v1/tenants/{tenant}/overview', { path: { tenant: this.tenant() }, query: { Cursor: cursor } }),
  );
  protected readonly usage = resource({
    params: () => this.tenant(),
    loader: ({ params: tenant }) => this.api.get('/admin/v1/tenants/{tenant}/usage', { path: { tenant } }),
  });
  /** A closed tenant closes every project, whatever is left of the project's own budget. */
  private readonly closed = computed(() => {
    const usage = this.usage.hasValue() ? this.usage.value() : null;
    const budget = usage?.monthly_budget_micro_usd;
    return this.account.tenant.hasValue() && this.account.tenant.value().status === 'disabled'
      ? 'paused'
      : usage && (budget == null || usage.total.cost_micro_usd >= budget)
        ? 'refusing'
        : null;
  });
  protected readonly rows = computed(() =>
    this.list.items().map((project) => {
      const { percent, state } = gate(project);
      return { ...project, percent, gate: this.closed() ?? state };
    }),
  );

  private generation = 0;
  protected readonly creating = signal(false);
  protected readonly working = signal(false);
  protected readonly problem = signal('');

  constructor() {
    effect(() => {
      this.account.tenantId.set(this.tenant());
      this.generation++;
      this.creating.set(false);
      this.working.set(false);
      this.problem.set('');
      void this.list.restart();
    });
  }

  protected reload() {
    void this.list.reload();
    this.usage.reload();
  }

  protected start() {
    this.problem.set('');
    this.creating.set(true);
  }

  protected async create(event: Event, name: string) {
    event.preventDefault();
    if (name.trim() !== name || name.length === 0) {
      this.problem.set(this.t().projects.badName);
      return;
    }
    const tenant = this.tenant();
    const gen = this.generation;
    this.problem.set('');
    this.working.set(true);
    try {
      const made = await this.api.post('/admin/v1/tenants/{tenant}/projects', { name }, { path: { tenant } });
      if (gen !== this.generation || this.tenant() !== tenant) {
        return;
      }
      this.creating.set(false);
      await this.router.navigate(['/tenants', tenant, 'projects', made.id]);
    } catch (error) {
      if (gen !== this.generation || this.tenant() !== tenant) {
        return;
      }
      const status = error instanceof ApiError ? error.status : -1;
      this.problem.set(
        status === 409
          ? this.t().projects.taken
          : status === 400
            ? this.t().projects.badName
            : this.language.problem(error),
      );
    } finally {
      if (gen === this.generation) {
        this.working.set(false);
      }
    }
  }
}

function gate(project: Schema['ProjectOverview']) {
  const budget = project.monthly_budget_micro_usd;
  const percent = budget === null ? 0 : share(project.cost_micro_usd, budget);
  const state =
    project.status === 'disabled' ? 'paused' : percent >= 100 ? 'refusing' : percent >= NEARLY ? 'nearly' : 'open';
  return { percent, state };
}
