import { Component, computed, effect, inject, input, resource, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, ApiError, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { PagedList } from '../core/paged-list';
import { BudgetLane } from '../ui/budget-lane';
import { Dialog } from '../ui/dialog';
import { Problem } from '../ui/problem';
import { keyState } from './key-state';
import { EditKey, EditProject } from './edit';
import { IssueKey, keyProblem, KeyReady } from './keys';

const COLORS = { active: 'go', replaced: 'warn', expired: '', revoked: '' };

@Component({
  selector: 'app-project',
  host: { '(window:beforeunload)': 'leaving($event)' },
  imports: [BudgetLane, Dialog, EditKey, EditProject, IssueKey, KeyReady, Problem, RouterLink],
  template: `
    @if (overview.error(); as error) {
      <div class="road"><app-problem [error]="error" (again)="overview.reload()" /></div>
    } @else if (!overview.hasValue()) {
      <div class="road">
        <p role="status">{{ t().common.loading }}</p>
      </div>
    } @else {
      @let data = overview.value();
      <div class="road">
        <div class="row between">
          <div class="grow">
            <a class="back" [routerLink]="['/tenants', tenant(), 'projects']">{{ t().projects.title }}</a>
            <h1>{{ data.project.name }}</h1>
          </div>
          <div class="row tight">
            @if (data.project.status === 'disabled') {
              <span class="tag">{{ t().projects.paused }}</span>
            }
            <a class="btn" [routerLink]="['/tenants', tenant(), 'projects', project(), 'prompts']">{{
              t().prompts.link
            }}</a>
            <a
              class="btn"
              data-testid="project-evaluations"
              [routerLink]="['/tenants', tenant(), 'projects', project(), 'evaluations']"
              >{{ t().evaluations.link }}</a
            >
            <a class="btn" [routerLink]="['/tenants', tenant(), 'projects', project(), 'limits']">{{
              t().limits.link
            }}</a>
            @if (account.mayEdit()) {
              <button type="button" class="btn" (click)="editing.set(true)">{{ t().edit.project }}</button>
              <button type="button" class="btn main" (click)="startIssuing()">{{ t().keys.issue }}</button>
            }
          </div>
        </div>
        <p class="headline">
          <strong>{{ language.money(data.cost) }}</strong>
          <span>{{ data.budget === null ? t().projects.noBudget : t().projects.of(language.money(data.budget)) }}</span>
        </p>
        <app-budget-lane class="tall" [spent]="data.cost" [budget]="data.budget" />
        <dl class="facts">
          <div>
            <dt>
              {{
                data.limits.burst == null
                  ? t().project.limits.rpm
                  : t().project.burst(language.number(data.limits.burst))
              }}
            </dt>
            <dd>{{ limit(data.limits.rpm) }}</dd>
          </div>
          <div>
            <dt>{{ t().project.limits.tpm }}</dt>
            <dd>{{ limit(data.limits.tpm) }}</dd>
          </div>
          <div>
            <dt>{{ t().project.limits.concurrency }}</dt>
            <dd>{{ limit(data.limits.concurrency) }}</dd>
          </div>
        </dl>
      </div>
      <div class="body">
        <div>
          <h2>{{ t().keys.title }}</h2>
          <p class="quiet">{{ t().keys.about }}</p>
        </div>
        @if (keys.state() === 'failed') {
          <app-problem [error]="keys.error()" (again)="keys.reload()" />
        } @else if (keys.state() === 'loading') {
          <p role="status">{{ t().common.loading }}</p>
        } @else if (keys.items().length === 0) {
          <p>{{ t().keys.empty }}</p>
        } @else {
          <div class="card" tabindex="0" role="region" [attr.aria-label]="t().keys.title">
            <table>
              <thead>
                <tr>
                  <th scope="col">{{ t().keys.key }}</th>
                  <th scope="col">{{ t().keys.models }}</th>
                  <th scope="col">{{ t().keys.expires }}</th>
                  <th scope="col">{{ t().common.status }}</th>
                  <th scope="col">{{ t().common.action }}</th>
                </tr>
              </thead>
              <tbody>
                @for (key of rows(); track key.id) {
                  <tr>
                    <th scope="row">
                      <strong>{{ key.name }}</strong>
                      <div class="mono quiet">{{ key.id }}</div>
                    </th>
                    <td class="mono">
                      @for (alias of key.aliases; track alias) {
                        <div>{{ alias }}</div>
                      } @empty {
                        {{ t().keys.noModels }}
                      }
                    </td>
                    <td class="nowrap">{{ language.date(key.expires_at) }}</td>
                    <td>
                      <span class="tag" [class]="color(key.state)">{{ t().keys[key.state] }}</span>
                    </td>
                    <td>
                      <div class="row tight">
                        <a
                          class="btn"
                          [attr.aria-label]="t().limits.linkOf(key.name)"
                          [routerLink]="['/tenants', tenant(), 'projects', project(), 'keys', key.id, 'limits']"
                          >{{ t().limits.link }}</a
                        >
                        @if (account.mayEdit()) {
                          @if (key.state === 'active' || key.state === 'replaced') {
                            <button
                              type="button"
                              class="btn"
                              [attr.aria-label]="t().edit.modelsOf(key.name)"
                              (click)="startChanging(key)"
                            >
                              {{ t().edit.models }}
                            </button>
                          }
                          @if (key.state === 'active') {
                            <button
                              type="button"
                              class="btn"
                              [attr.aria-label]="t().keys.replaceOf(key.name)"
                              (click)="ask('replace', key)"
                            >
                              {{ t().keys.replace }}
                            </button>
                          }
                          @if (key.state === 'active' || key.state === 'replaced' || key.state === 'expired') {
                            <button
                              type="button"
                              class="btn"
                              [attr.aria-label]="t().keys.revokeOf(key.name)"
                              (click)="ask('revoke', key)"
                            >
                              {{ t().keys.revoke }}
                            </button>
                          }
                        }
                      </div>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          @if (keys.next()) {
            <button type="button" class="btn" (click)="keys.more()">{{ t().common.more }}</button>
          }
        }
      </div>

      @if (issuing()) {
        <app-issue-key
          [tenant]="tenant()"
          [project]="project()"
          [projectName]="data.project.name"
          [aliases]="account.tenant.hasValue() ? account.tenant.value().allowed_aliases : null"
          [failed]="account.tenant.error()"
          (again)="account.tenant.reload()"
          (issued)="show($event)"
          (closed)="stopIssuing()"
        />
      }
      @if (editing()) {
        <app-edit-project [tenant]="tenant()" [project]="project()" (closed)="stopEditing()" />
      }
      @if (changing(); as key) {
        <app-edit-key
          [tenant]="tenant()"
          [project]="project()"
          [key]="key"
          [aliases]="account.tenant.hasValue() ? account.tenant.value().allowed_aliases : null"
          [failed]="account.tenant.error()"
          (again)="account.tenant.reload()"
          (closed)="stopChanging()"
        />
      }
      @if (issued(); as key) {
        <app-key-ready [issued]="key" [project]="data.project.name" (closed)="issued.set(null)" />
      }
    }

    @if (question(); as q) {
      @let revoke = q.kind === 'revoke';
      <app-dialog
        [title]="revoke ? t().keys.revokeTitle(q.key.name) : t().keys.replaceTitle(q.key.name)"
        [locked]="working()"
        (closed)="stopAsking()"
      >
        <p>{{ revoke ? t().keys.revokeAbout : t().keys.replaceAbout }}</p>
        <p class="mono">{{ q.key.id }}</p>
        <p class="err" role="alert">{{ problem() }}</p>
        <div class="actions">
          <button type="button" class="btn" [disabled]="working()" (click)="stopAsking()">
            {{ t().common.cancel }}
          </button>
          <button
            type="button"
            class="btn"
            [class.stop]="revoke"
            [class.main]="!revoke"
            [disabled]="working()"
            (click)="answer()"
          >
            {{ working() ? t().common.working : revoke ? t().keys.revokeButton : t().keys.replaceButton }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class ProjectPage {
  readonly tenant = input.required<string>();
  readonly project = input.required<string>();

  private readonly api = inject(Api);
  protected readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;

  protected readonly overview = resource({
    params: () => ({ tenant: this.tenant(), project: this.project() }),
    loader: async ({ params: path }) => {
      const [project, limits, usage] = await Promise.all([
        this.api.get('/admin/v1/tenants/{tenant}/projects/{project}', { path }),
        this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/limits', { path }),
        this.api.get('/admin/v1/tenants/{tenant}/usage', { path, query: { group_by: 'project' } }),
      ]);
      const cost = usage.groups.find((g) => g.key === path.project)?.cost_micro_usd ?? 0;
      return { project, limits, cost, budget: limits.monthly_budget_micro_usd ?? null };
    },
  });
  protected readonly keys = new PagedList((cursor) =>
    this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/keys', {
      path: this.path(),
      query: { Cursor: cursor },
    }),
  );
  protected readonly rows = computed(() => {
    const now = Date.now();
    return this.keys.items().map((key) => ({ ...key, state: keyState(key, now) }));
  });

  private generation = 0;
  protected readonly editing = signal(false);
  protected readonly changing = signal<Schema['KeyView'] | null>(null);
  protected readonly issuing = signal(false);
  private readonly form = viewChild(IssueKey);
  protected readonly issued = signal<Schema['IssuedKey'] | null>(null);
  protected readonly question = signal<{ kind: 'revoke' | 'replace'; key: Schema['KeyView'] } | null>(null);
  protected readonly working = signal(false);
  protected readonly problem = signal('');

  constructor() {
    effect(() => {
      this.account.tenantId.set(this.tenant());
      this.project();
      this.generation++;
      this.editing.set(false);
      this.changing.set(null);
      this.issuing.set(false);
      this.issued.set(null);
      this.question.set(null);
      this.working.set(false);
      this.problem.set('');
      void this.keys.restart();
    });
  }

  private readonly path = () => ({ tenant: this.tenant(), project: this.project() });
  protected color = (state: keyof typeof COLORS) => COLORS[state];
  protected limit = (value: number | null | undefined) =>
    value == null ? this.t().project.noLimit : this.language.number(value);

  protected show(key: Schema['IssuedKey']) {
    this.issuing.set(false);
    this.question.set(null);
    this.issued.set(key);
    void this.keys.reload();
  }

  protected startIssuing() {
    this.account.tenant.reload(); // the allowed models may have changed
    this.issuing.set(true);
  }

  protected startChanging(key: Schema['KeyView']) {
    this.account.tenant.reload(); // the allowed models may have changed
    this.changing.set(key);
  }

  protected stopEditing() {
    this.editing.set(false);
    this.overview.reload();
  }

  protected stopChanging() {
    this.changing.set(null);
    void this.keys.reload();
  }

  protected stopAsking() {
    this.question.set(null);
    if (this.problem()) {
      void this.keys.reload(); // the change may have been saved
    }
  }

  protected stopIssuing() {
    this.issuing.set(false);
    void this.keys.reload(); // an answer may have been lost, and the list shows it
  }

  /** The secret of a new key exists nowhere else. */
  mayLeave(): boolean {
    return !this.holdsKey() || confirm(this.t().keys.leave);
  }

  protected leaving(event: Event) {
    if (this.holdsKey()) {
      event.preventDefault(); // the browser asks with its own words
    }
  }

  private holdsKey = () =>
    !!this.issued() || !!this.form()?.working() || (this.working() && this.question()?.kind === 'replace');

  protected ask(kind: 'revoke' | 'replace', key: Schema['KeyView']) {
    this.problem.set('');
    this.question.set({ kind, key });
  }

  protected async answer() {
    const { kind, key } = this.question()!;
    const options = { path: { ...this.path(), key: key.id } };
    const gen = this.generation;
    this.problem.set('');
    this.working.set(true);
    try {
      if (kind === 'replace') {
        const replaced = await this.api.post(
          '/admin/v1/tenants/{tenant}/projects/{project}/keys/{key}/rotate',
          {},
          options,
        );
        if (gen !== this.generation) {
          return;
        }
        this.show(replaced);
        return;
      }
      await this.api.post('/admin/v1/tenants/{tenant}/projects/{project}/keys/{key}/revoke', undefined, options);
      if (gen !== this.generation) {
        return;
      }
      this.question.set(null);
      void this.keys.reload();
    } catch (error) {
      if (gen !== this.generation) {
        return;
      }
      const taken = error instanceof ApiError && error.status === 409;
      this.problem.set(
        taken
          ? this.t().keys.replacedAlready
          : kind === 'replace'
            ? keyProblem(error, this.language)
            : this.language.problem(error),
      );
    } finally {
      if (gen === this.generation) {
        this.working.set(false);
      }
    }
  }
}
