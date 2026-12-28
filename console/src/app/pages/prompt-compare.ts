import { Component, computed, effect, inject, input, resource, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { formatBytes } from '../core/template';
import { Problem } from '../ui/problem';

@Component({
  selector: 'app-prompt-compare',
  imports: [Problem, RouterLink],
  template: `
    @if (overview.error(); as error) {
      <div class="road"><app-problem [error]="error" (again)="overview.reload()" /></div>
    } @else if (!overview.hasValue()) {
      <div class="road">
        <p role="status">{{ t().common.loading }}</p>
      </div>
    } @else {
      @let info = overview.value();
      <div class="road">
        <div class="grow">
          <a class="back" [routerLink]="['/tenants', tenant(), 'projects', project(), 'prompts', prompt()]">{{
            info.prompt.name
          }}</a>
          <h1>{{ t().prompts.compareTitle }}</h1>
        </div>
        @if (info.versions.length >= 2) {
          <div class="row">
            <div>
              <label for="compare-a">{{ t().prompts.versionA }}</label>
              <select
                id="compare-a"
                #selA
                data-testid="compare-a"
                [value]="selectedA() ?? ''"
                (change)="pick('a', selA.value)"
              >
                @for (v of info.versions; track v.version) {
                  <option [value]="v.version" [selected]="selectedA() === v.version">
                    {{ t().prompts.version(v.version) }}
                  </option>
                }
              </select>
            </div>
            <div>
              <label for="compare-b">{{ t().prompts.versionB }}</label>
              <select
                id="compare-b"
                #selB
                data-testid="compare-b"
                [value]="selectedB() ?? ''"
                (change)="pick('b', selB.value)"
              >
                @for (v of info.versions; track v.version) {
                  <option [value]="v.version" [selected]="selectedB() === v.version">
                    {{ t().prompts.version(v.version) }}
                  </option>
                }
              </select>
            </div>
          </div>
        }
      </div>

      <div class="body wide">
        @if (info.versions.length < 2) {
          <p class="quiet">{{ t().prompts.compareNeedTwo }}</p>
        } @else if (left.error() || right.error()) {
          <app-problem [error]="left.error() ?? right.error()" (again)="reloadSides()" />
        } @else if (!left.hasValue() || !right.hasValue()) {
          <p role="status">{{ t().common.loading }}</p>
        } @else {
          @let va = left.value();
          @let vb = right.value();
          @if (va.version === vb.version) {
            <p class="note" role="status">{{ t().prompts.sameVersionSelected }}</p>
          }

          <div class="row">
            <span>{{ t().prompts.sizeDiff(sizeDiffText(va.snapshot_bytes, vb.snapshot_bytes)) }}</span>
            @if (addedVars().length > 0) {
              <div class="row tight">
                <span class="quiet">{{ t().prompts.addedVars }}:</span>
                @for (v of addedVars(); track v) {
                  <span class="tag go mono">{{ v }}</span>
                }
              </div>
            }
            @if (removedVars().length > 0) {
              <div class="row tight">
                <span class="quiet">{{ t().prompts.removedVars }}:</span>
                @for (v of removedVars(); track v) {
                  <span class="tag warn mono">{{ v }}</span>
                }
              </div>
            }
          </div>

          <div class="compare-grid" data-testid="compare-grid">
            @for (side of [va, vb]; track $index; let sideIdx = $index) {
              @let other = sideIdx === 0 ? vb : va;
              <section class="stack">
                <div class="message-box">
                  <h2>{{ t().prompts.version(side.version) }}</h2>
                  <p class="quiet small">{{ side.note || '—' }}</p>
                  <p class="quiet small">
                    {{ formatBytes(side.snapshot_bytes) }} · {{ language.date(side.created_at) }},
                    {{ language.time(side.created_at) }} UTC
                  </p>
                  <div class="row tight">
                    @for (v of side.variables; track v) {
                      <span class="tag mono">{{ v }}</span>
                    } @empty {
                      <span class="quiet small">{{ t().prompts.noVariables }}</span>
                    }
                  </div>
                </div>
                @for (msg of side.messages; track $index; let i = $index) {
                  @let differs = messageDiffers(msg, other.messages[i]);
                  <div class="message-box" [class.changed]="differs">
                    <div class="row between">
                      <strong>{{ t().prompts.roles[msg.role] ?? msg.role }}</strong>
                      @if (differs) {
                        <span class="tag warn">{{ t().prompts.diffBadge }}</span>
                      }
                    </div>
                    <div class="preview-text mono">{{ msg.content }}</div>
                  </div>
                }
              </section>
            }
          </div>
        }
      </div>
    }
  `,
})
export class PromptComparePage {
  readonly tenant = input.required<string>();
  readonly project = input.required<string>();
  readonly prompt = input.required<string>();
  readonly a = input<string>();
  readonly b = input<string>();

  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly formatBytes = formatBytes;

  protected readonly overview = resource({
    params: () => ({ tenant: this.tenant(), project: this.project(), prompt: this.prompt() }),
    loader: async ({ params: path }) => {
      const [prompt, versions] = await Promise.all([
        this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}', { path }),
        this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}/versions', { path }),
      ]);
      return { prompt, versions: versions.items };
    },
  });

  protected readonly selectedA = signal<number | null>(null);
  protected readonly selectedB = signal<number | null>(null);

  protected readonly left = resource({
    params: () => {
      const v = this.selectedA();
      return v != null
        ? { tenant: this.tenant(), project: this.project(), prompt: this.prompt(), version: String(v) }
        : undefined;
    },
    loader: ({ params: path }) =>
      this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}/versions/{version}', { path }),
  });

  protected readonly right = resource({
    params: () => {
      const v = this.selectedB();
      return v != null
        ? { tenant: this.tenant(), project: this.project(), prompt: this.prompt(), version: String(v) }
        : undefined;
    },
    loader: ({ params: path }) =>
      this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/prompts/{prompt}/versions/{version}', { path }),
  });

  protected readonly addedVars = computed(() => {
    if (!this.left.hasValue() || !this.right.hasValue()) {
      return [];
    }
    const leftSet = new Set(this.left.value().variables);
    return this.right.value().variables.filter((v) => !leftSet.has(v));
  });

  protected readonly removedVars = computed(() => {
    if (!this.left.hasValue() || !this.right.hasValue()) {
      return [];
    }
    const rightSet = new Set(this.right.value().variables);
    return this.left.value().variables.filter((v) => !rightSet.has(v));
  });

  constructor() {
    effect(() => this.account.tenantId.set(this.tenant()));
    effect(() => {
      if (!this.overview.hasValue()) {
        return;
      }
      const versions = this.overview.value().versions;
      if (versions.length < 2) {
        this.selectedA.set(null);
        this.selectedB.set(null);
        return;
      }
      const valid = new Set(versions.map((v) => v.version));
      const qa = Number(this.a());
      const qb = Number(this.b());
      this.selectedA.set(valid.has(qa) ? qa : versions[1].version);
      this.selectedB.set(valid.has(qb) ? qb : versions[0].version);
    });
  }

  protected pick(side: 'a' | 'b', raw: string) {
    const num = Number(raw);
    if (!Number.isInteger(num) || num < 1) {
      return;
    }
    if (side === 'a') {
      this.selectedA.set(num);
    } else {
      this.selectedB.set(num);
    }
    void this.router.navigate([], {
      queryParams: { a: this.selectedA(), b: this.selectedB() },
      replaceUrl: true,
    });
  }

  protected reloadSides() {
    this.left.reload();
    this.right.reload();
  }

  protected messageDiffers(a: Schema['PromptMessage'], b: Schema['PromptMessage'] | undefined): boolean {
    return !b || a.role !== b.role || a.content !== b.content;
  }

  protected sizeDiffText(aBytes: number, bBytes: number): string {
    const diff = bBytes - aBytes;
    if (diff > 0) {
      return `+${formatBytes(diff)}`;
    }
    return formatBytes(diff);
  }
}
