import { Component, computed, inject, input, output, resource, signal } from '@angular/core';
import { Api, ApiError, Schema } from '../api/api';
import { Language } from '../core/language';
import { findItem } from '../core/paged-list';
import { Saving } from '../core/saving';
import { Changed } from '../ui/changed';
import { Dialog } from '../ui/dialog';
import { Problem } from '../ui/problem';

type Status = Schema['Status'];
type Project = Schema['ProjectView'];

const badName = (name: string) => name.length === 0 || name.trim() !== name;

/** Renames or pauses a project. Only what was touched is sent, so the change of another person to the rest stays. */
@Component({
  selector: 'app-edit-project',
  imports: [Changed, Dialog, Problem],
  template: `
    <app-dialog [title]="t().edit.project" [locked]="saving.working()" (closed)="closed.emit()">
      @if (first.error(); as error) {
        <app-problem [error]="error" (again)="first.reload()" />
      } @else if (!first.hasValue()) {
        <p role="status">{{ t().common.loading }}</p>
      } @else {
        <form class="stack" (submit)="save($event)">
          <label>
            {{ t().common.name }}
            <input
              #field
              maxlength="100"
              autocomplete="off"
              aria-describedby="edit-name-problem"
              [attr.aria-invalid]="!!bad()"
              [value]="name() ?? first.value().body.name"
              (input)="name.set(field.value)"
            />
          </label>
          <p id="edit-name-problem" class="err" role="alert">{{ bad() }}</p>
          <fieldset>
            <legend>{{ t().common.status }}</legend>
            @for (s of states; track s) {
              <label class="check"
                ><input
                  type="radio"
                  name="status"
                  [checked]="(status() ?? first.value().body.status) === s"
                  (change)="status.set(s)"
                /><span>{{ t().edit[s] }}</span></label
              >
            }
          </fieldset>
          <p class="quiet small">{{ t().edit.pauseHint }}</p>
          <app-changed [now]="saving.changed()" />
          <p class="err" role="alert">{{ saving.problem() }}</p>
          <div class="actions">
            <button type="button" class="btn" [disabled]="saving.working()" (click)="closed.emit()">
              {{ t().common.cancel }}
            </button>
            <button type="submit" class="btn main" [disabled]="saving.working()">
              {{
                saving.working() ? t().common.working : saving.changed() === null ? t().edit.save : t().conflict.mine
              }}
            </button>
          </div>
        </form>
      }
    </app-dialog>
  `,
})
export class EditProject {
  readonly tenant = input.required<string>();
  readonly project = input.required<string>();
  /** Also after a problem, because an answer may have been lost. */
  readonly closed = output<void>();

  private readonly api = inject(Api);
  private readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly states: Status[] = ['active', 'disabled'];
  private readonly path = () => ({ tenant: this.tenant(), project: this.project() });
  protected readonly first = resource({
    loader: async () => {
      const read = await this.read();
      this.etag = read.etag!;
      this.base = read.body;
      return read;
    },
  });
  private etag = '';
  private base: Project | null = null;
  protected readonly name = signal<string | null>(null);
  protected readonly status = signal<Status | null>(null);
  protected readonly bad = signal('');
  protected readonly saving = new Saving(
    this.language,
    async () => {
      const now = await this.read();
      this.etag = now.etag!;
      this.base = now.body;
      return this.describe(now.body);
    },
    (error) => (error.status === 409 ? this.t().projects.taken : undefined),
  );

  private read = () => this.api.read('/admin/v1/tenants/{tenant}/projects/{project}', { path: this.path() });
  private describe = (project: Project) => `${project.name}, ${this.t().edit[project.status]}`;

  protected async save(event: Event) {
    event.preventDefault();
    const before = this.base!;
    const [name, status] = [this.name(), this.status()];
    this.bad.set(name !== null && badName(name) ? this.t().projects.badName : '');
    if (this.bad()) {
      return;
    }
    const change = {
      ...(name !== null && name !== before.name && { name }),
      ...(status !== null && status !== before.status && { status }),
    };
    const send = () =>
      this.api.patch('/admin/v1/tenants/{tenant}/projects/{project}', change, {
        path: this.path(),
        ifMatch: this.etag,
      });
    if (Object.keys(change).length === 0 || (await this.saving.run(send))) {
      this.closed.emit();
    }
  }
}

/** Changes which models a key can use. */
@Component({
  selector: 'app-edit-key',
  imports: [Changed, Dialog, Problem],
  template: `
    <app-dialog [title]="t().edit.modelsOf(key().name)" [locked]="saving.working()" (closed)="closed.emit()">
      <form class="stack" (submit)="save($event)">
        <fieldset>
          <legend>{{ t().keys.modelsLegend }}</legend>
          @if (failed(); as error) {
            <app-problem [error]="error" (again)="again.emit()" />
          } @else if (aliases() === null) {
            <p role="status">{{ t().common.loading }}</p>
          } @else {
            @for (alias of choices(); track alias) {
              <label class="check"
                ><input type="checkbox" [checked]="chosen.has(alias)" (change)="toggle(alias)" /><span class="mono">{{
                  alias
                }}</span></label
              >
            } @empty {
              <p class="quiet">{{ t().keys.noAliases }}</p>
            }
          }
        </fieldset>
        <app-changed [now]="saving.changed()" />
        <p class="err" role="alert">{{ saving.problem() }}</p>
        <div class="actions">
          <button type="button" class="btn" [disabled]="saving.working()" (click)="closed.emit()">
            {{ t().common.cancel }}
          </button>
          <button type="submit" class="btn main" [disabled]="saving.working() || aliases() === null">
            {{
              saving.working()
                ? t().common.working
                : saving.changed() === null
                  ? t().edit.saveModels
                  : t().conflict.mine
            }}
          </button>
        </div>
      </form>
    </app-dialog>
  `,
})
export class EditKey {
  readonly tenant = input.required<string>();
  readonly project = input.required<string>();
  readonly key = input.required<Schema['KeyView']>();
  /** Null as long as nobody knows them. */
  readonly aliases = input.required<readonly string[] | null>();
  readonly failed = input<unknown>();
  readonly again = output<void>();
  readonly closed = output<void>();

  private readonly api = inject(Api);
  private readonly language = inject(Language);
  protected readonly t = this.language.texts;
  private etag: string | null = null;
  private picked: Set<string> | null = null;
  private readonly extraAliases = signal<readonly string[]>([]);
  protected get chosen(): Set<string> {
    return (this.picked ??= new Set(this.key().aliases));
  }
  /** Also a model that the tenant has lost, or one added by another person. It may stay on the key, and can be taken off. */
  protected readonly choices = computed(() => [
    ...new Set([...(this.aliases() ?? []), ...this.key().aliases, ...this.extraAliases()]),
  ]);
  protected readonly saving = new Saving(
    this.language,
    async () => {
      const now = await findItem(
        (cursor) =>
          this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/keys', {
            path: { tenant: this.tenant(), project: this.project() },
            query: { Cursor: cursor },
          }),
        (k) => k.id === this.key().id,
      );
      this.etag = now?.etag ?? null;
      if (now) {
        this.extraAliases.update((prev) => [...new Set([...prev, ...now.aliases])]);
      }
      return now?.aliases.join(', ') || this.t().keys.noModels;
    },
    (error: ApiError) => (error.status === 409 ? this.t().edit.ended : undefined),
  );

  protected toggle(alias: string) {
    if (!this.chosen.delete(alias)) {
      this.chosen.add(alias);
    }
  }

  protected async save(event: Event) {
    event.preventDefault();
    const { id, etag } = this.key();
    const saved = await this.saving.run(() =>
      this.api.patch(
        '/admin/v1/tenants/{tenant}/projects/{project}/keys/{key}',
        { aliases: this.choices().filter((a) => this.chosen.has(a)) },
        { path: { tenant: this.tenant(), project: this.project(), key: id }, ifMatch: this.etag ?? etag },
      ),
    );
    if (saved) {
      this.closed.emit();
    }
  }
}
