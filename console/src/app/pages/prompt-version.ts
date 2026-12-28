import { Component, computed, effect, inject, input, resource, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, ApiError } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { hasMidSystemMessage, parseMessages } from '../core/template';
import { Problem } from '../ui/problem';

const ROLES = ['system', 'developer', 'user', 'assistant'] as const;
const CONTROL = /[\x00-\x1f\x7f]/;

interface DraftMessage {
  id: number;
  role: string;
  content: string;
}

@Component({
  selector: 'app-prompt-version',
  imports: [Problem, RouterLink],
  template: `
    @if (initial.error(); as error) {
      <div class="road"><app-problem [error]="error" (again)="initial.reload()" /></div>
    } @else if (!initial.hasValue()) {
      <div class="road">
        <p role="status">{{ t().common.loading }}</p>
      </div>
    } @else {
      @let info = initial.value();
      <div class="road">
        <div class="grow">
          <a class="back" [routerLink]="['/tenants', tenant(), 'projects', project(), 'prompts', prompt()]">{{
            info.prompt.name
          }}</a>
          <h1>{{ t().prompts.newVersionTitle }}</h1>
          <p>
            {{
              info.prompt.latest_version > 0
                ? t().prompts.startsFrom(info.prompt.latest_version)
                : t().prompts.firstVersion
            }}
          </p>
        </div>
      </div>

      <div class="body wide">
        @if (!account.mayEdit()) {
          <p class="note" role="status">{{ t().prompts.viewerCannotCreateVersion }}</p>
        }

        <form class="stack wide" (submit)="save($event)">
          <div class="columns">
            <div class="stack">
              @for (msg of messages(); track msg.id; let i = $index) {
                @let err = messageError(i);
                <div class="message-box">
                  <div class="row between">
                    <label [attr.for]="'msg-role-' + msg.id">
                      {{ t().prompts.role }}
                      <select
                        [id]="'msg-role-' + msg.id"
                        #roleSel
                        [value]="msg.role"
                        (change)="setRole(msg.id, roleSel.value)"
                      >
                        @for (r of roles; track r) {
                          <option [value]="r" [selected]="msg.role === r">{{ t().prompts.roles[r] }}</option>
                        }
                      </select>
                    </label>
                    @if (messages().length > 1) {
                      <button type="button" class="btn" (click)="removeMessage(msg.id)">
                        {{ t().prompts.removeMessage }}
                      </button>
                    }
                  </div>
                  <label [attr.for]="'msg-content-' + msg.id">
                    {{ t().prompts.messageContent(i + 1) }}
                    <textarea
                      [id]="'msg-content-' + msg.id"
                      #area
                      rows="5"
                      class="code"
                      [attr.aria-invalid]="!!err"
                      [value]="msg.content"
                      (input)="setContent(msg.id, area.value)"
                    ></textarea>
                  </label>
                  <p class="err" role="alert">{{ err }}</p>
                </div>
              }

              <div>
                <button type="button" class="btn" data-testid="add-message" (click)="addMessage()">
                  {{ t().prompts.addMessage }}
                </button>
              </div>

              <div>
                <label>
                  {{ t().prompts.whatChanged }}
                  <input
                    #noteField
                    maxlength="500"
                    autocomplete="off"
                    [attr.aria-invalid]="!!noteError()"
                    [value]="note()"
                    (input)="note.set(noteField.value)"
                  />
                </label>
                <p class="err" role="alert">{{ noteError() }}</p>
              </div>
            </div>

            <div class="stack">
              @if (midSystem()) {
                <div class="note" role="alert" data-testid="mid-system-warning">
                  {{ t().prompts.midSystemWarning }}
                </div>
              }

              <div>
                <h2>{{ t().prompts.variables }}</h2>
                <p class="quiet">{{ t().prompts.variablesAbout }}</p>
              </div>
              <div class="row tight" data-testid="variables-list">
                @for (v of parsed().variables; track v) {
                  <span class="tag mono">{{ v }}</span>
                } @empty {
                  <span class="quiet">{{ t().prompts.noVariables }}</span>
                }
              </div>

              <h2>{{ t().prompts.preview }}</h2>
              <div class="card preview-card" data-testid="version-preview">
                @for (msg of messages(); track msg.id; let i = $index) {
                  <div>
                    <div class="quiet small">{{ t().prompts.roles[msg.role] ?? msg.role }}</div>
                    <div class="preview-text">
                      @if (parsed().errors[i] === null) {
                        @for (seg of parsed().segments[i]; track $index) {
                          @if (seg.kind === 'var') {
                            <b class="var-sample">{{ seg.value }}</b>
                          } @else {
                            {{ seg.value }}
                          }
                        }
                      } @else {
                        {{ msg.content }}
                      }
                    </div>
                  </div>
                }
              </div>

              <div class="note">{{ t().prompts.injectionNote }}</div>
            </div>
          </div>

          <p class="err" role="alert">{{ problem() }}</p>
          <div class="actions">
            <a class="btn" [routerLink]="['/tenants', tenant(), 'projects', project(), 'prompts', prompt()]">{{
              t().common.cancel
            }}</a>
            @if (account.mayEdit()) {
              <button type="submit" class="btn main" data-testid="save-version" [disabled]="working()">
                {{ working() ? t().common.working : t().prompts.saveAsVersion(info.prompt.latest_version + 1) }}
              </button>
            }
          </div>
        </form>
      </div>
    }
  `,
})
export class PromptVersionPage {
  readonly tenant = input.required<string>();
  readonly project = input.required<string>();
  readonly prompt = input.required<string>();

  private readonly api = inject(Api);
  private readonly router = inject(Router);
  protected readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly roles = ROLES;

  private nextId = 1;
  private generation = 0;

  protected readonly initial = resource({
    params: () => ({ tenant: this.tenant(), project: this.project(), prompt: this.prompt() }),
    loader: async ({ params: path }) => {
      const prompt = await this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}', { path });
      const latest =
        prompt.latest_version > 0
          ? await this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}/versions/{version}', {
              path: { ...path, version: String(prompt.latest_version) },
            })
          : null;
      return { prompt, latest };
    },
  });

  protected readonly messages = signal<DraftMessage[]>([{ id: 1, role: 'system', content: '' }]);
  protected readonly note = signal('');
  protected readonly submitted = signal(false);
  protected readonly noteError = signal('');
  protected readonly working = signal(false);
  protected readonly problem = signal('');

  protected readonly parsed = computed(() => parseMessages(this.messages()));
  protected readonly midSystem = computed(() => hasMidSystemMessage(this.messages()));

  constructor() {
    effect(() => {
      this.account.tenantId.set(this.tenant());
      this.project();
      this.prompt();
      this.generation++;
      this.submitted.set(false);
      this.note.set('');
      this.noteError.set('');
      this.problem.set('');
      this.working.set(false);
    });
    effect(() => {
      if (!this.initial.hasValue()) {
        return;
      }
      const latest = this.initial.value().latest;
      if (latest && latest.messages.length > 0) {
        this.messages.set(latest.messages.map((m) => ({ id: ++this.nextId, role: m.role, content: m.content })));
      } else {
        this.messages.set([{ id: ++this.nextId, role: 'system', content: '' }]);
      }
    });
  }

  protected messageError(index: number): string {
    const err = this.parsed().errors[index];
    if (err === 'invalid') {
      return this.t().prompts.badTemplate;
    }
    if (err === 'empty' && this.submitted()) {
      return this.t().prompts.emptyMessage;
    }
    return '';
  }

  protected addMessage() {
    this.messages.update((list) => [...list, { id: ++this.nextId, role: 'user', content: '' }]);
  }

  protected removeMessage(id: number) {
    this.messages.update((list) => (list.length > 1 ? list.filter((m) => m.id !== id) : list));
  }

  protected setRole(id: number, role: string) {
    this.messages.update((list) => list.map((m) => (m.id === id ? { ...m, role } : m)));
  }

  protected setContent(id: number, content: string) {
    this.messages.update((list) => list.map((m) => (m.id === id ? { ...m, content } : m)));
  }

  protected async save(event: Event) {
    event.preventDefault();
    if (!this.account.mayEdit()) {
      return;
    }
    this.submitted.set(true);
    const note = this.note();
    const badNote = note.length > 0 && (note.length > 500 || note.trim() !== note || CONTROL.test(note));
    this.noteError.set(badNote ? this.t().prompts.badNote : '');
    if (badNote || !this.parsed().ok) {
      return;
    }

    const [tenant, project, prompt] = [this.tenant(), this.project(), this.prompt()];
    const gen = this.generation;
    this.problem.set('');
    this.working.set(true);
    try {
      await this.api.post(
        '/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}/versions',
        {
          messages: this.messages().map(({ role, content }) => ({ role, content })),
          ...(note ? { note } : {}),
        },
        { path: { tenant, project, prompt } },
      );
      if (gen !== this.generation || this.prompt() !== prompt) {
        return;
      }
      await this.router.navigate(['/tenants', tenant, 'projects', project, 'prompts', prompt]);
    } catch (error) {
      if (gen !== this.generation || this.prompt() !== prompt) {
        return;
      }
      const validation =
        error instanceof ApiError && error.status === 400 ? Object.values(error.fields).flat()[0] || error.message : '';
      this.problem.set(validation || this.language.problem(error));
    } finally {
      if (gen === this.generation) {
        this.working.set(false);
      }
    }
  }
}
