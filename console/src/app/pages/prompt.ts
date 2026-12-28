import { Component, computed, effect, inject, input, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, ApiError, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { PagedList } from '../core/paged-list';
import { Saving } from '../core/saving';
import { formatBytes } from '../core/template';
import { Changed } from '../ui/changed';
import { Dialog } from '../ui/dialog';
import { Problem } from '../ui/problem';

const ENVIRONMENTS = ['production', 'staging', 'development'] as const;
type EnvName = (typeof ENVIRONMENTS)[number];
const CONTROL = /[\x00-\x1f\x7f]/;

function validationMessage(error: ApiError): string {
  return Object.values(error.fields).flat()[0] || error.message;
}

@Component({
  selector: 'app-prompt',
  imports: [Changed, Dialog, Problem, RouterLink],
  template: `
    @if (promptData.error(); as error) {
      <div class="road"><app-problem [error]="error" (again)="promptData.reload()" /></div>
    } @else if (!promptData.hasValue()) {
      <div class="road">
        <p role="status">{{ t().common.loading }}</p>
      </div>
    } @else {
      @let data = promptData.value().body;
      @let env = currentEnv();
      <div class="road">
        <div class="row between">
          <div class="grow">
            <a class="back" [routerLink]="['/tenants', tenant(), 'projects', project(), 'prompts']">{{
              t().prompts.title
            }}</a>
            <h1>{{ data.name }}</h1>
            @if (data.description || data.owner) {
              <p>
                @if (data.description) {
                  {{ data.description }}
                }
                @if (data.description && data.owner) {
                  ·
                }
                @if (data.owner) {
                  {{ data.owner }}
                }
              </p>
            }
            @if (env && env.updated_at && env.stable_version != null) {
              <p class="small">
                {{
                  t().prompts.since(
                    t().prompts.env[selectedEnv()],
                    language.date(env.updated_at),
                    language.time(env.updated_at)
                  )
                }}
              </p>
            }
          </div>
          @if (account.mayEdit()) {
            <div class="row tight">
              <button type="button" class="btn" data-testid="edit-prompt" (click)="openEdit()">
                {{ t().prompts.editDetails }}
              </button>
              @if (env && env.stable_version != null && env.new_version != null) {
                <button type="button" class="btn" data-testid="rollback-rollout" (click)="openRollback()">
                  {{ t().prompts.rollbackTo(env.stable_version) }}
                </button>
              }
              @if (data.latest_version > 0 || (env && env.stable_version != null)) {
                <button type="button" class="btn main" data-testid="change-rollout" (click)="openRollout()">
                  {{ env?.stable_version == null ? t().prompts.startRollout : t().prompts.changeRollout }}
                </button>
              }
            </div>
          }
        </div>

        @if (env && env.stable_version != null) {
          @let newPct = env.new_version != null && env.percent != null ? env.percent : 0;
          @let stablePct = 100 - newPct;
          <div class="lanes" data-testid="rollout-lanes">
            <div class="board">
              <div>
                {{ t().prompts.version(env.stable_version) }}
                <small>{{ t().prompts.stable }}</small>
              </div>
            </div>
            <div class="lane">
              <div class="fill" [style.width.%]="stablePct"></div>
              <span class="lane-pill">{{ t().prompts.shareOfRequests(stablePct) }}</span>
            </div>
            @if (env.new_version != null && env.percent != null) {
              <div class="board">
                <div>
                  {{ t().prompts.version(env.new_version) }}
                  <small>{{ t().prompts.newLabel }}</small>
                </div>
              </div>
              <div class="lane">
                <div class="fill wait" [style.width.%]="env.percent"></div>
                <span class="lane-pill wait">{{ env.percent }}%</span>
              </div>
            }
          </div>
        } @else {
          <p class="quiet" data-testid="env-not-in-use">
            {{ t().prompts.envNotInUse(t().prompts.env[selectedEnv()]) }}
          </p>
        }
      </div>

      <div class="body wide">
        <div class="row between wide">
          <div class="env-tabs" role="group" [attr.aria-label]="t().prompts.environment">
            @for (e of environments; track e) {
              <button
                type="button"
                class="env-tab"
                [attr.data-testid]="'env-tab-' + e"
                [attr.aria-pressed]="selectedEnv() === e"
                (click)="selectedEnv.set(e)"
              >
                {{ t().prompts.env[e] }}
              </button>
            }
          </div>
          <div class="row tight">
            @if (versions.items().length >= 2) {
              <a
                class="btn"
                data-testid="compare-versions"
                [routerLink]="['/tenants', tenant(), 'projects', project(), 'prompts', prompt(), 'compare']"
                [queryParams]="{ a: versions.items()[1].version, b: versions.items()[0].version }"
                >{{ t().prompts.compareVersions }}</a
              >
            }
            @if (account.mayEdit()) {
              <a
                class="btn main"
                data-testid="new-version"
                [routerLink]="['/tenants', tenant(), 'projects', project(), 'prompts', prompt(), 'versions', 'new']"
                >{{ t().prompts.newVersion }}</a
              >
            }
          </div>
        </div>

        <section class="stack wide">
          <h2>{{ t().prompts.versions }}</h2>
          @if (versions.state() === 'failed') {
            <app-problem [error]="versions.error()" (again)="versions.reload()" />
          } @else if (versions.state() === 'loading') {
            <p role="status">{{ t().common.loading }}</p>
          } @else if (versions.items().length === 0) {
            <p class="quiet">{{ t().prompts.noVersions }}</p>
          } @else {
            <div
              class="card"
              tabindex="0"
              role="region"
              [attr.aria-label]="t().prompts.versions"
              data-testid="versions-table"
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">{{ t().prompts.versions }}</th>
                    <th scope="col">{{ t().prompts.change }}</th>
                    <th scope="col">{{ t().prompts.variables }}</th>
                    <th scope="col">{{ t().prompts.size }}</th>
                    <th scope="col">{{ t().prompts.author }}</th>
                    <th scope="col">{{ t().prompts.env[selectedEnv()] }}</th>
                    <th scope="col">{{ t().prompts.created }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (v of versions.items(); track v.version) {
                    <tr>
                      <th scope="row">
                        <strong>{{ v.version }}</strong>
                      </th>
                      <td>{{ v.note || '—' }}</td>
                      <td>
                        @if (v.variables.length === 0) {
                          <span class="quiet">{{ t().prompts.noVariables }}</span>
                        } @else {
                          <div class="row tight">
                            @for (variable of v.variables; track variable) {
                              <span class="tag mono">{{ variable }}</span>
                            }
                          </div>
                        }
                      </td>
                      <td class="nowrap">{{ formatBytes(v.snapshot_bytes) }}</td>
                      <td>
                        @if (account.isMe(v.author_issuer, v.author_subject)) {
                          {{ t().members.you }}
                        } @else {
                          <span class="mono">{{ v.author_subject }}</span>
                        }
                      </td>
                      <td class="nowrap">
                        @let share = versionShare(env, v.version);
                        @if (share === null) {
                          <span class="tag">{{ t().prompts.notInUse }}</span>
                        } @else if (share.kind === 'stable') {
                          <span class="tag go">{{ share.percent }}%</span>
                        } @else {
                          <span class="tag wait">{{ share.percent }}%</span>
                        }
                      </td>
                      <td class="nowrap">{{ language.date(v.created_at) }}, {{ language.time(v.created_at) }} UTC</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            @if (versions.next()) {
              <button type="button" class="btn" (click)="versions.more()">{{ t().common.more }}</button>
            }
          }
          <p class="quiet">{{ t().prompts.immutabilityNote }}</p>
        </section>

        <section class="stack wide">
          <h2>{{ t().prompts.rolloutHistory(t().prompts.env[selectedEnv()]) }}</h2>
          @if (history.state() === 'failed') {
            <app-problem [error]="history.error()" (again)="history.reload()" />
          } @else if (history.state() === 'loading') {
            <p role="status">{{ t().common.loading }}</p>
          } @else if (history.items().length === 0) {
            <p class="quiet">{{ t().prompts.rolloutHistoryEmpty }}</p>
          } @else {
            <div
              class="card"
              tabindex="0"
              role="region"
              [attr.aria-label]="t().prompts.rolloutHistory(t().prompts.env[selectedEnv()])"
              data-testid="history-table"
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">{{ t().prompts.sequence }}</th>
                    <th scope="col">{{ t().prompts.state }}</th>
                    <th scope="col">{{ t().prompts.author }}</th>
                    <th scope="col">{{ t().prompts.time }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (entry of history.items(); track entry.sequence) {
                    <tr>
                      <th scope="row">{{ entry.sequence }}</th>
                      <td>{{ describeState(entry.stable_version, entry.new_version, entry.percent) }}</td>
                      <td>
                        @if (account.isMe(entry.author_issuer, entry.author_subject)) {
                          {{ t().members.you }}
                        } @else {
                          <span class="mono">{{ entry.author_subject }}</span>
                        }
                      </td>
                      <td class="nowrap">
                        {{ language.date(entry.created_at) }}, {{ language.time(entry.created_at) }} UTC
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            @if (history.next()) {
              <button type="button" class="btn" (click)="history.more()">{{ t().common.more }}</button>
            }
          }
        </section>

        <p class="quiet">
          {{
            t().prompts.bytesUsage(formatBytes(data.tenant_prompt_bytes), formatBytes(data.tenant_prompt_bytes_limit))
          }}
        </p>
      </div>

      @if (editing()) {
        <app-dialog
          [title]="t().prompts.editDetailsTitle"
          [locked]="editSaving.working()"
          (closed)="editing.set(false)"
        >
          <form class="stack" (submit)="saveEdit($event)">
            <div>
              <label>
                {{ t().prompts.description }}
                <input
                  #editDesc
                  maxlength="500"
                  autocomplete="off"
                  [attr.aria-invalid]="!!editDescErr()"
                  [value]="editDescription() ?? editBase.description"
                  (input)="editDescription.set(editDesc.value)"
                />
              </label>
              <p class="err" role="alert">{{ editDescErr() }}</p>
            </div>
            <div>
              <label>
                {{ t().prompts.owner }}
                <input
                  #editOwn
                  maxlength="100"
                  autocomplete="off"
                  [attr.aria-invalid]="!!editOwnerErr()"
                  [value]="editOwner() ?? editBase.owner"
                  (input)="editOwner.set(editOwn.value)"
                />
              </label>
              <p class="err" role="alert">{{ editOwnerErr() }}</p>
            </div>
            <app-changed [now]="editSaving.changed()" />
            <p class="err" role="alert">{{ editSaving.problem() }}</p>
            <div class="actions">
              <button type="button" class="btn" [disabled]="editSaving.working()" (click)="editing.set(false)">
                {{ t().common.cancel }}
              </button>
              <button type="submit" class="btn main" [disabled]="editSaving.working()">
                {{
                  editSaving.working()
                    ? t().common.working
                    : editSaving.changed() === null
                      ? t().edit.save
                      : t().conflict.mine
                }}
              </button>
            </div>
          </form>
        </app-dialog>
      }

      @if (rollingOut()) {
        @let envLabel = t().prompts.env[selectedEnv()];
        @let parsedPct = parsedPercent();
        <app-dialog
          [title]="t().prompts.rolloutTitle(envLabel)"
          [locked]="rolloutSaving.working()"
          (closed)="rollingOut.set(false)"
        >
          <form class="stack" (submit)="saveRollout($event)">
            <div>
              <label for="rollout-stable">{{ t().prompts.stableVersion }}</label>
              <select
                id="rollout-stable"
                #stableSel
                [value]="rolloutStable() ?? ''"
                (change)="pickStable(stableSel.value)"
              >
                <option value="">{{ t().prompts.notInUse }}</option>
                @for (ver of versionChoices(); track ver) {
                  <option [value]="ver" [selected]="rolloutStable() === ver">{{ t().prompts.version(ver) }}</option>
                }
              </select>
            </div>

            @if (rolloutStable() !== null) {
              <div>
                <label for="rollout-new">{{ t().prompts.newVersionSelect }}</label>
                <select id="rollout-new" #newSel [value]="rolloutNew() ?? ''" (change)="pickNew(newSel.value)">
                  <option value="">{{ t().prompts.noNewVersion }}</option>
                  @for (ver of newVersionChoices(); track ver) {
                    <option [value]="ver" [selected]="rolloutNew() === ver">{{ t().prompts.version(ver) }}</option>
                  }
                </select>
              </div>
            }

            @if (rolloutStable() !== null && rolloutNew() !== null) {
              <div>
                <label for="rollout-percent">{{ t().prompts.percent }}</label>
                <div class="rollout-slider">
                  <input
                    type="range"
                    min="0"
                    max="99"
                    [attr.aria-label]="t().prompts.percent"
                    [value]="parsedPct ?? 0"
                    (input)="setPercent($event)"
                  />
                  <input
                    id="rollout-percent"
                    type="number"
                    min="0"
                    max="99"
                    [attr.aria-invalid]="!!rolloutErr()"
                    [value]="rolloutPercent()"
                    (input)="setPercent($event)"
                  />
                  <span>%</span>
                </div>
                <p class="quiet small">{{ t().prompts.percentHint }}</p>
              </div>
              @if (parsedPct !== null) {
                <div class="rollout-bar" aria-hidden="true">
                  <div class="rollout-bar-stable" [style.width.%]="100 - parsedPct"></div>
                  <div class="rollout-bar-new" [style.width.%]="parsedPct"></div>
                </div>
              }
            }

            <div class="message-box">
              <strong>{{ t().prompts.rolloutNewState(envLabel, pendingStateSummary()) }}</strong>
              <span class="quiet small">{{ t().prompts.rolloutWhatHappens }}</span>
            </div>

            <p class="err" role="alert">{{ rolloutErr() }}</p>
            <app-changed [now]="rolloutSaving.changed()" />
            <p class="err" role="alert">{{ rolloutSaving.problem() }}</p>
            <div class="actions">
              <button type="button" class="btn" [disabled]="rolloutSaving.working()" (click)="rollingOut.set(false)">
                {{ t().common.cancel }}
              </button>
              <button type="submit" class="btn main" [disabled]="rolloutSaving.working()">
                {{
                  rolloutSaving.working()
                    ? t().common.working
                    : rolloutSaving.changed() === null
                      ? t().prompts.saveRollout
                      : t().conflict.mine
                }}
              </button>
            </div>
          </form>
        </app-dialog>
      }

      @if (rollingBack(); as target) {
        @let envLabel = t().prompts.env[selectedEnv()];
        <app-dialog
          [title]="t().prompts.rollbackTitle(target)"
          [locked]="rollbackSaving.working()"
          (closed)="rollingBack.set(null)"
        >
          <form class="stack" (submit)="confirmRollback($event)">
            <p>{{ t().prompts.rollbackAbout(envLabel, target) }}</p>
            <app-changed [now]="rollbackSaving.changed()" />
            <p class="err" role="alert">{{ rollbackSaving.problem() }}</p>
            <div class="actions">
              <button type="button" class="btn" [disabled]="rollbackSaving.working()" (click)="rollingBack.set(null)">
                {{ t().common.cancel }}
              </button>
              <button type="submit" class="btn main" [disabled]="rollbackSaving.working()">
                {{
                  rollbackSaving.working()
                    ? t().common.working
                    : rollbackSaving.changed() === null
                      ? t().prompts.rollbackButton(target)
                      : t().conflict.mine
                }}
              </button>
            </div>
          </form>
        </app-dialog>
      }
    }
  `,
})
export class PromptPage {
  readonly tenant = input.required<string>();
  readonly project = input.required<string>();
  readonly prompt = input.required<string>();

  private readonly api = inject(Api);
  protected readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly formatBytes = formatBytes;
  protected readonly environments = ENVIRONMENTS;

  protected readonly selectedEnv = signal<EnvName>('production');
  protected readonly promptData = resource({
    params: () => ({ tenant: this.tenant(), project: this.project(), prompt: this.prompt() }),
    loader: ({ params: path }) =>
      this.api.read('/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}', { path }),
  });

  protected readonly currentEnv = computed(() => {
    const body = this.promptData.hasValue() ? this.promptData.value().body : null;
    return body?.environments.find((e) => e.environment === this.selectedEnv()) ?? null;
  });

  protected readonly versions = new PagedList<Schema['PromptVersionSummary']>((cursor) =>
    this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}/versions', {
      path: this.path(),
      query: { Cursor: cursor },
    }),
  );

  protected readonly history = new PagedList<Schema['PromptRolloutEntry']>((cursor) =>
    this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}/environments/{environment}/history', {
      path: { ...this.path(), environment: this.selectedEnv() },
      query: { Cursor: cursor },
    }),
  );

  protected readonly versionChoices = computed(() => {
    const nums = new Set<number>(this.versions.items().map((v) => v.version));
    const data = this.promptData.hasValue() ? this.promptData.value().body : null;
    if (data && data.latest_version > 0) {
      nums.add(data.latest_version);
    }
    const env = this.currentEnv();
    if (env?.stable_version != null) {
      nums.add(env.stable_version);
    }
    if (env?.new_version != null) {
      nums.add(env.new_version);
    }
    return [...nums].sort((a, b) => b - a);
  });

  protected readonly newVersionChoices = computed(() => {
    const stable = this.rolloutStable();
    return this.versionChoices().filter((v) => v !== stable);
  });

  private generation = 0;

  // Edit details dialog state
  protected readonly editing = signal(false);
  protected readonly editDescription = signal<string | null>(null);
  protected readonly editOwner = signal<string | null>(null);
  protected readonly editDescErr = signal('');
  protected readonly editOwnerErr = signal('');
  private editEtag = '';
  protected editBase = { description: '', owner: '' };
  protected readonly editSaving = new Saving(
    this.language,
    async () => {
      const gen = this.generation;
      const path = this.path();
      const now = await this.api.read('/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}', {
        path,
      });
      if (gen === this.generation) {
        this.editEtag = now.etag ?? now.body.etag;
        this.editBase = { description: now.body.description, owner: now.body.owner };
      }
      const desc = now.body.description || '—';
      const owner = now.body.owner || '—';
      return `${desc}, ${owner}`;
    },
    (error: ApiError) => (error.status === 400 ? validationMessage(error) || undefined : undefined),
  );

  // Rollout dialog state
  protected readonly rollingOut = signal(false);
  protected readonly rolloutStable = signal<number | null>(null);
  protected readonly rolloutNew = signal<number | null>(null);
  protected readonly rolloutPercent = signal('10');
  protected readonly rolloutErr = signal('');
  private rolloutEtag = '"0"';
  protected readonly rolloutSaving = new Saving(
    this.language,
    () => this.refreshEnvEtag(),
    (error: ApiError) =>
      error.status === 409
        ? error.message || undefined
        : error.status === 400
          ? validationMessage(error) || undefined
          : undefined,
  );

  // Rollback dialog state
  protected readonly rollingBack = signal<number | null>(null);
  private rollbackEtag = '"0"';
  protected readonly rollbackSaving = new Saving(
    this.language,
    () => this.refreshRollbackEtag(),
    (error: ApiError) =>
      error.status === 409
        ? error.message || undefined
        : error.status === 400
          ? validationMessage(error) || undefined
          : undefined,
  );

  protected readonly parsedPercent = computed(() => {
    const raw = this.rolloutPercent().trim();
    if (!/^\d+$/.test(raw)) {
      return null;
    }
    const n = Number(raw);
    return n >= 0 && n <= 99 ? n : null;
  });

  protected readonly pendingStateSummary = computed(() => {
    const stable = this.rolloutStable();
    const next = this.rolloutNew();
    const pct = this.parsedPercent();
    if (stable === null) {
      return this.t().prompts.rolloutStateNone;
    }
    if (next === null) {
      return this.t().prompts.rolloutStateStable(stable);
    }
    return this.describeState(stable, next, pct ?? 0);
  });

  constructor() {
    effect(() => {
      this.account.tenantId.set(this.tenant());
      this.project();
      this.prompt();
      this.generation++;
      this.editing.set(false);
      this.rollingOut.set(false);
      this.rollingBack.set(null);
      this.editSaving.reset();
      this.rolloutSaving.reset();
      this.rollbackSaving.reset();
      void this.versions.restart();
    });
    effect(() => {
      this.tenant();
      this.project();
      this.prompt();
      this.selectedEnv();
      void this.history.restart();
    });
  }

  private path = () => ({ tenant: this.tenant(), project: this.project(), prompt: this.prompt() });

  protected describeState(stable: number | null, next: number | null, percent: number | null): string {
    if (stable == null) {
      return this.t().prompts.rolloutStateNone;
    }
    if (next != null && percent != null) {
      return this.t().prompts.rolloutStateSplit(stable, 100 - percent, next, percent);
    }
    return this.t().prompts.rolloutStateStable(stable);
  }

  protected versionShare(
    env: Schema['PromptEnvironmentView'] | null,
    version: number,
  ): { kind: 'stable' | 'new'; percent: number } | null {
    if (!env || env.stable_version == null) {
      return null;
    }
    const newPct = env.new_version != null && env.percent != null ? env.percent : 0;
    if (env.stable_version === version) {
      return { kind: 'stable', percent: 100 - newPct };
    }
    if (env.new_version === version && env.percent != null) {
      return { kind: 'new', percent: env.percent };
    }
    return null;
  }

  protected openEdit() {
    const read = this.promptData.value()!;
    this.editEtag = read.etag ?? read.body.etag;
    this.editBase = { description: read.body.description, owner: read.body.owner };
    this.editDescription.set(null);
    this.editOwner.set(null);
    this.editDescErr.set('');
    this.editOwnerErr.set('');
    this.editSaving.reset();
    this.editing.set(true);
  }

  protected async saveEdit(event: Event) {
    event.preventDefault();
    const desc = this.editDescription();
    const owner = this.editOwner();
    const badDesc =
      desc !== null && desc.length > 0 && (desc.length > 500 || desc.trim() !== desc || CONTROL.test(desc));
    const badOwner =
      owner !== null && owner.length > 0 && (owner.length > 100 || owner.trim() !== owner || CONTROL.test(owner));
    this.editDescErr.set(badDesc ? this.t().prompts.badDescription : '');
    this.editOwnerErr.set(badOwner ? this.t().prompts.badOwner : '');
    if (badDesc || badOwner) {
      return;
    }
    const change: Schema['UpdatePrompt'] = {
      ...(desc !== null && desc !== this.editBase.description && { description: desc }),
      ...(owner !== null && owner !== this.editBase.owner && { owner }),
    };
    if (Object.keys(change).length === 0) {
      this.editing.set(false);
      return;
    }
    const saved = await this.editSaving.run(() =>
      this.api.patch('/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}', change, {
        path: this.path(),
        ifMatch: this.editEtag,
      }),
    );
    if (saved) {
      this.editing.set(false);
      this.promptData.reload();
    }
  }

  protected openRollout() {
    const env = this.currentEnv();
    this.rolloutEtag = env?.etag ?? '"0"';
    const defaultStable = env?.stable_version ?? this.versionChoices()[0] ?? null;
    this.rolloutStable.set(defaultStable);
    this.rolloutNew.set(env?.new_version ?? null);
    this.rolloutPercent.set(env?.percent != null ? String(env.percent) : '10');
    this.rolloutErr.set('');
    this.rolloutSaving.reset();
    this.rollingOut.set(true);
  }

  protected pickStable(raw: string) {
    const val = raw ? Number(raw) : null;
    this.rolloutStable.set(val);
    if (val === null || this.rolloutNew() === val) {
      this.rolloutNew.set(null);
    }
    this.rolloutErr.set('');
  }

  protected pickNew(raw: string) {
    this.rolloutNew.set(raw ? Number(raw) : null);
    this.rolloutErr.set('');
  }

  protected setPercent(event: Event) {
    this.rolloutPercent.set((event.target as HTMLInputElement).value);
    this.rolloutErr.set('');
  }

  protected async saveRollout(event: Event) {
    event.preventDefault();
    const stable = this.rolloutStable();
    const next = stable === null ? null : this.rolloutNew();
    let percent: number | null = null;
    if (stable !== null && next !== null) {
      if (next === stable) {
        this.rolloutErr.set(this.t().prompts.badNewVersion);
        return;
      }
      const parsed = this.parsedPercent();
      if (parsed === null) {
        this.rolloutErr.set(this.t().prompts.badPercent);
        return;
      }
      percent = parsed;
    }
    this.rolloutErr.set('');
    const body: Schema['SetRollout'] = {
      stable_version: stable,
      new_version: next,
      percent,
    };
    const saved = await this.rolloutSaving.run(() =>
      this.api.put('/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}/environments/{environment}', body, {
        path: { ...this.path(), environment: this.selectedEnv() },
        ifMatch: this.rolloutEtag,
      }),
    );
    if (saved) {
      this.rollingOut.set(false);
      this.promptData.reload();
      void this.history.reload();
    }
  }

  protected openRollback() {
    const env = this.currentEnv();
    if (!env || env.stable_version == null) {
      return;
    }
    this.rollbackEtag = env.etag;
    this.rollbackSaving.reset();
    this.rollingBack.set(env.stable_version);
  }

  protected async confirmRollback(event: Event) {
    event.preventDefault();
    const target = this.rollingBack();
    if (target === null) {
      return;
    }
    const saved = await this.rollbackSaving.run(() =>
      this.api.put(
        '/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}/environments/{environment}',
        { stable_version: target, new_version: null, percent: null },
        { path: { ...this.path(), environment: this.selectedEnv() }, ifMatch: this.rollbackEtag },
      ),
    );
    if (saved) {
      this.rollingBack.set(null);
      this.promptData.reload();
      void this.history.reload();
    }
  }

  private async refreshEnvEtag(): Promise<string> {
    const gen = this.generation;
    const envName = this.selectedEnv();
    const path = this.path();
    const now = await this.api.read('/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}', {
      path,
    });
    const env = now.body.environments.find((e) => e.environment === envName);
    if (gen === this.generation && envName === this.selectedEnv()) {
      this.rolloutEtag = env?.etag ?? '"0"';
    }
    return this.describeState(env?.stable_version ?? null, env?.new_version ?? null, env?.percent ?? null);
  }

  private async refreshRollbackEtag(): Promise<string> {
    const gen = this.generation;
    const envName = this.selectedEnv();
    const path = this.path();
    const now = await this.api.read('/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}', {
      path,
    });
    const env = now.body.environments.find((e) => e.environment === envName);
    if (gen === this.generation && envName === this.selectedEnv()) {
      this.rollbackEtag = env?.etag ?? '"0"';
    }
    return this.describeState(env?.stable_version ?? null, env?.new_version ?? null, env?.percent ?? null);
  }
}
