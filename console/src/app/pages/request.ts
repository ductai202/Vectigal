import { Component, computed, effect, inject, input, resource } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, ApiError } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { CopyButton } from '../ui/copy-button';
import { Problem } from '../ui/problem';

/** What one request was charged. The ledger does not know why something happened, but the trace does. */
@Component({
  selector: 'app-request',
  imports: [CopyButton, Problem, RouterLink],
  template: `
    <div class="road">
      <div>
        <h1>{{ t().request.title }}</h1>
        <p>{{ t().request.about }}</p>
      </div>
      <form class="row end" (submit)="find($event, field.value)">
        <label class="grow">
          {{ t().request.id }}
          <input #field class="mono" autocomplete="off" spellcheck="false" maxlength="128" [value]="id() ?? ''" />
        </label>
        <button type="submit" class="btn main">{{ t().request.find }}</button>
      </form>
      @if (found.hasValue()) {
        <p class="headline">
          <strong>{{ language.money(found.value().cost_micro_usd) }}</strong> <span>{{ t().request.cost }}</span>
        </p>
      } @else if (unknown()) {
        <p class="note" role="status">{{ t().request.unknown }}</p>
      } @else if (found.error()) {
        <app-problem [error]="found.error()" (again)="found.reload()" />
      } @else if (found.isLoading()) {
        <p role="status">{{ t().common.loading }}</p>
      }
    </div>
    @if (found.hasValue()) {
      @let request = found.value();
      <div class="body wide">
        <dl class="details">
          <div>
            <dt>{{ t().request.model }}</dt>
            <dd class="mono">{{ request.alias }}</dd>
          </div>
          <div>
            <dt>{{ t().projects.project }}</dt>
            <dd class="mono">
              <a [routerLink]="['/tenants', tenant(), 'projects', request.project_id]">{{ request.project_id }}</a>
            </dd>
          </div>
          <div>
            <dt>{{ t().request.key }}</dt>
            <dd class="mono">{{ request.api_key_id }}</dd>
          </div>
          <div>
            <dt>{{ t().request.policy }}</dt>
            <dd>{{ request.policy_version }}</dd>
          </div>
          @if (request.prompt_id; as promptId) {
            <div>
              <dt>{{ t().request.prompt }}</dt>
              <dd class="mono">
                <a [routerLink]="['/tenants', tenant(), 'projects', request.project_id, 'prompts', promptId]">{{
                  promptId
                }}</a>
              </dd>
            </div>
          }
          @if (request.prompt_version != null) {
            <div>
              <dt>{{ t().request.promptVersion }}</dt>
              <dd>{{ request.prompt_version }}</dd>
            </div>
          }
          <div>
            <dt>{{ t().request.trace }}</dt>
            @if (request.trace_id; as trace) {
              <dd class="mono">{{ trace }}</dd>
              <dd><app-copy [value]="trace" [label]="t().common.copy" /></dd>
            } @else {
              <dd>{{ t().request.noTrace }}</dd>
            }
          </div>
        </dl>
        <ol class="attempts">
          @for (row of rows(); track row.number) {
            <li class="attempt" [class.missing]="!row.attempt">
              <h2>{{ t().request.attempt(row.number) }}</h2>
              @if (row.attempt; as a) {
                <div class="grow">
                  <strong class="mono">{{ a.deployment_id }}</strong>
                  <p>{{ t().request.outcomes[a.outcome] ?? a.outcome }}</p>
                  <p class="quiet">
                    {{ t().request.tokens(language.number(a.input_tokens), language.number(a.output_tokens)) }}.
                    {{ t().request.price(a.price_version) }}. {{ language.date(a.occurred_at) }},
                    {{ language.time(a.occurred_at) }} UTC
                  </p>
                </div>
                <div>
                  <strong class="amount">{{ language.money(a.cost_micro_usd) }}</strong>
                  <p>
                    @if (a.uncertain) {
                      <span class="tag warn">{{ t().request.uncertain }}</span>
                    } @else {
                      <span class="quiet">{{ t().request.basis[a.basis] ?? a.basis }}</span>
                    }
                  </p>
                </div>
              } @else {
                <p>{{ request.trace_id ? t().request.missing : t().request.missingNoTrace }}</p>
              }
            </li>
          }
        </ol>
        <p class="quiet">{{ t().request.after }}</p>
      </div>
    }
  `,
})
export class RequestPage {
  readonly tenant = input.required<string>();
  /** From the address, so a link shows the same request. */
  readonly id = input<string>();

  private readonly api = inject(Api);
  private readonly account = inject(Account);
  private readonly router = inject(Router);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;

  protected readonly found = resource({
    params: () => {
      const [tenant, request] = [this.tenant(), this.id()];
      return request ? { tenant, request } : undefined;
    },
    loader: ({ params: path }) => this.api.get('/admin/v1/tenants/{tenant}/requests/{request}', { path }),
  });
  protected readonly unknown = computed(() => {
    const error = this.found.error();
    // The tenant itself can be the unknown thing. Then the frame of the page has no name for it.
    return error instanceof ApiError && error.status === 404 && !this.account.tenant.error();
  });
  /** With a row for each number that has no charge. */
  protected readonly rows = computed(() => {
    const { attempts } = this.found.value()!;
    const last = Math.max(...attempts.map((a) => a.attempt_no));
    return Array.from({ length: last }, (_, i) => ({
      number: i + 1,
      attempt: attempts.find((a) => a.attempt_no === i + 1),
    }));
  });

  constructor() {
    effect(() => this.account.tenantId.set(this.tenant()));
  }

  protected find(event: Event, id: string) {
    event.preventDefault();
    if (id.trim() === this.id()) {
      this.found.reload(); // it may have been recorded by now
    } else {
      void this.router.navigate(['/tenants', this.tenant(), 'requests'], { queryParams: { id: id.trim() || null } });
    }
  }
}
