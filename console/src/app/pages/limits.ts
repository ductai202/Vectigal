import { Component, computed, effect, inject, input, resource, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, ApiError, Schema } from '../api/api';
import { Account } from '../core/account';
import { fromMicro, toCount, toMicro } from '../core/amount';
import { Language } from '../core/language';
import { findItem } from '../core/paged-list';
import { share } from '../ui/budget-lane';
import { Problem } from '../ui/problem';

const BUDGET = 'monthly_budget_micro_usd';
const FIELDS = [BUDGET, 'concurrency', 'rpm', 'burst', 'tpm'] as const;
type Field = (typeof FIELDS)[number];
type Values = Record<Field, number | null>;
type Typed = Record<Field, string>;

const TENANT = '/admin/v1/tenants/{tenant}/limits';
const PROJECT = '/admin/v1/tenants/{tenant}/projects/{project}/limits';
const KEY = '/admin/v1/tenants/{tenant}/projects/{project}/keys/{key}/limits';

/** The limits of a tenant, a project, or a key. The address decides which. */
@Component({
  selector: 'app-limits',
  imports: [Problem, RouterLink],
  template: `
    @if (loaded.error(); as error) {
      <div class="road"><app-problem [error]="error" (again)="loaded.reload()" /></div>
    } @else if (!loaded.hasValue()) {
      <div class="road">
        <p role="status">{{ t().common.loading }}</p>
      </div>
    } @else {
      @let data = loaded.value();
      <div class="road">
        <div>
          <a class="back" [routerLink]="back()">{{ project() ? data.project : t().projects.title }}</a>
          <h1>{{ theirs() ? t().limits.changedTitle : t().limits.title(data.name) }}</h1>
          <p>
            {{ theirs() ? t().limits.changedAbout : mayEdit() ? t().limits.about : tenantOnly() }}
          </p>
        </div>
        @if (!theirs()) {
          <div class="budget-road">
            <div class="lane">
              <div class="fill" [style.width.%]="percent(data.spent)"></div>
              <span class="lane-text">{{ t().limits.spent(language.money(data.spent)) }}</span>
            </div>
            @if (budget() !== null && budget() !== undefined) {
              <div class="budget-gate" [style.left.%]="percent(budget()!)" aria-hidden="true">
                <span>{{ language.money(budget()!) }}</span>
              </div>
            }
            @if (mayEdit()) {
              <input
                type="range"
                min="0"
                [max]="scale()"
                [step]="scale() / 100"
                [value]="budget() ?? scale()"
                [attr.aria-label]="t().limits.gate"
                [attr.aria-valuetext]="budget() == null ? t().project.noLimit : language.money(budget()!)"
                (input)="move($event)"
              />
            }
          </div>
          <p class="consequence" role="status">{{ consequence(budget()) }}</p>
        }
      </div>

      @if (theirs(); as other) {
        <form class="body wide" (submit)="choose($event)">
          <fieldset class="choices">
            <legend>{{ t().limits.which }}</legend>
            <label class="choice"
              ><input type="radio" name="which" [checked]="!mine()" (change)="mine.set(false)" /><span
                ><b>{{ t().limits.theirs }}</b> {{ t().limits.theirsAbout }}
                {{ consequence(other.values[budgetField]) }}</span
              ></label
            >
            <label class="choice"
              ><input type="radio" name="which" [checked]="mine()" (change)="mine.set(true)" /><span
                ><b>{{ t().limits.yours }}</b> {{ t().limits.yoursAbout }} {{ consequence(budget()) }}</span
              ></label
            >
          </fieldset>
          <div class="card" tabindex="0" role="region" [attr.aria-label]="t().limits.changedTitle">
            <table>
              <thead>
                <tr>
                  <th scope="col">{{ t().limits.limit }}</th>
                  <th scope="col">{{ t().limits.theirs }}</th>
                  <th scope="col">{{ t().limits.yours }}</th>
                </tr>
              </thead>
              <tbody>
                @for (field of fields; track field) {
                  @let own = values()![field];
                  <tr [class.differs]="own !== other.values[field]">
                    <th scope="row">{{ name(field) }}</th>
                    <td>{{ show(field, other.values[field]) }}</td>
                    <td>{{ show(field, own!) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          <p class="err" role="alert">{{ problem() }}</p>
          <div class="actions">
            <button type="submit" class="btn main" [disabled]="working()">
              {{ working() ? t().common.working : t().limits.choose }}
            </button>
          </div>
        </form>
      } @else {
        <form class="body wide" (submit)="save($event)">
          <div class="columns">
            @for (part of parts; track part.title) {
              <div class="stack">
                <div>
                  <h2>{{ t().limits[part.title] }}</h2>
                  <p class="quiet">{{ t().limits[part.about] }}</p>
                </div>
                @for (field of part.fields; track field) {
                  <div>
                    <label [for]="'limit-' + field">{{ name(field) }}</label>
                    <div class="with-unit">
                      <input
                        [id]="'limit-' + field"
                        inputmode="decimal"
                        autocomplete="off"
                        [placeholder]="t().project.noLimit"
                        [value]="typed()[field]"
                        [readOnly]="!mayEdit()"
                        [attr.aria-invalid]="!!problems()[field]"
                        [attr.aria-describedby]="'unit-' + field + ' problem-' + field"
                        (input)="write(field, $event)"
                      />
                      <span class="quiet" [id]="'unit-' + field">{{ t().limits.units[field] }}</span>
                    </div>
                    @if (field === 'burst' || field === 'tpm') {
                      <p class="quiet small">{{ field === 'burst' ? t().limits.burstHint : t().limits.tpmHint }}</p>
                    }
                    <p class="err" role="alert" [id]="'problem-' + field">{{ problems()[field] }}</p>
                  </div>
                }
              </div>
            }
          </div>
          @if (mayEdit()) {
            <p class="quiet">{{ t().limits.empty }}</p>
            <p class="err" role="alert">{{ problem() }}</p>
            <div class="actions">
              <span role="status">{{ saved() ? t().limits.saved : '' }}</span>
              <button type="submit" class="btn main" [disabled]="working()">
                {{ working() ? t().common.working : t().limits.save }}
              </button>
            </div>
          }
        </form>
      }
    }
  `,
})
export class LimitsPage {
  readonly tenant = input.required<string>();
  readonly project = input<string>();
  readonly key = input<string>();

  private readonly api = inject(Api);
  private readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly fields = FIELDS;
  protected readonly budgetField = BUDGET;
  protected readonly parts: {
    title: 'budget' | 'rate' | 'concurrency';
    about: 'budgetAbout' | 'rateAbout' | 'concurrencyAbout';
    fields: Field[];
  }[] = [
    { title: 'budget', about: 'budgetAbout', fields: [BUDGET] },
    { title: 'rate', about: 'rateAbout', fields: ['rpm', 'burst', 'tpm'] },
    { title: 'concurrency', about: 'concurrencyAbout', fields: ['concurrency'] },
  ];

  protected readonly loaded = resource({
    params: () => ({ tenant: this.tenant(), project: this.project(), key: this.key() }),
    loader: async ({ params: { tenant, project, key } }) => {
      const [limits, own, keyName, usage] = await Promise.all([
        this.read(),
        project ? this.api.get('/admin/v1/tenants/{tenant}/projects/{project}', { path: { tenant, project } }) : null,
        project && key ? this.keyName(tenant, project, key) : null,
        this.api.get('/admin/v1/tenants/{tenant}/usage', {
          path: { tenant },
          query: { group_by: key ? 'api_key' : project ? 'project' : null },
        }),
      ]);
      const tenantName = project ? '' : (await this.api.get('/admin/v1/tenants/{tenant}', { path: { tenant } })).name;
      const group = key ?? project;
      return {
        ...limits,
        project: own?.name,
        name: keyName ?? own?.name ?? tenantName,
        month: usage.month,
        spent: group ? (usage.groups.find((g) => g.key === group)?.cost_micro_usd ?? 0) : usage.total.cost_micro_usd,
      };
    },
  });

  private etag = '';
  protected readonly typed = signal<Typed>(text(all({})));
  protected readonly values = computed(() => parse(this.typed()));
  protected readonly budget = computed(() => toMicro(this.typed()[BUDGET]));
  /** The right end of the road. It stays where it is while the gate moves. */
  protected readonly scale = signal(100);
  protected readonly theirs = signal<{ values: Values; etag: string } | null>(null);
  protected readonly mine = signal(false);
  protected readonly working = signal(false);
  protected readonly saved = signal(false);
  protected readonly problem = signal('');
  protected readonly problems = signal<Partial<Typed>>({});

  /** The platform decides what a tenant may use, and the tenant divides it. */
  protected readonly mayEdit = computed(() =>
    this.project() ? this.account.mayEdit() : this.account.role() === 'platform',
  );
  protected readonly tenantOnly = computed(() => (this.project() ? '' : this.t().limits.onlyPlatform));
  protected readonly back = computed(() => {
    const project = this.project();
    return ['/tenants', this.tenant(), 'projects', ...(project ? [project] : [])];
  });

  constructor() {
    effect(() => this.account.tenantId.set(this.tenant()));
    effect(() => {
      if (this.loaded.hasValue()) {
        const { values, etag, spent } = this.loaded.value();
        untracked(() => {
          this.take(values, etag);
          this.scale.set(roundUp(Math.max(spent, values[BUDGET] ?? 0) * 1.25));
        });
      }
    });
  }

  protected percent = (micro: number) => share(micro, this.scale());
  protected name = (field: Field) => this.t().limits[field === BUDGET ? 'monthly' : field];
  protected show = (field: Field, value: number | null) =>
    value === null
      ? this.t().project.noLimit
      : field === BUDGET
        ? this.language.money(value)
        : `${this.language.number(value)} ${this.t().limits.units[field]}`;

  protected consequence(budget: number | null | undefined): string {
    const { spent, month } = this.loaded.value()!;
    const t = this.t().limits;
    const day = this.language.monthAfter(month);
    return budget === undefined
      ? t.badBudget
      : budget === null
        ? this.project()
          ? t.none
          : t.noneOfTenant
        : budget <= spent
          ? t.closed(this.language.money(spent), day)
          : t.left(this.language.money(budget - spent), day);
  }

  protected move(event: Event) {
    const micro = Number((event.target as HTMLInputElement).value);
    this.typed.update((typed) => ({ ...typed, [BUDGET]: fromMicro(micro) }));
    this.saved.set(false);
  }

  protected write(field: Field, event: Event) {
    this.typed.update((typed) => ({ ...typed, [field]: (event.target as HTMLInputElement).value }));
    this.saved.set(false);
  }

  protected async save(event: Event) {
    event.preventDefault();
    const { badBudget, badCount } = this.t().limits;
    const values = this.values();
    this.problems.set(
      Object.fromEntries(
        FIELDS.filter((f) => values[f] === undefined).map((f) => [f, f === BUDGET ? badBudget : badCount]),
      ),
    );
    if (Object.keys(this.problems()).length === 0) {
      await this.send(values as Values, this.etag);
    }
  }

  protected async choose(event: Event) {
    event.preventDefault();
    const { values, etag } = this.theirs()!;
    if (this.mine()) {
      await this.send(this.values() as Values, etag);
    } else {
      this.take(values, etag);
    }
  }

  private take(values: Values, etag: string) {
    this.etag = etag;
    this.typed.set(text(values));
    this.theirs.set(null);
    this.mine.set(false);
    this.problem.set('');
    this.problems.set({});
    this.saved.set(false);
  }

  private async send(values: Values, ifMatch: string) {
    this.problem.set('');
    this.saved.set(false);
    this.working.set(true);
    try {
      const reply = await this.replace(values, ifMatch);
      this.take(all(reply.body), reply.etag!);
      this.saved.set(true);
    } catch (error) {
      await this.refused(error);
    } finally {
      this.working.set(false);
    }
  }

  private async refused(error: unknown) {
    const { status, fields } = error instanceof ApiError ? error : { status: -1, fields: {} };
    const t = this.t().limits;
    const known = FIELDS.filter((f) => f in fields);
    if (status === 412) {
      try {
        // Both are shown, and the person decides. Nothing is sent again by itself.
        this.theirs.set(await this.read());
        this.mine.set(false);
      } catch (second) {
        this.problem.set(this.language.problem(second));
      }
    } else if (status === 400 && known.length > 0) {
      this.theirs.set(null);
      this.problems.set(Object.fromEntries(known.map((f) => [f, f === 'burst' ? t.badBurst : t.tooHigh])));
    } else {
      this.problem.set(status === 409 ? t.ended : this.language.problem(error));
    }
  }

  private async read(): Promise<{ values: Values; etag: string }> {
    const [tenant, project, key] = [this.tenant(), this.project(), this.key()];
    const reply = await (project && key
      ? this.api.read(KEY, { path: { tenant, project, key } })
      : project
        ? this.api.read(PROJECT, { path: { tenant, project } })
        : this.api.read(TENANT, { path: { tenant } }));
    return { values: all(reply.body), etag: reply.etag! };
  }

  private replace(body: Values, ifMatch: string) {
    const [tenant, project, key] = [this.tenant(), this.project(), this.key()];
    return project && key
      ? this.api.put(KEY, body, { path: { tenant, project, key }, ifMatch })
      : project
        ? this.api.put(PROJECT, body, { path: { tenant, project }, ifMatch })
        : this.api.put(TENANT, body, { path: { tenant }, ifMatch });
  }

  private async keyName(tenant: string, project: string, key: string) {
    const found = await findItem(
      (cursor) =>
        this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/keys', {
          path: { tenant, project },
          query: { Cursor: cursor },
        }),
      (k) => k.id === key,
    );
    return found?.name ?? key;
  }
}

/** The server leaves out what is not set, and a change has to name every limit. */
function all(limits: Schema['LimitValues']): Values {
  return Object.fromEntries(FIELDS.map((f) => [f, limits[f] ?? null])) as Values;
}

function text(values: Values): Typed {
  const entries = FIELDS.map((f) => {
    const value = values[f];
    return [f, value === null ? '' : f === BUDGET ? fromMicro(value) : String(value)];
  });
  return Object.fromEntries(entries) as Typed;
}

function parse(typed: Typed) {
  const entries = FIELDS.map((f) => [f, f === BUDGET ? toMicro(typed[f]) : toCount(typed[f])]);
  return Object.fromEntries(entries) as Record<Field, number | null | undefined>;
}

/** To 1, 2, 2.5, or 5 with zeros, so that a hundredth of it is a round amount. */
function roundUp(micro: number): number {
  const tens = 10 ** Math.floor(Math.log10(Math.max(micro, 1000)));
  return Math.round([1, 2, 2.5, 5, 10].find((n) => n * tens >= micro)! * tens);
}
