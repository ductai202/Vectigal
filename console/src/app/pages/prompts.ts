import { Component, computed, effect, inject, input, resource, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, ApiError, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { PagedList } from '../core/paged-list';
import { formatBytes } from '../core/template';
import { Dialog } from '../ui/dialog';
import { Problem } from '../ui/problem';

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CONTROL = /[\x00-\x1f\x7f]/;

@Component({
  selector: 'app-prompts',
  imports: [Dialog, Problem, RouterLink],
  template: `
    <div class="road">
      <div class="row between">
        <div class="grow">
          <a class="back" [routerLink]="['/tenants', tenant(), 'projects', project()]">{{ projectName() }}</a>
          <h1>{{ t().prompts.title }}</h1>
          <p>{{ t().prompts.about }}</p>
        </div>
        @if (account.mayEdit()) {
          <button type="button" class="btn main" data-testid="create-prompt" (click)="start()">
            {{ t().prompts.create }}
          </button>
        }
      </div>
    </div>
    <div class="body wide">
      @if (list.state() === 'failed') {
        <app-problem [error]="list.error()" (again)="list.reload()" />
      } @else if (list.state() === 'loading') {
        <p role="status">{{ t().common.loading }}</p>
      } @else if (list.items().length === 0) {
        <div class="stack">
          <h2>{{ t().prompts.emptyTitle }}</h2>
          <p class="quiet">{{ t().prompts.empty }}</p>
        </div>
      } @else {
        <div class="card" tabindex="0" role="region" [attr.aria-label]="t().prompts.title" data-testid="prompts-table">
          <table>
            <thead>
              <tr>
                <th scope="col">{{ t().prompts.prompt }}</th>
                <th scope="col">{{ t().prompts.owner }}</th>
                <th scope="col">{{ t().prompts.env['production'] }}</th>
                <th scope="col">{{ t().prompts.env['staging'] }}</th>
                <th scope="col">{{ t().prompts.latest }}</th>
              </tr>
            </thead>
            <tbody>
              @for (item of list.items(); track item.id) {
                @let prod = envFor(item, 'production');
                @let staging = envFor(item, 'staging');
                <tr>
                  <th scope="row">
                    <a [routerLink]="['/tenants', tenant(), 'projects', project(), 'prompts', item.id]">{{
                      item.name
                    }}</a>
                    @if (item.description) {
                      <div class="quiet small">{{ item.description }}</div>
                    }
                  </th>
                  <td>{{ item.owner || '—' }}</td>
                  <td>
                    @if (!prod || prod.stable_version == null) {
                      <span class="tag">{{ t().prompts.notInUse }}</span>
                    } @else if (prod.new_version != null && prod.percent != null) {
                      {{ t().prompts.version(prod.stable_version) }},
                      <span class="tag wait">{{ t().prompts.splitTag(prod.new_version, prod.percent) }}</span>
                    } @else {
                      {{ t().prompts.version(prod.stable_version) }}
                    }
                  </td>
                  <td>
                    @if (!staging || staging.stable_version == null) {
                      <span class="tag">{{ t().prompts.notInUse }}</span>
                    } @else if (staging.new_version != null && staging.percent != null) {
                      {{ t().prompts.version(staging.stable_version) }},
                      <span class="tag wait">{{ t().prompts.splitTag(staging.new_version, staging.percent) }}</span>
                    } @else {
                      {{ t().prompts.version(staging.stable_version) }}
                    }
                  </td>
                  <td class="nowrap">
                    {{ item.latest_version > 0 ? t().prompts.version(item.latest_version) : t().prompts.noVersions }}
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        @if (list.next()) {
          <button type="button" class="btn" (click)="list.more()">{{ t().common.more }}</button>
        }
      }
      @if (bytes(); as b) {
        <p class="quiet" data-testid="prompt-bytes">
          {{ t().prompts.bytesUsage(formatBytes(b.used), formatBytes(b.limit)) }}
        </p>
      }
    </div>

    @if (creating()) {
      <app-dialog [title]="t().prompts.createTitle" [locked]="working()" (closed)="creating.set(false)">
        <form class="stack" (submit)="create($event)">
          <div>
            <label>
              {{ t().common.name }}
              <input
                #nameInput
                class="mono"
                maxlength="64"
                autocomplete="off"
                spellcheck="false"
                aria-describedby="prompt-name-hint prompt-name-err"
                [attr.aria-invalid]="!!nameError()"
                [value]="name()"
                (input)="name.set(nameInput.value)"
              />
            </label>
            <p id="prompt-name-hint" class="quiet small">{{ t().prompts.nameHint }}</p>
            <p id="prompt-name-err" class="err" role="alert">{{ nameError() }}</p>
          </div>
          <div>
            <label>
              {{ t().prompts.description }}
              <input
                #descInput
                maxlength="500"
                autocomplete="off"
                aria-describedby="prompt-desc-hint prompt-desc-err"
                [attr.aria-invalid]="!!descError()"
                [value]="description()"
                (input)="description.set(descInput.value)"
              />
            </label>
            <p id="prompt-desc-hint" class="quiet small">{{ t().prompts.descriptionHint }}</p>
            <p id="prompt-desc-err" class="err" role="alert">{{ descError() }}</p>
          </div>
          <div>
            <label>
              {{ t().prompts.owner }}
              <input
                #ownerInput
                maxlength="100"
                autocomplete="off"
                aria-describedby="prompt-owner-hint prompt-owner-err"
                [attr.aria-invalid]="!!ownerError()"
                [value]="owner()"
                (input)="owner.set(ownerInput.value)"
              />
            </label>
            <p id="prompt-owner-hint" class="quiet small">{{ t().prompts.ownerHint }}</p>
            <p id="prompt-owner-err" class="err" role="alert">{{ ownerError() }}</p>
          </div>
          <p class="err" role="alert">{{ problem() }}</p>
          <div class="actions">
            <button type="button" class="btn" [disabled]="working()" (click)="creating.set(false)">
              {{ t().common.cancel }}
            </button>
            <button type="submit" class="btn main" [disabled]="working()">
              {{ working() ? t().common.working : t().prompts.create }}
            </button>
          </div>
        </form>
      </app-dialog>
    }
  `,
})
export class PromptsPage {
  readonly tenant = input.required<string>();
  readonly project = input.required<string>();

  private readonly api = inject(Api);
  private readonly router = inject(Router);
  protected readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly formatBytes = formatBytes;

  protected readonly projectInfo = resource({
    params: () => ({ tenant: this.tenant(), project: this.project() }),
    loader: ({ params: path }) => this.api.get('/admin/v1/tenants/{tenant}/projects/{project}', { path }),
  });
  protected readonly projectName = computed(() =>
    this.projectInfo.hasValue() ? this.projectInfo.value().name : this.project(),
  );
  protected readonly bytes = signal<{ used: number; limit: number } | null>(null);
  protected readonly list = new PagedList<Schema['PromptSummary']>(async (cursor) => {
    const gen = this.generation;
    const page = await this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/prompts', {
      path: { tenant: this.tenant(), project: this.project() },
      query: { Cursor: cursor },
    });
    if (gen === this.generation) {
      this.bytes.set({ used: page.tenant_prompt_bytes, limit: page.tenant_prompt_bytes_limit });
    }
    return page;
  });

  private generation = 0;
  protected readonly creating = signal(false);
  protected readonly working = signal(false);
  protected readonly name = signal('');
  protected readonly description = signal('');
  protected readonly owner = signal('');
  protected readonly nameError = signal('');
  protected readonly descError = signal('');
  protected readonly ownerError = signal('');
  protected readonly problem = signal('');

  constructor() {
    effect(() => {
      this.account.tenantId.set(this.tenant());
      this.project();
      this.generation++;
      this.bytes.set(null);
      this.creating.set(false);
      this.working.set(false);
      this.problem.set('');
      void this.list.restart();
    });
  }

  protected envFor(item: Schema['PromptSummary'], name: string) {
    return item.environments.find((e) => e.environment === name);
  }

  protected start() {
    this.name.set('');
    this.description.set('');
    this.owner.set('');
    this.nameError.set('');
    this.descError.set('');
    this.ownerError.set('');
    this.problem.set('');
    this.creating.set(true);
  }

  protected async create(event: Event) {
    event.preventDefault();
    const name = this.name();
    const description = this.description();
    const owner = this.owner();
    const badName = !NAME.test(name);
    const badDesc =
      description.length > 0 &&
      (description.length > 500 || description.trim() !== description || CONTROL.test(description));
    const badOwner = owner.length > 0 && (owner.length > 100 || owner.trim() !== owner || CONTROL.test(owner));
    this.nameError.set(badName ? this.t().prompts.badName : '');
    this.descError.set(badDesc ? this.t().prompts.badDescription : '');
    this.ownerError.set(badOwner ? this.t().prompts.badOwner : '');
    if (badName || badDesc || badOwner) {
      return;
    }

    const [tenant, project] = [this.tenant(), this.project()];
    const gen = this.generation;
    this.problem.set('');
    this.working.set(true);
    try {
      const body: Schema['CreatePrompt'] = {
        name,
        ...(description ? { description } : {}),
        ...(owner ? { owner } : {}),
      };
      const created = await this.api.post('/admin/v1/tenants/{tenant}/projects/{project}/prompts', body, {
        path: { tenant, project },
      });
      if (gen !== this.generation || this.tenant() !== tenant || this.project() !== project) {
        return;
      }
      this.creating.set(false);
      await this.router.navigate(['/tenants', tenant, 'projects', project, 'prompts', created.id]);
    } catch (error) {
      if (gen !== this.generation || this.tenant() !== tenant || this.project() !== project) {
        return;
      }
      if (error instanceof ApiError && error.status === 409) {
        this.problem.set(error.message || this.t().prompts.conflict);
      } else if (error instanceof ApiError && error.status === 400) {
        this.problem.set(Object.values(error.fields).flat()[0] || error.message || this.t().prompts.badName);
      } else {
        this.problem.set(this.language.problem(error));
      }
    } finally {
      if (gen === this.generation) {
        this.working.set(false);
      }
    }
  }
}
