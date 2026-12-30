import { Component, computed, effect, inject, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, ApiError, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { Problem } from '../ui/problem';
import {
  ProviderAddDialog,
  ProviderRotateDialog,
  ProviderSyncDialog,
  ProviderTopUpDialog,
  RotationPlan,
} from './provider-dialogs';
import {
  creditLimit,
  creditMeterClass,
  creditRemainingPercent,
  formatCompactTokens,
  providerEtag,
  statusDotClass,
  statusTagClass,
} from './provider-helpers';

@Component({
  selector: 'app-providers',
  imports: [Problem, ProviderAddDialog, ProviderRotateDialog, ProviderSyncDialog, ProviderTopUpDialog, RouterLink],
  template: `
    <div class="road">
      <div class="row between">
        <div class="grow">
          <h1>{{ t().providers.title }}</h1>
          <p>{{ t().providers.subtitle(overview.hasValue() ? overview.value().summary.gateways_reporting : 0) }}</p>
        </div>
        <div class="row">
          <button type="button" class="btn main" data-testid="add-provider" (click)="openAdd(null)">
            {{ t().providers.addProvider }}
          </button>
        </div>
      </div>

      @if (overview.hasValue()) {
        @let s = overview.value().summary;
        <dl class="prov-facts" data-testid="providers-facts">
          <div>
            <dt>{{ t().providers.kpiUsable }}</dt>
            <dd>
              {{ t().providers.kpiUsableValue(s.usable_deployments, s.total_deployments) }}
              <small>{{ t().providers.kpiUsableMeta(s.gateways_reporting) }}</small>
            </dd>
          </div>
          <div>
            <dt>{{ t().providers.kpiAttention }}</dt>
            <dd>
              {{ s.needs_attention }}
              <small>{{ t().providers.kpiAttentionMeta(s.out_of_funds, s.rate_limited) }}</small>
            </dd>
          </div>
          <div>
            <dt>{{ t().providers.kpiCredits }}</dt>
            <dd>
              {{ language.money(s.total_remaining_micro_usd) }}
              <small>{{ t().providers.kpiCreditsMeta(fundedAccountsCount()) }}</small>
            </dd>
          </div>
          <div>
            <dt>{{ t().providers.kpiTokens }}</dt>
            <dd>
              {{ formatCompactTokens(s.month_tokens_used) }}
              <small>{{ t().providers.kpiTokensMeta(freeShareText()) }}</small>
            </dd>
          </div>
        </dl>
      }
    </div>

    <div class="body wide">
      @if (notice()) {
        <p class="note" role="status" data-testid="providers-notice">{{ notice() }}</p>
      }
      @if (actionError()) {
        <p class="err" role="alert" data-testid="providers-action-error">{{ actionError() }}</p>
      }

      @if (overview.error(); as error) {
        <app-problem [error]="error" (again)="overview.reload()" />
      } @else if (!overview.hasValue()) {
        <p role="status">{{ t().common.loading }}</p>
      } @else {
        @let data = overview.value();

        @if (data.unlinked_credential_refs.length > 0) {
          <section class="note" data-testid="unlinked-refs">
            <strong>{{ t().providers.unlinkedTitle }}</strong>
            <p class="small">{{ t().providers.unlinkedAbout }}</p>
            <div class="prov-unlinked">
              @for (ref of data.unlinked_credential_refs; track ref) {
                <button type="button" class="mini-btn" [attr.data-testid]="'unlinked-' + ref" (click)="openAdd(ref)">
                  {{ t().providers.unlinkedCreate(ref) }}
                </button>
              }
            </div>
          </section>
        }

        <section class="stack">
          <div>
            <h2>{{ t().providers.accountsTitle }}</h2>
            <p class="quiet small">{{ t().providers.accountsAbout }}</p>
          </div>

          @if (data.accounts.length === 0) {
            <div class="card">
              <div class="event">
                <div class="stack">
                  <strong>{{ t().providers.accountsEmptyTitle }}</strong>
                  <p class="quiet small">{{ t().providers.accountsEmpty }}</p>
                </div>
              </div>
            </div>
          } @else {
            <div
              class="card"
              tabindex="0"
              role="region"
              [attr.aria-label]="t().providers.accountsTitle"
              data-testid="providers-table"
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">{{ t().providers.colAccount }}</th>
                    <th scope="col">{{ t().providers.colStatus }}</th>
                    <th scope="col">{{ t().providers.colCredits }}</th>
                    <th scope="col">{{ t().providers.colRateTokens }}</th>
                    <th scope="col">{{ t().providers.colActions }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (acct of data.accounts; track acct.id) {
                    @let pct = remainingPct(acct);
                    @let meterCls = meterClass(acct, pct);
                    <tr>
                      <td>
                        <a [routerLink]="['/providers', acct.id]">{{ acct.name }}</a>
                        <span class="prov-sub">
                          <span class="mono">{{ acct.provider }}</span> ·
                          @if (acct.credential_ref) {
                            <span class="mono">{{ t().providers.keyPrefix(acct.credential_ref) }}</span>
                          } @else {
                            {{ t().providers.noKeyLocal }}
                          }
                          · {{ t().providers.deploymentsCount(acct.deployments_count) }}
                        </span>
                      </td>
                      <td>
                        <span class="tag" [class]="statusTagClass(acct.live_status)">
                          {{ t().providers.status[acct.live_status] ?? acct.live_status }}
                        </span>
                      </td>
                      <td>
                        @if (acct.billing_mode === 'free') {
                          <b>{{ acct.credential_ref ? t().providers.freeTier : t().providers.localFree }}</b>
                        } @else {
                          <b>{{ language.money(acct.remaining_micro_usd) }}</b>
                          <span class="quiet small">
                            {{ t().providers.ofFunded(language.money(accountLimit(acct))) }} ·
                            @if (acct.external_synced_at) {
                              {{
                                t().providers.syncedAt(
                                  language.date(acct.external_synced_at),
                                  language.time(acct.external_synced_at)
                                )
                              }}
                            } @else {
                              {{ t().providers.fromLedger }}
                            }
                          </span>
                        }
                        <div class="prov-meter" aria-hidden="true">
                          <span [class]="meterCls" [style.width.%]="pct"></span>
                        </div>
                      </td>
                      <td>
                        @if (acct.live_status === 'out_of_funds') {
                          <span class="quiet">{{ t().providers.blockedOn402 }}</span>
                        } @else if (acct.remaining_requests != null) {
                          <b>{{
                            t().providers.rpmLeft(
                              language.number(acct.remaining_requests),
                              acct.limit_requests != null ? language.number(acct.limit_requests) : null
                            )
                          }}</b>
                        } @else if (acct.remaining_tokens != null) {
                          <b>{{
                            t().providers.tpmLeft(
                              language.number(acct.remaining_tokens),
                              acct.limit_tokens != null ? language.number(acct.limit_tokens) : null
                            )
                          }}</b>
                        } @else {
                          <b>{{ t().providers.unthrottled }}</b>
                        }
                        <span class="prov-sub">
                          {{ t().providers.monthTokens(formatCompactTokens(acct.month_tokens)) }}
                          @if (acct.month_tokens > 0 && acct.cached_tokens > 0) {
                            · {{ t().providers.cachedShare(cachedPercent(acct)) }}
                          }
                        </span>
                      </td>
                      <td>
                        <div class="prov-actions">
                          @if (acct.billing_mode !== 'free') {
                            <button
                              type="button"
                              class="mini-btn"
                              [class.main]="acct.live_status === 'out_of_funds'"
                              [attr.data-testid]="'topup-' + acct.id"
                              (click)="topUpTarget.set(acct)"
                            >
                              {{ t().providers.topUp }}
                            </button>
                          }
                          <button
                            type="button"
                            class="mini-btn"
                            [disabled]="togglingId() === acct.id"
                            [attr.data-testid]="'toggle-' + acct.id"
                            (click)="toggleAccount(acct)"
                          >
                            {{ acct.enabled ? t().providers.pause : t().providers.resume }}
                          </button>
                          <a class="mini-btn" [routerLink]="['/providers', acct.id]">{{ t().providers.details }}</a>
                        </div>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </section>

        <section class="stack" data-testid="alias-rotation">
          <div>
            <h2>{{ t().providers.rotationTitle }}</h2>
            <p class="quiet small">{{ t().providers.rotationAbout(data.policy_version) }}</p>
          </div>

          <div class="card">
            @if (data.aliases.length === 0) {
              <div class="event">
                <p class="quiet small">{{ t().providers.rotationEmpty }}</p>
              </div>
            } @else {
              @for (alias of data.aliases; track alias.name) {
                <div class="prov-chain" [attr.data-testid]="'alias-' + alias.name">
                  <div class="prov-chain-alias">
                    <b>{{ alias.name }}</b>
                    <span class="prov-sub">{{ t().providers.strategyLabel(alias.strategy) }}</span>
                  </div>
                  <div class="prov-chain-nodes">
                    @for (dep of alias.deployments; track dep.id; let idx = $index; let first = $first) {
                      @if (!first) {
                        <span class="prov-arrow" aria-hidden="true">→</span>
                      }
                      <div
                        class="prov-node"
                        [class.primary]="first"
                        [class.down]="
                          dep.live_status === 'out_of_funds' ||
                          dep.live_status === 'blocked' ||
                          dep.live_status === 'open_circuit'
                        "
                        [class.paused]="!dep.enabled"
                      >
                        <span class="prov-dot" [class]="statusDotClass(dep.live_status)" aria-hidden="true"></span>
                        <div>
                          <b>{{ t().providers.priorityShort(dep.priority) }} · {{ dep.upstream_model }}</b>
                          @if (!dep.enabled) {
                            <span class="tag">{{ t().providers.status['paused'] }}</span>
                          }
                          <span class="prov-sub">
                            {{ t().providers.pricePerM(language.money(dep.input_micro_usd_per_mtok)) }} ·
                            @if (dep.remaining_micro_usd != null) {
                              {{ language.money(dep.remaining_micro_usd) }}
                            } @else {
                              {{ t().providers.status[dep.live_status] ?? dep.live_status }}
                            }
                          </span>
                        </div>
                        @if (!first) {
                          <button
                            type="button"
                            class="mini-btn"
                            [class.main]="alias.deployments[0].live_status === 'out_of_funds'"
                            [attr.data-testid]="'make-p1-' + alias.name + '-' + dep.id"
                            (click)="openPromote(alias, dep)"
                          >
                            {{ t().providers.makePrimary }}
                          </button>
                        }
                        <button
                          type="button"
                          class="mini-btn"
                          [attr.data-testid]="'dep-toggle-' + alias.name + '-' + dep.id"
                          (click)="openToggleDeployment(alias, dep)"
                        >
                          {{ dep.enabled ? t().providers.pause : t().providers.resume }}
                        </button>
                      </div>
                    }
                  </div>
                </div>
              }
            }
          </div>
        </section>
      }
    </div>

    @if (adding()) {
      <app-provider-add-dialog
        [initialCredentialRef]="prefillRef()"
        (saved)="onAccountCreated()"
        (closed)="adding.set(false)"
      />
    }
    @if (topUpTarget(); as acct) {
      <app-provider-topup-dialog [account]="acct" (saved)="onTopUpSaved()" (closed)="topUpTarget.set(null)" />
    }
    @if (syncTarget(); as acct) {
      <app-provider-sync-dialog [account]="acct" (saved)="onSyncSaved()" (closed)="syncTarget.set(null)" />
    }
    @if (rotationPlan(); as plan) {
      <app-provider-rotate-dialog
        [plan]="plan"
        (published)="onRotationPublished($event)"
        (conflict)="overview.reload()"
        (closed)="rotationPlan.set(null)"
      />
    }
  `,
})
export class ProvidersPage {
  private readonly api = inject(Api);
  private readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;

  protected readonly formatCompactTokens = formatCompactTokens;
  protected readonly statusTagClass = statusTagClass;
  protected readonly statusDotClass = statusDotClass;

  protected readonly overview = resource({
    loader: () => this.api.get('/admin/v1/providers/overview', { path: {} }),
  });

  protected readonly adding = signal(false);
  protected readonly prefillRef = signal<string | null>(null);
  protected readonly topUpTarget = signal<Schema['ProviderAccountSummary'] | null>(null);
  protected readonly syncTarget = signal<Schema['ProviderAccountSummary'] | null>(null);
  protected readonly rotationPlan = signal<RotationPlan | null>(null);
  protected readonly togglingId = signal<string | null>(null);
  protected readonly notice = signal('');
  protected readonly actionError = signal('');

  protected readonly fundedAccountsCount = computed(() => {
    if (!this.overview.hasValue()) {
      return 0;
    }
    return this.overview.value().accounts.filter((a) => a.billing_mode !== 'free').length;
  });

  protected readonly freeShareText = computed(() => {
    if (!this.overview.hasValue()) {
      return '0';
    }
    return String(Math.round(this.overview.value().summary.free_tokens_share_percent));
  });

  constructor() {
    effect(() => {
      this.account.tenantId.set(null);
    });
  }

  protected accountLimit(acct: Schema['ProviderAccountSummary']): number {
    return creditLimit(acct.billing_mode, acct.funded_micro_usd, acct.external_limit_micro_usd);
  }

  protected remainingPct(acct: Schema['ProviderAccountSummary']): number {
    return creditRemainingPercent(acct.remaining_micro_usd, this.accountLimit(acct), acct.billing_mode);
  }

  protected meterClass(acct: Schema['ProviderAccountSummary'], pct: number): string {
    return creditMeterClass(acct.live_status, pct, acct.billing_mode);
  }

  protected cachedPercent(acct: Schema['ProviderAccountSummary']): number {
    return acct.month_tokens > 0 ? Math.round((acct.cached_tokens / acct.month_tokens) * 100) : 0;
  }

  protected openAdd(ref: string | null) {
    this.prefillRef.set(ref);
    this.adding.set(true);
    this.notice.set('');
    this.actionError.set('');
  }

  protected onAccountCreated() {
    this.overview.reload();
  }

  protected onTopUpSaved() {
    this.topUpTarget.set(null);
    this.overview.reload();
  }

  protected onSyncSaved() {
    this.syncTarget.set(null);
    this.overview.reload();
  }

  protected async toggleAccount(acct: Schema['ProviderAccountSummary']) {
    this.togglingId.set(acct.id);
    this.actionError.set('');
    this.notice.set('');
    try {
      await this.api.patch(
        '/admin/v1/providers/{id}',
        { enabled: !acct.enabled },
        { path: { id: acct.id }, ifMatch: providerEtag(acct.row_version) },
      );
      this.overview.reload();
    } catch (error) {
      if (error instanceof ApiError && error.status === 412) {
        this.actionError.set(this.t().problem.changed);
        this.overview.reload();
      } else {
        this.actionError.set(this.language.problem(error));
      }
    } finally {
      this.togglingId.set(null);
    }
  }

  protected openPromote(alias: Schema['ProviderAliasView'], target: Schema['ProviderDeploymentView']) {
    if (!this.overview.hasValue()) {
      return;
    }
    const data = this.overview.value();
    const rest = alias.deployments.filter((d) => d.id !== target.id);
    this.rotationPlan.set({
      kind: 'promote',
      alias,
      target,
      currentVersion: data.policy_version,
      draftEtag: data.draft_etag,
      afterPriorities: [target, ...rest],
    });
    this.notice.set('');
    this.actionError.set('');
  }

  protected openToggleDeployment(alias: Schema['ProviderAliasView'], target: Schema['ProviderDeploymentView']) {
    if (!this.overview.hasValue()) {
      return;
    }
    const data = this.overview.value();
    this.rotationPlan.set({
      kind: 'toggle',
      alias,
      target,
      currentVersion: data.policy_version,
      draftEtag: data.draft_etag,
      afterPriorities: alias.deployments,
    });
    this.notice.set('');
    this.actionError.set('');
  }

  protected onRotationPublished(version: number) {
    this.rotationPlan.set(null);
    this.notice.set(this.t().providers.rotatePublished(version));
    this.overview.reload();
  }
}
