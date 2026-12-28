import { Component, computed, effect, inject, input, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { Problem } from '../ui/problem';
import {
  caseRequestIds,
  checkKindLabel,
  formatLatency,
  runOptionLabel,
  shortHash,
  statusTagClass,
  statusText,
  summarizeCaseChecks,
} from './evaluation-helpers';

@Component({
  selector: 'app-evaluation',
  imports: [Problem, RouterLink],
  template: `
    @if (evaluationData.error(); as error) {
      <div class="road"><app-problem [error]="error" (again)="evaluationData.reload()" /></div>
    } @else if (!evaluationData.hasValue()) {
      <div class="road">
        <p role="status">{{ t().common.loading }}</p>
      </div>
    } @else {
      @let data = evaluationData.value();
      <div class="road">
        <div class="row between">
          <div class="grow">
            <a class="back" [routerLink]="['/tenants', tenant(), 'projects', project(), 'evaluations']">{{
              t().evaluations.title
            }}</a>
            <h1>{{ data.test_set_name }}</h1>
            <p>
              <span class="mono">{{ data.model }}</span>
              @if (data.prompt_id) {
                ·
                <a [routerLink]="promptLink(data.prompt_id)"
                  ><span class="mono">{{ data.prompt_id }}</span></a
                >
              }
              @if (data.prompt_version != null) {
                {{ t().prompts.versionShort(data.prompt_version) }}
              }
              @if (data.prompt_environment) {
                ({{ t().prompts.env[data.prompt_environment] ?? data.prompt_environment }})
              }
              · <span class="mono" [title]="data.test_set_sha256">{{ shortHash(data.test_set_sha256) }}</span> ·
              {{ t().evaluations.repeatNote(data.repeat) }}
            </p>
            <p class="small">
              @if (account.isMe(data.uploader_issuer, data.uploader_subject)) {
                {{ t().members.you }}
              } @else {
                <span class="mono">{{ data.uploader_subject }}</span>
              }
              · {{ language.date(data.created_at) }}, {{ language.time(data.created_at) }} UTC
            </p>
          </div>
          @if (otherRuns().length > 0) {
            <div class="row tight end" data-testid="compare-with-control">
              <div>
                <label for="compare-with">{{ t().evaluations.compareWith }}</label>
                <select
                  id="compare-with"
                  #otherSel
                  data-testid="compare-with-select"
                  [value]="selectedOther()"
                  (change)="pickedOther.set(otherSel.value)"
                >
                  @for (run of otherRuns(); track run.id) {
                    <option [value]="run.id" [selected]="selectedOther() === run.id">
                      {{ optionLabel(run) }}
                    </option>
                  }
                </select>
              </div>
              <a
                class="btn main"
                data-testid="compare-with-button"
                [routerLink]="[
                  '/tenants',
                  tenant(),
                  'projects',
                  project(),
                  'evaluations',
                  evaluation(),
                  'compare',
                  selectedOther(),
                ]"
                >{{ t().evaluations.compareWithButton }}</a
              >
            </div>
          }
        </div>

        @if (data.incomplete) {
          <p class="note" role="status" data-testid="incomplete-banner">
            {{ t().evaluations.incompleteWarning(data.stop_reason) }}
          </p>
        }

        <dl class="facts" data-testid="evaluation-facts">
          <div>
            <dt>{{ t().evaluations.passed }}</dt>
            <dd>
              {{ language.number(data.passed_cases) }}
              <div class="eval-fact-sub">{{ t().evaluations.passedOfTotal(data.passed_cases, data.total_cases) }}</div>
            </dd>
          </div>
          <div>
            <dt>{{ t().evaluations.failed }}</dt>
            <dd>{{ language.number(data.failed_cases) }}</dd>
          </div>
          <div>
            <dt>{{ t().evaluations.error }}</dt>
            <dd>{{ language.number(data.error_cases) }}</dd>
          </div>
          <div>
            <dt>{{ t().evaluations.costFromLedger }}</dt>
            <dd>
              {{ language.money(data.cost_micro_usd) }}
              <div class="eval-fact-sub">
                {{ t().evaluations.requestsFoundOf(data.cost_requests_found, data.total_requests) }}
              </div>
            </dd>
          </div>
          <div>
            <dt>{{ t().evaluations.medianLatency }}</dt>
            <dd>{{ formatLatency(data.median_latency_ms, language) }}</dd>
          </div>
        </dl>
      </div>

      <div class="body wide">
        <section class="stack wide">
          <h2>{{ t().evaluations.casesTitle }}</h2>
          <div
            class="card"
            tabindex="0"
            role="region"
            [attr.aria-label]="t().evaluations.casesTitle"
            data-testid="cases-table"
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">{{ t().evaluations.caseId }}</th>
                  <th scope="col">{{ t().common.status }}</th>
                  <th scope="col">{{ t().evaluations.runs }}</th>
                  <th scope="col">{{ t().evaluations.medianLatency }}</th>
                  <th scope="col">{{ t().evaluations.checks }}</th>
                  <th scope="col">{{ t().evaluations.requestIds }}</th>
                </tr>
              </thead>
              <tbody>
                @for (row of caseRows(); track row.item.id) {
                  <tr>
                    <th scope="row">
                      <span class="mono">{{ row.item.id }}</span>
                    </th>
                    <td class="nowrap">
                      <span class="tag" [class]="statusTagClass(row.item.status)">{{
                        statusText(row.item.status, t())
                      }}</span>
                    </td>
                    <td class="nowrap">
                      <span>{{ row.item.passed_runs }}/{{ row.item.runs.length }}</span>
                      @if (row.item.error_runs > 0) {
                        <div>
                          <span class="tag error">{{ t().evaluations.errorRunsNote(row.item.error_runs) }}</span>
                        </div>
                      }
                    </td>
                    <td class="nowrap">{{ formatLatency(row.item.median_latency_ms, language) }}</td>
                    <td>
                      @if (row.errorCodes.length > 0 || row.checks.length > 0) {
                        <ul class="eval-checks">
                          @for (code of row.errorCodes; track code) {
                            <li>
                              <span class="tag error mono">{{ code }}</span>
                            </li>
                          }
                          @for (chk of row.checks; track chk.kind) {
                            <li>
                              <span>{{ checkKindLabel(chk.kind, t()) }}:</span>
                              <span class="tag" [class]="chk.failed > 0 ? 'warn' : 'go'">
                                {{
                                  chk.failed > 0
                                    ? t().evaluations.failedCount(chk.failed)
                                    : t().evaluations.passedCount(chk.passed)
                                }}
                              </span>
                              @for (detail of chk.details; track detail) {
                                <span class="quiet small">{{ detail }}</span>
                              }
                            </li>
                          }
                        </ul>
                      } @else {
                        <span class="quiet">{{ t().evaluations.noChecks }}</span>
                      }
                    </td>
                    <td>
                      @if (row.requestIds.length > 0) {
                        <div class="eval-reqs">
                          @for (reqId of row.requestIds; track reqId) {
                            <a class="mono" [routerLink]="['/tenants', tenant(), 'requests', reqId]">{{ reqId }}</a>
                          }
                        </div>
                      } @else {
                        <span class="quiet">—</span>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </section>
      </div>
    }
  `,
})
export class EvaluationPage {
  readonly tenant = input.required<string>();
  readonly project = input.required<string>();
  readonly evaluation = input.required<string>();

  private readonly api = inject(Api);
  protected readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;

  protected readonly shortHash = shortHash;
  protected readonly formatLatency = formatLatency;
  protected readonly statusTagClass = statusTagClass;
  protected readonly statusText = statusText;
  protected readonly checkKindLabel = checkKindLabel;

  protected readonly evaluationData = resource({
    params: () => ({ tenant: this.tenant(), project: this.project(), evaluation: this.evaluation() }),
    loader: ({ params: path }) =>
      this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/evaluations/{evaluation}', { path }),
  });

  private readonly siblingRuns = resource({
    params: () => {
      if (!this.evaluationData.hasValue()) {
        return undefined;
      }
      return {
        tenant: this.tenant(),
        project: this.project(),
        sha: this.evaluationData.value().test_set_sha256,
      };
    },
    loader: async ({ params }) => {
      const page = await this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/evaluations', {
        path: { tenant: params.tenant, project: params.project },
        query: { test_set_sha256: params.sha },
      });
      return page.items;
    },
  });

  protected readonly otherRuns = computed(() => {
    if (!this.siblingRuns.hasValue()) {
      return [];
    }
    const currentId = this.evaluation();
    return this.siblingRuns.value().filter((run) => run.id !== currentId);
  });

  protected readonly pickedOther = signal('');

  protected readonly selectedOther = computed(() => {
    const others = this.otherRuns();
    if (others.length === 0) {
      return '';
    }
    const picked = this.pickedOther();
    if (picked && others.some((r) => r.id === picked)) {
      return picked;
    }
    return others[0].id;
  });

  protected readonly caseRows = computed(() => {
    if (!this.evaluationData.hasValue()) {
      return [];
    }
    return this.evaluationData.value().cases.map((item) => {
      const summary = summarizeCaseChecks(item);
      return {
        item,
        checks: summary.checks,
        errorCodes: summary.errorCodes,
        requestIds: caseRequestIds(item),
      };
    });
  });

  constructor() {
    effect(() => {
      this.account.tenantId.set(this.tenant());
      this.project();
      this.evaluation();
      this.pickedOther.set('');
    });
  }

  protected promptLink(promptId: string): string[] {
    return /^prm_/.test(promptId)
      ? ['/tenants', this.tenant(), 'projects', this.project(), 'prompts', promptId]
      : ['/tenants', this.tenant(), 'projects', this.project(), 'prompts'];
  }

  protected optionLabel(run: Schema['EvaluationSummary']): string {
    return runOptionLabel(run, this.language, this.t());
  }
}
