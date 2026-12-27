import { Component, inject, input, output, signal } from '@angular/core';
import { Api, ApiError, Schema } from '../api/api';
import { Language } from '../core/language';
import { CopyButton } from '../ui/copy-button';
import { Dialog } from '../ui/dialog';
import { Problem } from '../ui/problem';

const DAY = 24 * 60 * 60 * 1000;
const day = (fromNow: number) => new Date(Date.now() + fromNow * DAY).toISOString().slice(0, 10);

/** The only place that ever holds a secret. It is gone with the dialog. */
@Component({
  selector: 'app-key-ready',
  imports: [CopyButton, Dialog],
  template: `
    <app-dialog [title]="t().keys.ready" [locked]="true">
      <p>
        <strong>{{ t().keys.copyNow }}</strong> {{ t().keys.copyHelp }}
      </p>
      <div class="ticket">
        <dl>
          <div>
            <dt>{{ t().projects.project }}</dt>
            <dd>{{ project() }}</dd>
          </div>
          <div>
            <dt>{{ t().common.name }}</dt>
            <dd>{{ issued().name }}</dd>
          </div>
          <div>
            <dt>{{ t().keys.expires }}</dt>
            <dd>{{ language.date(issued().expires_at) }}</dd>
          </div>
        </dl>
        <p class="mono secret">{{ issued().token }}</p>
        <app-copy [value]="issued().token" [label]="t().keys.copy" />
      </div>
      <p class="quiet">{{ t().keys.soon }}</p>
      <div class="actions">
        <button type="button" class="btn main" (click)="closed.emit()">{{ t().keys.saved }}</button>
      </div>
    </app-dialog>
  `,
})
export class KeyReady {
  readonly issued = input.required<Schema['IssuedKey']>();
  readonly project = input.required<string>();
  readonly closed = output<void>();
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;
}

@Component({
  selector: 'app-issue-key',
  imports: [Dialog, Problem],
  template: `
    <app-dialog [title]="t().keys.issueTitle(projectName())" [locked]="working()" (closed)="closed.emit()">
      <form class="stack" (submit)="issue($event, name.value, date.value)">
        <label>
          {{ t().common.name }}
          <input
            #name
            maxlength="100"
            autocomplete="off"
            aria-describedby="key-name-hint key-name-problem"
            [attr.aria-invalid]="!!nameProblem()"
          />
        </label>
        <p id="key-name-hint" class="quiet small">{{ t().keys.nameHint }}</p>
        <p id="key-name-problem" class="err" role="alert">{{ nameProblem() }}</p>

        <fieldset>
          <legend>{{ t().keys.modelsLegend }}</legend>
          @if (failed(); as error) {
            <app-problem [error]="error" (again)="again.emit()" />
          } @else if (aliases() === null) {
            <p role="status">{{ t().common.loading }}</p>
          }
          @for (alias of aliases(); track alias) {
            <label class="check"
              ><input type="checkbox" [checked]="chosen.has(alias)" (change)="toggle(alias)" /><span class="mono">{{
                alias
              }}</span></label
            >
          }
          @if (aliases()?.length === 0) {
            <p class="quiet">{{ t().keys.noAliases }}</p>
          }
        </fieldset>

        <label>
          {{ t().keys.expiresOn }}
          <input
            #date
            type="date"
            required
            [min]="first"
            [max]="last"
            [value]="usual"
            aria-describedby="key-date-hint key-date-problem"
          />
        </label>
        <p id="key-date-hint" class="quiet small">{{ t().keys.expiresHint }}</p>
        <p id="key-date-problem" class="err" role="alert">{{ dateProblem() }}</p>

        <p class="err" role="alert">{{ problem() }}</p>
        <div class="actions">
          <button type="button" class="btn" [disabled]="working()" (click)="closed.emit()">
            {{ t().common.cancel }}
          </button>
          <button type="submit" class="btn main" [disabled]="working() || aliases() === null">
            {{ working() ? t().common.working : t().keys.issue }}
          </button>
        </div>
      </form>
    </app-dialog>
  `,
})
export class IssueKey {
  readonly tenant = input.required<string>();
  readonly project = input.required<string>();
  readonly projectName = input.required<string>();
  /** Null as long as nobody knows them. */
  readonly aliases = input.required<readonly string[] | null>();
  readonly failed = input<unknown>();
  readonly again = output<void>();
  readonly issued = output<Schema['IssuedKey']>();
  readonly closed = output<void>();

  private readonly api = inject(Api);
  private readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly first = day(1);
  protected readonly usual = day(90);
  protected readonly last = day(365);
  readonly working = signal(false);
  protected readonly nameProblem = signal('');
  protected readonly dateProblem = signal('');
  protected readonly problem = signal('');
  protected readonly chosen = new Set<string>();

  protected toggle(alias: string) {
    if (!this.chosen.delete(alias)) {
      this.chosen.add(alias);
    }
  }

  protected async issue(event: Event, name: string, date: string) {
    event.preventDefault();
    const t = this.t();
    this.problem.set('');
    this.nameProblem.set(name.length === 0 || name.trim() !== name ? t.projects.badName : '');
    this.dateProblem.set(date < this.first || date > this.last ? t.keys.badDate : '');
    if (this.nameProblem() || this.dateProblem()) {
      return;
    }
    this.working.set(true);
    try {
      const body = {
        name,
        aliases: this.aliases()!.filter((a) => this.chosen.has(a)),
        expires_at: `${date}T00:00:00Z`,
      };
      this.issued.emit(
        await this.api.post('/admin/v1/tenants/{tenant}/projects/{project}/keys', body, {
          path: { tenant: this.tenant(), project: this.project() },
        }),
      );
    } catch (error) {
      this.refused(error);
    } finally {
      this.working.set(false);
    }
  }

  private refused(error: unknown) {
    const t = this.t().keys;
    const { status, fields } = error instanceof ApiError ? error : { status: -1, fields: {} };
    if (status === 400) {
      this.nameProblem.set('name' in fields ? this.t().projects.badName : '');
      this.dateProblem.set('expires_at' in fields ? t.badDate : '');
    }
    if (!this.nameProblem() && !this.dateProblem()) {
      this.problem.set(status === 409 ? `${t.taken} ${t.paused}` : keyProblem(error, this.language));
    }
  }
}

/** A lost answer is different here: the key can exist, and nobody has its secret. */
export function keyProblem(error: unknown, language: Language): string {
  const status = error instanceof ApiError ? error.status : -1;
  return status === 0 || status >= 500 ? language.texts().keys.lost : language.problem(error);
}
