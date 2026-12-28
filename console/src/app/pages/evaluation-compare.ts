import { Component, computed, effect, inject, input, resource } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, ApiError, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { Problem } from '../ui/problem';
import {
  checkKindLabel,
  compareRunLabels,
  formatCostDelta,
  formatLatency,
  formatLatencyDelta,
  lanePercentages,
  statusTagClass,
  statusText,
} from './evaluation-helpers';

@Component({
  selector: 'app-evaluation-compare',
  imports: [Problem, RouterLink],
  template: `
    @if (mismatchError(); as mismatch) {
      <div class="road">
        <div class="grow">
          <a class="back" [routerLink]="['/tenants', tenant(), 'projects', project(), 'evaluations']">{{
            t().evaluations.title
          }}</a>
          <h1>{{ t().evaluations.mismatchTitle }}</h1>
          <p>{{ t().evaluations.mismatchAbout }}</p>
        </div>
        @if (mismatch.message) {
          <p class="note" role="alert" data-testid="mismatch-detail">{{ mismatch.message }}</p>
        }
        <div>
          <a class="btn main" [routerLink]="['/tenants', tenant(), 'projects', project(), 'evaluations']">{{
            t().evaluations.backToEvaluations
          }}</a>
        </div>
      </div>
    } @else if (compareData.error(); as error) {
      <div class="road"><app-problem [error]="error" (again)="compareData.reload()" /></div>
    } @else if (!compareData.hasValue()) {
      <div class="road">
        <p role="status">{{ t().common.loading }}</p>
      </div>
    } @else {
      @let data = compareData.value();
      @let labels = runLabels();
      @let basePct = baselinePct();
      @let candPct = candidatePct();
      <div class="road">
        <div>
          <a class="back" [routerLink]="['/tenants', tenant(), 'projects', project(), 'evaluations']">{{
            t().evaluations.title
          }}</a>
          <h1 data-testid="compare-headline">{{ t().evaluations.worseHeadline(data.worse.length) }}</h1>
          <p>
            {{
              t().evaluations.compareSubtitle(
                data.test_set_name,
                caseCount(),
                labels.baseline,
                labels.candidate,
                t().evaluations.betterSummary(data.better.length)
              )
            }}
          </p>
        </div>

        @if (data.baseline.incomplete || data.candidate.incomplete) {
          <p class="note" role="status" data-testid="compare-incomplete-banner">
            {{ t().evaluations.compareIncompleteWarning }}
          </p>
        }

        <div class="lanes" data-testid="compare-lanes">
          <div class="board">
            <div>
              {{ labels.baseline }}
              <small>{{ t().evaluations.passedOfTotal(data.baseline.passed_cases, data.baseline.total_cases) }}</small>
            </div>
          </div>
          <div class="eval-lane">
            <div
              class="eval-bar"
              role="img"
              [attr.aria-label]="
                labels.baseline +
                ': ' +
                t().evaluations.laneSummary(
                  data.baseline.passed_cases,
                  data.baseline.failed_cases,
                  data.baseline.error_cases
                )
              "
            >
              @if (basePct.passed > 0) {
                <div class="eval-seg pass" [style.width.%]="basePct.passed"></div>
              }
              @if (basePct.failed > 0) {
                <div class="eval-seg fail" [style.width.%]="basePct.failed"></div>
              }
              @if (basePct.errors > 0) {
                <div class="eval-seg err-seg" [style.width.%]="basePct.errors"></div>
              }
            </div>
            <div class="eval-lane-meta">
              <span class="eval-legend"
                ><span class="eval-swatch pass" aria-hidden="true"></span
                >{{ t().evaluations.passedCount(data.baseline.passed_cases) }}</span
              >
              <span class="eval-legend"
                ><span class="eval-swatch fail" aria-hidden="true"></span
                >{{ t().evaluations.failedCount(data.baseline.failed_cases) }}</span
              >
              <span class="eval-legend"
                ><span class="eval-swatch err-seg" aria-hidden="true"></span
                >{{ t().evaluations.errorCount(data.baseline.error_cases) }}</span
              >
            </div>
          </div>

          <div class="board">
            <div>
              {{ labels.candidate }}
              <small>{{
                t().evaluations.passedOfTotal(data.candidate.passed_cases, data.candidate.total_cases)
              }}</small>
            </div>
          </div>
          <div class="eval-lane">
            <div
              class="eval-bar"
              role="img"
              [attr.aria-label]="
                labels.candidate +
                ': ' +
                t().evaluations.laneSummary(
                  data.candidate.passed_cases,
                  data.candidate.failed_cases,
                  data.candidate.error_cases
                )
              "
            >
              @if (candPct.passed > 0) {
                <div class="eval-seg pass" [style.width.%]="candPct.passed"></div>
              }
              @if (candPct.failed > 0) {
                <div class="eval-seg fail" [style.width.%]="candPct.failed"></div>
              }
              @if (candPct.errors > 0) {
                <div class="eval-seg err-seg" [style.width.%]="candPct.errors"></div>
              }
            </div>
            <div class="eval-lane-meta">
              <span class="eval-legend"
                ><span class="eval-swatch pass" aria-hidden="true"></span
                >{{ t().evaluations.passedCount(data.candidate.passed_cases) }}</span
              >
              <span class="eval-legend"
                ><span class="eval-swatch fail" aria-hidden="true"></span
                >{{ t().evaluations.failedCount(data.candidate.failed_cases) }}</span
              >
              <span class="eval-legend"
                ><span class="eval-swatch err-seg" aria-hidden="true"></span
                >{{ t().evaluations.errorCount(data.candidate.error_cases) }}</span
              >
            </div>
          </div>
        </div>
      </div>

      <div class="body wide">
        <section class="stack wide" data-testid="changed-cases-section">
          <h2>{{ t().evaluations.changedCases }}</h2>
          @if (passFailChanges().length === 0) {
            <p class="quiet">{{ t().evaluations.noChangedCases }}</p>
          } @else {
            <div
              class="card"
              tabindex="0"
              role="region"
              [attr.aria-label]="t().evaluations.changedCases"
              data-testid="changed-cases-table"
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">{{ t().evaluations.caseId }}</th>
                    <th scope="col">{{ t().evaluations.change }}</th>
                    <th scope="col">{{ t().evaluations.checks }}</th>
                    <th scope="col">{{ labels.baseline }}</th>
                    <th scope="col">{{ labels.candidate }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (row of passFailChanges(); track row.id) {
                    <tr>
                      <th scope="row">
                        <span class="mono">{{ row.id }}</span>
                      </th>
                      <td class="nowrap">
                        <span class="tag" [class]="row.category === 'worse' ? 'warn' : 'go'">
                          {{ row.category === 'worse' ? t().evaluations.worse : t().evaluations.better }}
                        </span>
                      </td>
                      <td>
                        @let checks = failedChecksFor(row);
                        @if (checks.length > 0) {
                          <div class="row tight">
                            @for (kind of checks; track kind) {
                              <span class="tag">{{ checkKindLabel(kind, t()) }}</span>
                            }
                          </div>
                        } @else {
                          <span class="quiet">—</span>
                        }
                      </td>
                      <td class="nowrap">
                        <span class="tag" [class]="statusTagClass(row.baseline_status)">{{
                          statusText(row.baseline_status, t())
                        }}</span>
                      </td>
                      <td class="nowrap">
                        <span class="tag" [class]="statusTagClass(row.candidate_status)">{{
                          statusText(row.candidate_status, t())
                        }}</span>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </section>

        <section class="stack wide" data-testid="errors-section">
          <h2>{{ t().evaluations.errorsTitle }}</h2>
          <p class="quiet">{{ t().evaluations.errorsAbout }}</p>
          @if (data.errors.length === 0) {
            <p class="quiet">{{ t().evaluations.noErrors }}</p>
          } @else {
            <div
              class="card"
              tabindex="0"
              role="region"
              [attr.aria-label]="t().evaluations.errorsTitle"
              data-testid="errors-table"
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">{{ t().evaluations.caseId }}</th>
                    <th scope="col">{{ labels.baseline }}</th>
                    <th scope="col">{{ labels.candidate }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (errRow of data.errors; track errRow.id) {
                    <tr>
                      <th scope="row">
                        <span class="mono">{{ errRow.id }}</span>
                      </th>
                      <td>
                        <div class="row tight">
                          <span class="tag" [class]="statusTagClass(errRow.baseline_status)">{{
                            statusText(errRow.baseline_status, t())
                          }}</span>
                          @if (errRow.baseline_error_code) {
                            <span class="mono quiet small">{{ errRow.baseline_error_code }}</span>
                          }
                        </div>
                      </td>
                      <td>
                        <div class="row tight">
                          <span class="tag" [class]="statusTagClass(errRow.candidate_status)">{{
                            statusText(errRow.candidate_status, t())
                          }}</span>
                          @if (errRow.candidate_error_code) {
                            <span class="mono quiet small">{{ errRow.candidate_error_code }}</span>
                          }
                        </div>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </section>

        <section class="stack wide" data-testid="cost-time-section">
          <h2>{{ t().evaluations.costAndTime }}</h2>
          <div
            class="card"
            tabindex="0"
            role="region"
            [attr.aria-label]="t().evaluations.costAndTime"
            data-testid="cost-time-table"
          >
            <table class="figures">
              <thead>
                <tr>
                  <th scope="col">{{ t().evaluations.metric }}</th>
                  <th scope="col">{{ labels.baseline }}</th>
                  <th scope="col">{{ labels.candidate }}</th>
                  <th scope="col">{{ t().evaluations.difference }}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">{{ t().evaluations.costFromLedger }}</th>
                  <td>
                    <div>{{ language.money(data.baseline.cost_micro_usd) }}</div>
                    <span class="quiet small eval-metric-sub">{{
                      t().evaluations.requestsFoundOf(data.baseline.cost_requests_found, data.baseline.total_requests)
                    }}</span>
                  </td>
                  <td>
                    <div>{{ language.money(data.candidate.cost_micro_usd) }}</div>
                    <span class="quiet small eval-metric-sub">{{
                      t().evaluations.requestsFoundOf(data.candidate.cost_requests_found, data.candidate.total_requests)
                    }}</span>
                  </td>
                  <td>
                    <strong>{{ formatCostDelta(data.cost_delta_micro_usd, language) }}</strong>
                  </td>
                </tr>
                <tr>
                  <th scope="row">{{ t().evaluations.medianLatency }}</th>
                  <td>{{ formatLatency(data.baseline.median_latency_ms, language) }}</td>
                  <td>{{ formatLatency(data.candidate.median_latency_ms, language) }}</td>
                  <td>
                    <strong>{{ formatLatencyDelta(data.latency_delta_ms, language) }}</strong>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <p class="note" data-testid="sample-size-note">{{ t().evaluations.sampleSizeNote(caseCount()) }}</p>
      </div>
    }
  `,
})
export class EvaluationComparePage {
  readonly tenant = input.required<string>();
  readonly project = input.required<string>();
  readonly evaluation = input.required<string>();
  readonly other = input.required<string>();

  private readonly api = inject(Api);
  private readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;

  protected readonly checkKindLabel = checkKindLabel;
  protected readonly statusTagClass = statusTagClass;
  protected readonly statusText = statusText;
  protected readonly formatLatency = formatLatency;
  protected readonly formatLatencyDelta = formatLatencyDelta;
  protected readonly formatCostDelta = formatCostDelta;

  protected readonly compareData = resource({
    params: () => ({
      tenant: this.tenant(),
      project: this.project(),
      evaluation: this.evaluation(),
      other: this.other(),
    }),
    loader: ({ params: path }) =>
      this.api.get('/admin/v1/tenants/{tenant}/projects/{project}/evaluations/{evaluation}/compare/{other}', { path }),
  });

  protected readonly mismatchError = computed(() => {
    const err = this.compareData.error();
    return err instanceof ApiError && err.status === 409 ? err : null;
  });

  protected readonly runLabels = computed(() => {
    const data = this.compareData.value()!;
    return compareRunLabels(data.baseline, data.candidate, this.t());
  });

  protected readonly caseCount = computed(() => {
    const data = this.compareData.value()!;
    return Math.max(data.baseline.total_cases, data.candidate.total_cases);
  });

  protected readonly baselinePct = computed(() => lanePercentages(this.compareData.value()!.baseline));
  protected readonly candidatePct = computed(() => lanePercentages(this.compareData.value()!.candidate));

  /** Worse cases first, then better cases. Technical errors are always rendered in their own section. */
  protected readonly passFailChanges = computed(() => {
    const data = this.compareData.value()!;
    return [...data.worse, ...data.better];
  });

  constructor() {
    effect(() => this.account.tenantId.set(this.tenant()));
  }

  protected failedChecksFor(row: Schema['ComparedCase']): string[] {
    return row.category === 'worse' ? row.candidate_failed_checks : row.baseline_failed_checks;
  }
}
