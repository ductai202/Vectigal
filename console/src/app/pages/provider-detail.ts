import { Component, computed, effect, inject, input, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, ApiError, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { Problem } from '../ui/problem';
import { ProviderSyncDialog, ProviderTopUpDialog } from './provider-dialogs';
import { creditLimit, creditSpent, creditSpentPercent, providerEtag, statusTagClass } from './provider-helpers';

@Component({
  selector: 'app-provider-detail',
  imports: [Problem, ProviderSyncDialog, ProviderTopUpDialog, RouterLink],
  template: `
    @if (detail.error(); as error) {
      <div class="road">
        <a class="back" routerLink="/providers">{{ t().providers.detailBack }}</a>
        <app-problem [error]="error" (again)="detail.reload()" />
      </div>
    } @else if (!detail.hasValue()) {
      <div class="road">
        <p role="status">{{ t().common.loading }}</p>
      </div>
    } @else {
      @let data = detail.value().body;
      @let acct = data.account;
      <div class="road">
        <div class="row between">
          <div class="grow">
            <a class="back" routerLink="/providers">{{ t().providers.detailBack }}</a>
            <h1>{{ acct.name }}</h1>
            <p>
              <span class="mono">{{ acct.provider }}</span> ·
              @if (acct.credential_ref) {
                <span class="mono">{{ t().providers.keyPrefix(acct.credential_ref) }}</span>
              } @else {
                {{ t().providers.noKeyLocal }}
              }
              ·
              @if (acct.external_synced_at) {
                {{
                  t().providers.detailLastSynced(
                    language.date(acct.external_synced_at),
                    language.time(acct.external_synced_at)
                  )
                }}
              } @else {
                {{ t().providers.detailNotSynced }}
              }
            </p>
          </div>
          <div class="row">
            <button
              type="button"
              class="btn"
              data-testid="detail-toggle-account"
              [disabled]="toggling()"
              (click)="toggleAccount(acct)"
            >
              {{ acct.enabled ? t().providers.pauseAccount : t().providers.resumeAccount }}
            </button>
            @if (acct.billing_mode !== 'free') {
              <button type="button" class="btn" data-testid="detail-sync-balance" (click)="syncing.set(true)">
                {{ t().providers.syncBalances }}
              </button>
              <button type="button" class="btn main" data-testid="detail-record-topup" (click)="toppingUp.set(true)">
                {{ t().providers.recordTopUp }}
              </button>
            }
          </div>
        </div>

        @if (acct.live_status === 'out_of_funds') {
          <p class="note" role="alert" data-testid="detail-alert">{{ t().providers.alertOutOfFunds }}</p>
        } @else if (acct.live_status === 'rate_limited') {
          <p class="note" role="alert" data-testid="detail-alert">{{ t().providers.alertRateLimited }}</p>
        }

        <div class="lanes" data-testid="credit-gate-lane">
          <div class="board">
            <div>
              @if (acct.billing_mode === 'free') {
                {{ acct.credential_ref ? t().providers.freeTier : t().providers.localFree }}
                <small>{{ t().providers.billingModes['free'] }}</small>
              } @else {
                {{ t().providers.creditLeft(language.money(acct.remaining_micro_usd)) }}
                <small>{{ t().providers.creditOfFunded(language.money(accountLimit(acct))) }}</small>
              }
            </div>
          </div>
          <div class="prov-gate-lane">
            <div class="lane">
              @if (acct.billing_mode === 'free') {
                <div class="fill" [style.width.%]="100"></div>
                <span class="prov-lane-label">{{ t().providers.freeTier }}</span>
              } @else {
                <div
                  class="fill"
                  [class.stop]="acct.live_status === 'out_of_funds' || spentPct(acct) >= 100"
                  [style.width.%]="spentPct(acct)"
                ></div>
                <span class="prov-lane-label">
                  {{
                    t().providers.creditSpentLabel(
                      language.money(accountSpent(acct)),
                      acct.external_limit_micro_usd != null ? language.money(acct.external_limit_micro_usd) : null
                    )
                  }}
                </span>
              }
            </div>
            <div class="prov-gate-bar" aria-hidden="true"></div>
          </div>
        </div>
      </div>

      <div class="body wide">
        @if (actionError()) {
          <p class="err" role="alert" data-testid="detail-action-error">{{ actionError() }}</p>
        }

        <section class="stack">
          <h2>{{ t().providers.deploymentsTitle }}</h2>
          <div
            class="card"
            tabindex="0"
            role="region"
            [attr.aria-label]="t().providers.deploymentsTitle"
            data-testid="detail-deployments"
          >
            @if (data.deployments.length === 0) {
              <div class="event">
                <p class="quiet small">{{ t().providers.deploymentsEmpty }}</p>
              </div>
            } @else {
              <table>
                <thead>
                  <tr>
                    <th scope="col">{{ t().providers.colDeployment }}</th>
                    <th scope="col">{{ t().providers.colUpstream }}</th>
                    <th scope="col">{{ t().providers.colPrice }}</th>
                    <th scope="col">{{ t().providers.colRegion }}</th>
                    <th scope="col">{{ t().providers.colLiveStatus }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (dep of data.deployments; track dep.id) {
                    <tr>
                      <td>
                        <span class="mono">{{ dep.id }}</span>
                      </td>
                      <td>
                        <span class="mono">{{ dep.upstream_model }}</span>
                      </td>
                      <td class="nowrap">
                        {{ language.money(dep.input_micro_usd_per_mtok) }} /
                        {{ language.money(dep.output_micro_usd_per_mtok) }}
                      </td>
                      <td>{{ dep.region }} / {{ dep.retention }}</td>
                      <td>
                        <span class="tag" [class]="statusTagClass(dep.live_status)">
                          {{ t().providers.status[dep.live_status] ?? dep.live_status }}
                        </span>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            }
          </div>
        </section>

        <section class="stack">
          <div>
            <h2>{{ t().providers.historyTitle }}</h2>
            <p class="quiet small">{{ t().providers.historyAbout }}</p>
          </div>
          <div
            class="card"
            tabindex="0"
            role="region"
            [attr.aria-label]="t().providers.historyTitle"
            data-testid="detail-history"
          >
            @if (data.history.length === 0) {
              <div class="event">
                <p class="quiet small">{{ t().providers.historyEmpty }}</p>
              </div>
            } @else {
              <table>
                <thead>
                  <tr>
                    <th scope="col">{{ t().providers.colTime }}</th>
                    <th scope="col">{{ t().providers.colEvent }}</th>
                    <th scope="col" class="prov-num">{{ t().providers.colAmount }}</th>
                    <th scope="col">{{ t().providers.colNote }}</th>
                    <th scope="col">{{ t().providers.colRecordedBy }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (entry of data.history; track entry.id) {
                    <tr>
                      <td class="nowrap">
                        {{ language.date(entry.created_at) }}, {{ language.time(entry.created_at) }}
                      </td>
                      <td>
                        <span class="tag" [class]="eventTagClass(entry.entry_type)">
                          {{ t().providers.events[entry.entry_type] ?? entry.entry_type }}
                        </span>
                      </td>
                      <td class="prov-num">
                        @if (entry.entry_type === 'balance_synced') {
                          {{ t().providers.creditLeft(language.money(entry.amount_micro_usd)) }}
                        } @else if (entry.amount_micro_usd > 0) {
                          +{{ language.money(entry.amount_micro_usd) }}
                        } @else {
                          {{ language.money(entry.amount_micro_usd) }}
                        }
                      </td>
                      <td>{{ entry.note ?? '' }}</td>
                      <td>
                        <span class="mono">{{ entry.author_subject }}</span>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            }
          </div>
        </section>
      </div>

      @if (toppingUp()) {
        <app-provider-topup-dialog [account]="acct" (saved)="onSaved()" (closed)="toppingUp.set(false)" />
      }
      @if (syncing()) {
        <app-provider-sync-dialog [account]="acct" (saved)="onSaved()" (closed)="syncing.set(false)" />
      }
    }
  `,
})
export class ProviderDetailPage {
  readonly id = input.required<string>();

  private readonly api = inject(Api);
  private readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly statusTagClass = statusTagClass;

  protected readonly detail = resource({
    params: () => ({ id: this.id() }),
    loader: ({ params: path }) => this.api.read('/admin/v1/providers/{id}', { path }),
  });

  protected readonly toppingUp = signal(false);
  protected readonly syncing = signal(false);
  protected readonly toggling = signal(false);
  protected readonly actionError = signal('');

  protected readonly currentEtag = computed(() => {
    if (!this.detail.hasValue()) {
      return '';
    }
    return this.detail.value().etag ?? providerEtag(this.detail.value().body.account.row_version);
  });

  constructor() {
    effect(() => {
      this.account.tenantId.set(null);
      this.id();
      this.toppingUp.set(false);
      this.syncing.set(false);
      this.toggling.set(false);
      this.actionError.set('');
    });
  }

  protected accountLimit(acct: Schema['ProviderAccountSummary']): number {
    return creditLimit(acct.billing_mode, acct.funded_micro_usd, acct.external_limit_micro_usd);
  }

  protected accountSpent(acct: Schema['ProviderAccountSummary']): number {
    return creditSpent(
      acct.billing_mode,
      acct.ledger_spent_micro_usd,
      acct.remaining_micro_usd,
      acct.external_limit_micro_usd,
    );
  }

  protected spentPct(acct: Schema['ProviderAccountSummary']): number {
    return creditSpentPercent(this.accountSpent(acct), this.accountLimit(acct));
  }

  protected eventTagClass(entryType: string): string {
    if (entryType === 'top_up') {
      return 'go';
    }
    if (entryType === 'balance_synced') {
      return 'warn';
    }
    return '';
  }

  protected onSaved() {
    this.toppingUp.set(false);
    this.syncing.set(false);
    this.detail.reload();
  }

  protected async toggleAccount(acct: Schema['ProviderAccountSummary']) {
    this.toggling.set(true);
    this.actionError.set('');
    try {
      await this.api.patch(
        '/admin/v1/providers/{id}',
        { enabled: !acct.enabled },
        { path: { id: acct.id }, ifMatch: this.currentEtag() },
      );
      this.detail.reload();
    } catch (error) {
      if (error instanceof ApiError && error.status === 412) {
        this.actionError.set(this.t().problem.changed);
        this.detail.reload();
      } else {
        this.actionError.set(this.language.problem(error));
      }
    } finally {
      this.toggling.set(false);
    }
  }
}
