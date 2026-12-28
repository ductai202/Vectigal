import { Component, computed, effect, inject, input, resource, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, ApiError, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { PagedList } from '../core/paged-list';
import { Dialog } from '../ui/dialog';
import { Problem } from '../ui/problem';
import {
  formatLatency,
  MAX_EVALUATION_BYTES,
  runOptionLabel,
  shortHash,
  validationMessage,
} from './evaluation-helpers';

@Component({
  selector: 'app-evaluations',
  imports: [Dialog, Problem, RouterLink],
  template: `
    <div class="road">
      <div class="row between">
        <div class="grow">
          <a class="back" [routerLink]="['/tenants', tenant(), 'projects', project()]">{{ projectName() }}</a>
          <h1>{{ t().evaluations.title }}</h1>
          <p>{{ t().evaluations.about }}</p>
        </div>
        @if (account.mayEdit()) {
          <button type="button" class="btn main" data-testid="upload-evaluation" (click)="openUpload()">
            {{ t().evaluations.upload }}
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
          <h2>{{ t().evaluations.emptyTitle }}</h2>
          <p class="quiet">{{ t().evaluations.empty }}</p>
        </div>
      } @else {
        <section class="eval-compare-bar" data-testid="compare-selector">
          <h2>{{ t().evaluations.compareHeading }}</h2>
          @if (!hasComparable()) {
            <p class="quiet" data-testid="compare-unavailable">{{ t().evaluations.compareNeedTwoSameHash }}</p>
            <div>
              <button type="button" class="btn" data-testid="compare-runs" disabled>
                {{ t().evaluations.compareAction }}
              </button>
            </div>
          } @else {
            <div class="eval-compare-fields">
              <div>
                <label for="eval-baseline">{{ t().evaluations.compareBaseline }}</label>
                <select
                  id="eval-baseline"
                  #baseSel
                  data-testid="compare-baseline"
                  [value]="selectedBaseline()"
                  (change)="pickBaseline(baseSel.value)"
                >
                  @for (run of comparableRuns(); track run.id) {
                    <option [value]="run.id" [selected]="selectedBaseline() === run.id">
                      {{ optionLabel(run) }}
                    </option>
                  }
                </select>
              </div>
              <div>
                <label for="eval-candidate">{{ t().evaluations.compareCandidate }}</label>
                <select
                  id="eval-candidate"
                  #candSel
                  data-testid="compare-candidate"
                  [value]="selectedCandidate()"
                  (change)="candidateId.set(candSel.value)"
                >
                  @for (run of candidateChoices(); track run.id) {
                    <option [value]="run.id" [selected]="selectedCandidate() === run.id">
                      {{ optionLabel(run) }}
                    </option>
                  }
                </select>
              </div>
              <button
                type="button"
                class="btn"
                data-testid="compare-runs"
                [disabled]="!canCompare()"
                (click)="goCompare()"
              >
                {{ t().evaluations.compareAction }}
              </button>
            </div>
          }
        </section>

        <div
          class="card"
          tabindex="0"
          role="region"
          [attr.aria-label]="t().evaluations.title"
          data-testid="evaluations-table"
        >
          <table>
            <thead>
              <tr>
                <th scope="col">{{ t().evaluations.testSet }}</th>
                <th scope="col">{{ t().evaluations.modelPrompt }}</th>
                <th scope="col">{{ t().evaluations.results }}</th>
                <th scope="col">{{ t().evaluations.costFromLedger }}</th>
                <th scope="col">{{ t().evaluations.medianLatency }}</th>
                <th scope="col">{{ t().evaluations.uploaded }}</th>
              </tr>
            </thead>
            <tbody>
              @for (item of list.items(); track item.id) {
                <tr>
                  <th scope="row">
                    <div class="row tight">
                      <a [routerLink]="['/tenants', tenant(), 'projects', project(), 'evaluations', item.id]">{{
                        item.test_set_name
                      }}</a>
                      @if (item.incomplete) {
                        <span class="tag warn">{{ t().evaluations.incomplete }}</span>
                      }
                    </div>
                    <div class="mono quiet small" [title]="item.test_set_sha256">
                      {{ shortHash(item.test_set_sha256) }}
                    </div>
                  </th>
                  <td>
                    <div class="mono">{{ item.model }}</div>
                    @if (item.prompt_id || item.prompt_version != null) {
                      <div class="quiet small">
                        @if (item.prompt_id) {
                          <span class="mono">{{ item.prompt_id }}</span>
                        }
                        @if (item.prompt_version != null) {
                          {{ t().prompts.versionShort(item.prompt_version) }}
                        }
                        @if (item.prompt_environment) {
                          · {{ t().prompts.env[item.prompt_environment] ?? item.prompt_environment }}
                        }
                      </div>
                    }
                  </td>
                  <td>
                    <div class="row tight">
                      <span class="tag go">{{ t().evaluations.passedCount(item.passed_cases) }}</span>
                      @if (item.failed_cases > 0) {
                        <span class="tag warn">{{ t().evaluations.failedCount(item.failed_cases) }}</span>
                      }
                      @if (item.error_cases > 0) {
                        <span class="tag error">{{ t().evaluations.errorCount(item.error_cases) }}</span>
                      }
                    </div>
                  </td>
                  <td class="nowrap">
                    <div>{{ language.money(item.cost_micro_usd) }}</div>
                    <div class="quiet small">
                      {{ t().evaluations.requestsFound(item.cost_requests_found, item.total_requests) }}
                    </div>
                  </td>
                  <td class="nowrap">{{ formatLatency(item.median_latency_ms, language) }}</td>
                  <td class="nowrap">
                    <div>
                      @if (account.isMe(item.uploader_issuer, item.uploader_subject)) {
                        {{ t().members.you }}
                      } @else {
                        <span class="mono">{{ item.uploader_subject }}</span>
                      }
                    </div>
                    <div class="quiet small">
                      {{ language.date(item.created_at) }}, {{ language.time(item.created_at) }} UTC
                    </div>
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
    </div>

    @if (uploading()) {
      <app-dialog [title]="t().evaluations.uploadTitle" [locked]="working()" (closed)="closeUpload()">
        <form class="stack" (submit)="submitUpload($event)">
          <div>
            <label for="eval-file">{{ t().evaluations.uploadFile }}</label>
            <input
              id="eval-file"
              type="file"
              accept=".json,application/json"
              data-testid="upload-file-input"
              [disabled]="working()"
              (change)="pickFile($event)"
            />
            <p class="quiet small">{{ t().evaluations.uploadFileHint }}</p>
          </div>
          <div>
            <label for="eval-json">{{ t().evaluations.uploadJson }}</label>
            <textarea
              id="eval-json"
              #jsonField
              class="code eval-upload-text"
              rows="10"
              spellcheck="false"
              data-testid="upload-json-input"
              aria-describedby="eval-json-hint eval-upload-err"
              [attr.aria-invalid]="!!uploadError()"
              [value]="jsonText()"
              [disabled]="working()"
              (input)="setJsonText(jsonField.value)"
            ></textarea>
            <p id="eval-json-hint" class="quiet small">{{ t().evaluations.uploadJsonHint }}</p>
          </div>
          <p id="eval-upload-err" class="err" role="alert">{{ uploadError() }}</p>
          <p class="err" role="alert">{{ problem() }}</p>
          <div class="actions">
            <button type="button" class="btn" [disabled]="working()" (click)="closeUpload()">
              {{ t().common.cancel }}
            </button>
            <button type="submit" class="btn main" data-testid="upload-submit" [disabled]="working()">
              {{ working() ? t().common.working : t().evaluations.uploadSubmit }}
            </button>
          </div>
        </form>
      </app-dialog>
    }
  `,
})
export class EvaluationsPage {
  readonly tenant = input.required<string>();
  readonly project = input.required<string>();

  private readonly api = inject(Api);
  private readonly router = inject(Router);
  protected readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly shortHash = shortHash;
  protected readonly formatLatency = formatLatency;

  protected readonly projectInfo = resource({
    params: () => ({ tenant: this.tenant(), project: this.project() }),
    loader: ({ params: path }) => this.api.get('/admin/v1/tenants/{tenant}/projects/{project}', { path }),
  });
  protected readonly projectName = computed(() =>
    this.projectInfo.hasValue() ? this.projectInfo.value().name : this.project(),
  );

  protected readonly list = new PagedList<Schema['EvaluationSummary']>((cursor) =>
    this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/evaluations', {
      path: { tenant: this.tenant(), project: this.project() },
      query: { Cursor: cursor },
    }),
  );

  protected readonly comparableRuns = computed(() => {
    const counts = new Map<string, number>();
    for (const item of this.list.items()) {
      counts.set(item.test_set_sha256, (counts.get(item.test_set_sha256) ?? 0) + 1);
    }
    return this.list.items().filter((item) => (counts.get(item.test_set_sha256) ?? 0) >= 2);
  });

  protected readonly hasComparable = computed(() => this.comparableRuns().length >= 2);

  protected readonly baselineId = signal('');
  protected readonly candidateId = signal('');

  protected readonly selectedBaseline = computed(() => {
    const runs = this.comparableRuns();
    if (runs.length < 2) {
      return '';
    }
    const current = this.baselineId();
    if (current && runs.some((r) => r.id === current)) {
      return current;
    }
    const firstHash = runs[0].test_set_sha256;
    const sameHash = runs.filter((r) => r.test_set_sha256 === firstHash);
    return sameHash[1]?.id ?? runs[0].id;
  });

  protected readonly candidateChoices = computed(() => {
    const baseId = this.selectedBaseline();
    const base = this.comparableRuns().find((r) => r.id === baseId);
    if (!base) {
      return [];
    }
    return this.comparableRuns().filter((r) => r.test_set_sha256 === base.test_set_sha256 && r.id !== base.id);
  });

  protected readonly selectedCandidate = computed(() => {
    const choices = this.candidateChoices();
    if (choices.length === 0) {
      return '';
    }
    const current = this.candidateId();
    if (current && choices.some((r) => r.id === current)) {
      return current;
    }
    return choices[0].id;
  });

  protected readonly canCompare = computed(() => {
    const base = this.selectedBaseline();
    const cand = this.selectedCandidate();
    return !!base && !!cand && base !== cand;
  });

  private generation = 0;
  private fileReadGen = 0;
  protected readonly uploading = signal(false);
  protected readonly working = signal(false);
  protected readonly jsonText = signal('');
  protected readonly uploadError = signal('');
  protected readonly problem = signal('');

  constructor() {
    effect(() => {
      this.account.tenantId.set(this.tenant());
      this.project();
      this.generation++;
      this.fileReadGen++;
      this.uploading.set(false);
      this.working.set(false);
      this.jsonText.set('');
      this.uploadError.set('');
      this.problem.set('');
      this.baselineId.set('');
      this.candidateId.set('');
      void this.list.restart();
    });
  }

  protected optionLabel(run: Schema['EvaluationSummary']): string {
    return runOptionLabel(run, this.language, this.t());
  }

  protected pickBaseline(id: string) {
    this.baselineId.set(id);
    this.candidateId.set('');
  }

  protected goCompare() {
    if (!this.canCompare()) {
      return;
    }
    void this.router.navigate([
      '/tenants',
      this.tenant(),
      'projects',
      this.project(),
      'evaluations',
      this.selectedBaseline(),
      'compare',
      this.selectedCandidate(),
    ]);
  }

  protected openUpload() {
    this.fileReadGen++;
    this.jsonText.set('');
    this.uploadError.set('');
    this.problem.set('');
    this.uploading.set(true);
  }

  protected closeUpload() {
    this.fileReadGen++;
    this.uploading.set(false);
  }

  protected setJsonText(value: string) {
    this.fileReadGen++;
    this.jsonText.set(value);
    this.uploadError.set('');
    this.problem.set('');
  }

  protected async pickFile(event: Event) {
    const inputEl = event.target as HTMLInputElement;
    const file = inputEl.files?.[0];
    if (!file) {
      return;
    }
    this.fileReadGen++;
    this.uploadError.set('');
    this.problem.set('');
    if (file.size > MAX_EVALUATION_BYTES) {
      this.jsonText.set('');
      this.uploadError.set(this.t().evaluations.tooLarge);
      return;
    }
    const gen = this.generation;
    const readGen = this.fileReadGen;
    const text = await file.text();
    if (gen !== this.generation || readGen !== this.fileReadGen || !this.uploading()) {
      return;
    }
    this.jsonText.set(text);
  }

  protected async submitUpload(event: Event) {
    event.preventDefault();
    this.uploadError.set('');
    this.problem.set('');

    const raw = this.jsonText().trim();
    if (!raw) {
      this.uploadError.set(this.t().evaluations.emptyJson);
      return;
    }
    if (new TextEncoder().encode(raw).length > MAX_EVALUATION_BYTES) {
      this.uploadError.set(this.t().evaluations.tooLarge);
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.uploadError.set(this.t().evaluations.badJson);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.uploadError.set(this.t().evaluations.badJson);
      return;
    }

    const [tenant, project] = [this.tenant(), this.project()];
    const gen = this.generation;
    this.working.set(true);
    try {
      await this.api.post(
        '/admin/v1/tenants/{tenant}/projects/{project}/evaluations',
        parsed as Schema['UploadEvaluation'],
        { path: { tenant, project } },
      );
      if (gen !== this.generation || this.tenant() !== tenant || this.project() !== project) {
        return;
      }
      this.fileReadGen++;
      this.uploading.set(false);
      this.jsonText.set('');
      void this.list.reload();
    } catch (error) {
      if (gen !== this.generation || this.tenant() !== tenant || this.project() !== project) {
        return;
      }
      if (error instanceof ApiError && error.status === 413) {
        this.problem.set(error.message || this.t().evaluations.tooLarge);
      } else if (error instanceof ApiError && error.status === 400) {
        this.problem.set(validationMessage(error) || this.t().problem.invalid);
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
