import { Component, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, ApiError, Schema } from '../api/api';
import { toCount, toMicro } from '../core/amount';
import { Language } from '../core/language';
import { Dialog } from '../ui/dialog';
import { PROVIDER_PRESETS, ProviderPreset, providerValidationMessage, statusTagClass } from './provider-helpers';

@Component({
  selector: 'app-provider-add-dialog',
  imports: [Dialog, RouterLink],
  template: `
    <app-dialog [title]="t().providers.addTitle" [locked]="working()" (closed)="closed.emit()" class="prov-wide">
      @if (created()) {
        <p class="note" role="status">{{ t().providers.createdHint }}</p>
        <div class="actions">
          <a class="btn" routerLink="/routing/draft" (click)="closed.emit()">{{ t().providers.goToRouting }}</a>
          <button type="button" class="btn main" (click)="closed.emit()">{{ t().common.close }}</button>
        </div>
      } @else {
        <p class="quiet small">{{ t().providers.addAbout }}</p>
        <div class="prov-presets" role="group" [attr.aria-label]="t().providers.protocol">
          @for (preset of presets; track preset.id) {
            <button
              type="button"
              class="prov-preset"
              [attr.aria-pressed]="selectedPreset() === preset.id"
              [attr.data-testid]="'preset-' + preset.id"
              [disabled]="working()"
              (click)="applyPreset(preset)"
            >
              {{ t().providers.presets[preset.id].label }}
              <small>{{ t().providers.presets[preset.id].sub }}</small>
            </button>
          }
        </div>

        <form class="stack" (submit)="submit($event)">
          <div class="prov-grid2">
            <div>
              <label for="prov-name">{{ t().providers.accountName }}</label>
              <input
                id="prov-name"
                #nameField
                data-testid="add-name"
                [placeholder]="t().providers.accountNamePlaceholder"
                [value]="name()"
                [disabled]="working()"
                [attr.aria-invalid]="!!nameError()"
                (input)="name.set(nameField.value); nameError.set('')"
              />
              <p class="err" role="alert">{{ nameError() }}</p>
            </div>
            <div>
              <label for="prov-protocol">{{ t().providers.protocol }}</label>
              <select
                id="prov-protocol"
                #protoField
                data-testid="add-protocol"
                [value]="protocol()"
                [disabled]="working()"
                (change)="protocol.set(protoField.value)"
              >
                <option value="openai">openai</option>
                <option value="anthropic">anthropic</option>
                <option value="openrouter">openrouter</option>
                <option value="openai_compatible">openai_compatible</option>
                <option value="gemini">gemini</option>
              </select>
            </div>
            <div>
              <label for="prov-billing">{{ t().providers.billingMode }}</label>
              <select
                id="prov-billing"
                #billingField
                data-testid="add-billing"
                [value]="billingMode()"
                [disabled]="working()"
                (change)="billingMode.set(billingField.value)"
              >
                <option value="tracked_ledger">{{ t().providers.billingModes['tracked_ledger'] }}</option>
                <option value="free">{{ t().providers.billingModes['free'] }}</option>
                <option value="external_synced">{{ t().providers.billingModes['external_synced'] }}</option>
              </select>
            </div>
            <div>
              <label for="prov-ref">{{ t().providers.credentialRef }}</label>
              <input
                id="prov-ref"
                #refField
                class="mono"
                data-testid="add-credential-ref"
                aria-describedby="prov-ref-hint"
                [value]="credentialRef()"
                [disabled]="working()"
                (input)="credentialRef.set(refField.value)"
              />
              <p id="prov-ref-hint" class="quiet small prov-hint">{{ t().providers.credentialRefHint }}</p>
            </div>
            <div>
              <label for="prov-low">{{ t().providers.lowBalance }}</label>
              <input
                id="prov-low"
                #lowField
                data-testid="add-low-balance"
                inputmode="decimal"
                placeholder="5.00"
                [value]="lowBalance()"
                [disabled]="working()"
                [attr.aria-invalid]="!!lowBalanceError()"
                (input)="lowBalance.set(lowField.value); lowBalanceError.set('')"
              />
              <p class="err" role="alert">{{ lowBalanceError() }}</p>
            </div>
            <div>
              <label for="prov-quota">{{ t().providers.monthlyQuota }}</label>
              <input
                id="prov-quota"
                #quotaField
                data-testid="add-monthly-quota"
                inputmode="numeric"
                placeholder="10000000"
                [value]="monthlyQuota()"
                [disabled]="working()"
                [attr.aria-invalid]="!!quotaError()"
                (input)="monthlyQuota.set(quotaField.value); quotaError.set('')"
              />
              <p class="err" role="alert">{{ quotaError() }}</p>
            </div>
          </div>

          <div>
            <label for="prov-notes">{{ t().providers.notes }}</label>
            <input
              id="prov-notes"
              #notesField
              data-testid="add-notes"
              [value]="notes()"
              [disabled]="working()"
              (input)="notes.set(notesField.value)"
            />
          </div>

          <p class="err" role="alert">{{ problem() }}</p>

          <div class="actions">
            <button type="button" class="btn" [disabled]="working()" (click)="closed.emit()">
              {{ t().common.cancel }}
            </button>
            <button type="submit" class="btn main" data-testid="add-submit" [disabled]="working()">
              {{ working() ? t().common.working : t().providers.createAccount }}
            </button>
          </div>
        </form>
      }
    </app-dialog>
  `,
})
export class ProviderAddDialog {
  readonly initialCredentialRef = input<string | null>(null);
  readonly saved = output<Schema['ProviderAccountSummary']>();
  readonly closed = output<void>();

  private readonly api = inject(Api);
  private readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly presets = PROVIDER_PRESETS;

  protected readonly selectedPreset = signal('openrouter');
  protected readonly name = signal('');
  protected readonly protocol = signal('openrouter');
  protected readonly billingMode = signal('free');
  protected readonly credentialRef = signal('');
  protected readonly lowBalance = signal('');
  protected readonly monthlyQuota = signal('');
  protected readonly notes = signal('');

  protected readonly nameError = signal('');
  protected readonly lowBalanceError = signal('');
  protected readonly quotaError = signal('');
  protected readonly problem = signal('');
  protected readonly working = signal(false);
  protected readonly created = signal(false);

  ngOnInit() {
    const prefill = this.initialCredentialRef();
    if (prefill) {
      this.selectedPreset.set('custom');
      this.name.set(prefill);
      this.credentialRef.set(prefill);
      this.protocol.set('openai_compatible');
      this.billingMode.set('tracked_ledger');
    }
  }

  protected applyPreset(preset: ProviderPreset) {
    this.selectedPreset.set(preset.id);
    this.protocol.set(preset.protocol);
    this.billingMode.set(preset.billingMode);
    this.credentialRef.set(preset.credentialRef);
    if (preset.defaultName) {
      this.name.set(preset.defaultName);
    }
    this.nameError.set('');
    this.problem.set('');
  }

  protected async submit(event: Event) {
    event.preventDefault();
    this.nameError.set('');
    this.lowBalanceError.set('');
    this.quotaError.set('');
    this.problem.set('');

    const trimmedName = this.name().trim();
    if (!trimmedName || trimmedName.length > 128) {
      this.nameError.set(this.t().providers.badName);
      return;
    }

    const low = toMicro(this.lowBalance());
    if (low === undefined) {
      this.lowBalanceError.set(this.t().providers.badAmount);
      return;
    }

    const quota = toCount(this.monthlyQuota());
    if (quota === undefined) {
      this.quotaError.set(this.t().providers.badQuota);
      return;
    }

    const ref = this.credentialRef().trim();
    const note = this.notes().trim();
    this.working.set(true);
    try {
      const account = await this.api.post(
        '/admin/v1/providers',
        {
          name: trimmedName,
          provider: this.protocol(),
          credential_ref: ref || null,
          billing_mode: this.billingMode(),
          enabled: true,
          low_balance_threshold_micro_usd: low,
          monthly_token_quota: quota,
          notes: note || null,
        },
        { path: {} },
      );
      this.created.set(true);
      this.saved.emit(account);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
        this.problem.set(providerValidationMessage(error) || this.language.problem(error));
      } else {
        this.problem.set(this.language.problem(error));
      }
    } finally {
      this.working.set(false);
    }
  }
}

@Component({
  selector: 'app-provider-topup-dialog',
  imports: [Dialog],
  template: `
    <app-dialog [title]="t().providers.topUpTitle(account().name)" [locked]="working()" (closed)="closed.emit()">
      <p class="quiet small">{{ t().providers.topUpAbout }}</p>
      <form class="stack" (submit)="submit($event)">
        <div>
          <label for="topup-amount">{{ t().providers.topUpAmount }}</label>
          <input
            id="topup-amount"
            #amtField
            data-testid="topup-amount"
            inputmode="decimal"
            placeholder="25.00"
            [value]="amount()"
            [disabled]="working()"
            [attr.aria-invalid]="!!amountError()"
            (input)="amount.set(amtField.value); amountError.set('')"
          />
          <p class="err" role="alert">{{ amountError() }}</p>
        </div>
        <div>
          <label for="topup-note">{{ t().providers.topUpNote }}</label>
          <input
            id="topup-note"
            #noteField
            data-testid="topup-note"
            [placeholder]="t().providers.topUpNotePlaceholder"
            [value]="note()"
            [disabled]="working()"
            (input)="note.set(noteField.value)"
          />
        </div>
        <p class="err" role="alert">{{ problem() }}</p>
        <div class="actions">
          <button type="button" class="btn" [disabled]="working()" (click)="closed.emit()">
            {{ t().common.cancel }}
          </button>
          <button type="submit" class="btn main" data-testid="topup-submit" [disabled]="working()">
            {{ working() ? t().common.working : t().providers.topUpSubmit }}
          </button>
        </div>
      </form>
    </app-dialog>
  `,
})
export class ProviderTopUpDialog {
  readonly account = input.required<Schema['ProviderAccountSummary']>();
  readonly saved = output<Schema['ProviderCreditEntry']>();
  readonly closed = output<void>();

  private readonly api = inject(Api);
  private readonly language = inject(Language);
  protected readonly t = this.language.texts;

  protected readonly amount = signal('');
  protected readonly note = signal('');
  protected readonly amountError = signal('');
  protected readonly problem = signal('');
  protected readonly working = signal(false);

  protected async submit(event: Event) {
    event.preventDefault();
    this.amountError.set('');
    this.problem.set('');

    const micro = toMicro(this.amount());
    if (micro === undefined || micro === null) {
      this.amountError.set(this.t().providers.badAmount);
      return;
    }
    if (micro <= 0) {
      this.amountError.set(this.t().providers.topUpPositive);
      return;
    }

    const note = this.note().trim();
    this.working.set(true);
    try {
      const entry = await this.api.post(
        '/admin/v1/providers/{id}/credits',
        {
          entry_type: 'top_up',
          amount_micro_usd: micro,
          note: note || null,
        },
        { path: { id: this.account().id } },
      );
      this.saved.emit(entry);
    } catch (error) {
      if (error instanceof ApiError && error.status === 400) {
        this.problem.set(providerValidationMessage(error) || this.t().problem.invalid);
      } else {
        this.problem.set(this.language.problem(error));
      }
    } finally {
      this.working.set(false);
    }
  }
}

@Component({
  selector: 'app-provider-sync-dialog',
  imports: [Dialog],
  template: `
    <app-dialog [title]="t().providers.syncTitle(account().name)" [locked]="working()" (closed)="closed.emit()">
      <p class="quiet small">{{ t().providers.syncAbout }}</p>
      <form class="stack" (submit)="submit($event)">
        <div>
          <label for="sync-remaining">{{ t().providers.syncRemaining }}</label>
          <input
            id="sync-remaining"
            #remField
            data-testid="sync-remaining"
            inputmode="decimal"
            placeholder="18.42"
            [value]="remaining()"
            [disabled]="working()"
            [attr.aria-invalid]="!!remainingError()"
            (input)="remaining.set(remField.value); remainingError.set('')"
          />
          <p class="err" role="alert">{{ remainingError() }}</p>
        </div>
        <div>
          <label for="sync-limit">{{ t().providers.syncLimit }}</label>
          <input
            id="sync-limit"
            #limField
            data-testid="sync-limit"
            inputmode="decimal"
            placeholder="25.00"
            [value]="limit()"
            [disabled]="working()"
            [attr.aria-invalid]="!!limitError()"
            (input)="limit.set(limField.value); limitError.set('')"
          />
          <p class="err" role="alert">{{ limitError() }}</p>
        </div>
        <div>
          <label for="sync-source">{{ t().providers.syncSource }}</label>
          <input
            id="sync-source"
            #srcField
            data-testid="sync-source"
            [placeholder]="t().providers.syncSourcePlaceholder"
            [value]="source()"
            [disabled]="working()"
            (input)="source.set(srcField.value)"
          />
        </div>
        <p class="err" role="alert">{{ problem() }}</p>
        <div class="actions">
          <button type="button" class="btn" [disabled]="working()" (click)="closed.emit()">
            {{ t().common.cancel }}
          </button>
          <button type="submit" class="btn main" data-testid="sync-submit" [disabled]="working()">
            {{ working() ? t().common.working : t().providers.syncSubmit }}
          </button>
        </div>
      </form>
    </app-dialog>
  `,
})
export class ProviderSyncDialog {
  readonly account = input.required<Schema['ProviderAccountSummary']>();
  readonly saved = output<Schema['ProviderAccountSummary']>();
  readonly closed = output<void>();

  private readonly api = inject(Api);
  private readonly language = inject(Language);
  protected readonly t = this.language.texts;

  protected readonly remaining = signal('');
  protected readonly limit = signal('');
  protected readonly source = signal('');
  protected readonly remainingError = signal('');
  protected readonly limitError = signal('');
  protected readonly problem = signal('');
  protected readonly working = signal(false);

  protected async submit(event: Event) {
    event.preventDefault();
    this.remainingError.set('');
    this.limitError.set('');
    this.problem.set('');

    const rem = toMicro(this.remaining());
    if (rem === undefined || rem === null) {
      this.remainingError.set(this.t().providers.badAmount);
      return;
    }
    const lim = toMicro(this.limit());
    if (lim === undefined) {
      this.limitError.set(this.t().providers.badAmount);
      return;
    }

    const src = this.source().trim();
    this.working.set(true);
    try {
      const updated = await this.api.post(
        '/admin/v1/providers/{id}/balance',
        {
          remaining_micro_usd: rem,
          limit_micro_usd: lim,
          source: src || null,
        },
        { path: { id: this.account().id } },
      );
      this.saved.emit(updated);
    } catch (error) {
      if (error instanceof ApiError && error.status === 400) {
        this.problem.set(providerValidationMessage(error) || this.t().problem.invalid);
      } else {
        this.problem.set(this.language.problem(error));
      }
    } finally {
      this.working.set(false);
    }
  }
}

export interface RotationPlan {
  kind: 'promote' | 'toggle';
  alias: Schema['ProviderAliasView'];
  target: Schema['ProviderDeploymentView'];
  currentVersion: number | null;
  draftEtag: string;
  afterPriorities: Schema['ProviderDeploymentView'][];
}

@Component({
  selector: 'app-provider-rotate-dialog',
  imports: [Dialog],
  template: `
    <app-dialog [title]="dialogTitle()" [locked]="working()" (closed)="closed.emit()">
      <p class="quiet small">{{ t().providers.rotateAbout(nextVersion()) }}</p>

      @if (plan().kind === 'promote') {
        <div class="card">
          <table>
            <thead>
              <tr>
                <th scope="col">{{ t().providers.rotateColPriority }}</th>
                <th scope="col">{{ t().providers.rotateColNow(plan().currentVersion) }}</th>
                <th scope="col">{{ t().providers.rotateColAfter(nextVersion()) }}</th>
              </tr>
            </thead>
            <tbody>
              @for (dep of plan().alias.deployments; track dep.id; let i = $index) {
                @let after = plan().afterPriorities[i];
                <tr>
                  <td>
                    <b>{{ t().providers.priorityShort(i + 1) }}</b>
                  </td>
                  <td>
                    <span class="mono">{{ dep.id }}</span>
                    <span class="tag" [class]="statusTagClass(dep.live_status)">
                      {{ t().providers.status[dep.live_status] ?? dep.live_status }}
                    </span>
                  </td>
                  <td>
                    <b
                      ><span class="mono">{{ after?.id }}</span></b
                    >
                    @if (after) {
                      <span class="tag" [class]="statusTagClass(after.live_status)">
                        {{ t().providers.status[after.live_status] ?? after.live_status }}
                      </span>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      } @else {
        <p class="note">
          <span class="mono">{{ plan().target.id }}</span> —
          {{ plan().target.enabled ? t().providers.status['paused'] : t().providers.status['usable'] }}
        </p>
      }

      <p class="err" role="alert">{{ problem() }}</p>

      <div class="actions">
        <button type="button" class="btn" [disabled]="working()" (click)="closed.emit()">
          {{ t().common.cancel }}
        </button>
        <button type="button" class="btn main" data-testid="rotate-confirm" [disabled]="working()" (click)="confirm()">
          {{ working() ? t().common.working : t().providers.rotatePublish(nextVersion()) }}
        </button>
      </div>
    </app-dialog>
  `,
})
export class ProviderRotateDialog {
  readonly plan = input.required<RotationPlan>();
  readonly published = output<number>();
  readonly conflict = output<void>();
  readonly closed = output<void>();

  private readonly api = inject(Api);
  private readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly statusTagClass = statusTagClass;

  protected readonly working = signal(false);
  protected readonly problem = signal('');

  protected readonly nextVersion = computed(() => {
    const v = this.plan().currentVersion;
    return v === null ? 1 : v + 1;
  });

  protected readonly dialogTitle = computed(() => {
    const p = this.plan();
    if (p.kind === 'promote') {
      return this.t().providers.rotateTitle(p.alias.name, p.target.upstream_model);
    }
    const action = p.target.enabled ? this.t().providers.pause : this.t().providers.resume;
    return this.t().providers.rotateToggleTitle(action, p.target.id);
  });

  protected async confirm() {
    const p = this.plan();
    this.working.set(true);
    this.problem.set('');
    try {
      const body: Schema['RotateProvider'] =
        p.kind === 'promote'
          ? {
              alias: p.alias.name,
              priorities: p.afterPriorities.map((d, i) => ({ id: d.id, priority: i + 1 })),
            }
          : {
              deployment_id: p.target.id,
              enabled: !p.target.enabled,
            };
      const result = await this.api.post('/admin/v1/providers/rotate', body, {
        path: {},
        ifMatch: p.draftEtag,
      });
      this.published.emit(result.version);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.status === 412)) {
        this.problem.set(this.t().providers.rotateConflict);
        this.conflict.emit();
      } else {
        this.problem.set(this.language.problem(error));
      }
    } finally {
      this.working.set(false);
    }
  }
}
