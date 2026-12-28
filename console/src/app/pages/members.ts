import { Component, effect, inject, input, signal } from '@angular/core';
import { Api, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { findItem, PagedList } from '../core/paged-list';
import { Saving } from '../core/saving';
import { Changed } from '../ui/changed';
import { Dialog } from '../ui/dialog';
import { Problem } from '../ui/problem';

type Member = Schema['MemberView'];
type Role = Member['role'];

/** Who may see or change the tenant. The server knows people only by the ID of the sign-in service. */
@Component({
  selector: 'app-members',
  imports: [Changed, Dialog, Problem],
  template: `
    <div class="road">
      <div class="row between">
        <div class="grow">
          <h1>{{ t().members.title }}</h1>
          <p>{{ t().members.about }}</p>
        </div>
        @if (list.state() === 'ready') {
          <button type="button" class="btn main" (click)="ask('add')">{{ t().members.add }}</button>
        }
      </div>
    </div>
    <div class="body">
      @if (list.state() === 'failed') {
        <app-problem [error]="list.error()" (again)="list.reload()" />
      } @else if (list.state() === 'loading') {
        <p role="status">{{ t().common.loading }}</p>
      } @else {
        <div class="card" tabindex="0" role="region" [attr.aria-label]="t().members.title">
          <table>
            <thead>
              <tr>
                <th scope="col">{{ t().members.person }}</th>
                <th scope="col">{{ t().members.role }}</th>
                <th scope="col">{{ t().members.since }}</th>
                <th scope="col">{{ t().common.action }}</th>
              </tr>
            </thead>
            <tbody>
              @for (member of list.items(); track member.id) {
                <tr>
                  <th scope="row">
                    <strong class="mono">{{
                      isMe(member) ? t().members.andYou(member.subject) : member.subject
                    }}</strong>
                    <div class="quiet small">{{ member.issuer }}</div>
                  </th>
                  <td>{{ t().roles[member.role] }}</td>
                  <td class="nowrap">{{ language.date(member.created_at) }}</td>
                  <td>
                    <div class="row tight">
                      <button
                        type="button"
                        class="btn"
                        [attr.aria-label]="t().members.changeOf(member.subject)"
                        (click)="ask('role', member)"
                      >
                        {{ t().members.change }}
                      </button>
                      <button
                        type="button"
                        class="btn"
                        [attr.aria-label]="t().members.removeOf(member.subject)"
                        (click)="ask('remove', member)"
                      >
                        {{ t().members.remove }}
                      </button>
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

    @if (question(); as q) {
      <app-dialog [title]="title(q)" [locked]="saving.working()" (closed)="stop()">
        <form class="stack" (submit)="answer($event)">
          @if (q === 'add') {
            <label>
              {{ t().members.subject }}
              <input
                #subject
                class="mono"
                maxlength="255"
                autocomplete="off"
                aria-describedby="member-hint member-subject-problem"
                [attr.aria-invalid]="!!bad().subject"
                (input)="subjectText = subject.value"
              />
            </label>
            <p id="member-hint" class="quiet small">{{ t().members.subjectHint }}</p>
            <p id="member-subject-problem" class="err" role="alert">{{ bad().subject }}</p>
            <label>
              {{ t().members.issuer }}
              <input
                #issuer
                class="mono"
                maxlength="500"
                autocomplete="off"
                aria-describedby="member-issuer-problem"
                [attr.aria-invalid]="!!bad().issuer"
                [value]="issuerText"
                (input)="issuerText = issuer.value"
              />
            </label>
            <p id="member-issuer-problem" class="err" role="alert">{{ bad().issuer }}</p>
          } @else {
            <p class="mono">{{ member()!.subject }}</p>
          }
          @if (q === 'remove') {
            <p>{{ t().members.removeAbout }}</p>
            @if (isMe(member()!)) {
              <p class="note">{{ t().members.removeYou }}</p>
            }
          } @else {
            <fieldset>
              <legend>{{ t().members.role }}</legend>
              @for (r of roles; track r) {
                <label class="check"
                  ><input type="radio" name="role" [checked]="role() === r" (change)="role.set(r)" /><span
                    ><b>{{ t().roles[r] }}</b
                    ><span class="quiet small block">{{
                      r === 'tenant_admin' ? t().members.adminAbout : t().members.viewerAbout
                    }}</span></span
                  ></label
                >
              }
            </fieldset>
          }
          <app-changed [now]="saving.changed()" />
          <p class="err" role="alert">{{ saving.problem() }}</p>
          <div class="actions">
            <button type="button" class="btn" [disabled]="saving.working()" (click)="stop()">
              {{ t().common.cancel }}
            </button>
            <button
              type="submit"
              class="btn"
              [class.main]="q !== 'remove'"
              [class.stop]="q === 'remove'"
              [disabled]="saving.working()"
            >
              {{ saving.working() ? t().common.working : button(q) }}
            </button>
          </div>
        </form>
      </app-dialog>
    }
  `,
})
export class MembersPage {
  readonly tenant = input.required<string>();

  private readonly api = inject(Api);
  private readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly roles: Role[] = ['tenant_viewer', 'tenant_admin'];

  private readonly readTenant = (tenant: string) => (cursor: string | null) =>
    this.api.get('/admin/v1/tenants/{tenant}/members', { path: { tenant }, query: { Cursor: cursor } });
  private readonly read = (cursor: string | null) => this.readTenant(this.tenant())(cursor);
  protected readonly list = new PagedList<Member>(this.read);

  protected readonly question = signal<'add' | 'role' | 'remove' | null>(null);
  protected readonly member = signal<Member | null>(null);
  protected readonly role = signal<Role>('tenant_viewer');
  protected readonly bad = signal<{ subject?: string; issuer?: string }>({});
  protected subjectText = '';
  protected issuerText = '';
  private active: { tenant: string; member: Member | null } | null = null;
  protected readonly saving = new Saving(
    this.language,
    async () => {
      const { tenant, member } = this.active!;
      const now = await findItem(this.readTenant(tenant), (m) => m.id === member!.id);
      if (this.tenant() !== tenant || this.active?.member?.id !== member!.id) {
        return '';
      }
      if (!now) {
        return this.t().members.gone;
      }
      this.member.set(now);
      return this.t().roles[now.role];
    },
    (error) => (error.status === 409 ? this.t().members.taken : undefined),
  );

  constructor() {
    effect(() => {
      this.account.tenantId.set(this.tenant());
      this.active = null;
      this.saving.reset();
      this.question.set(null);
      void this.list.restart();
    });
  }

  protected isMe = (member: Member) => this.account.isMe(member.issuer, member.subject);

  protected title(question: 'add' | 'role' | 'remove'): string {
    const t = this.t().members;
    return question === 'add'
      ? t.addTitle
      : question === 'role'
        ? t.changeOf(this.member()!.subject)
        : `${t.removeButton}?`;
  }

  protected button(question: 'add' | 'role' | 'remove'): string {
    const t = this.t();
    return question === 'add'
      ? t.members.add
      : question === 'remove'
        ? t.members.removeButton
        : this.saving.changed() !== null
          ? t.conflict.mine
          : t.members.saveRole;
  }

  protected ask(question: 'add' | 'role' | 'remove', member: Member | null = null) {
    this.saving.problem.set('');
    this.saving.changed.set(null);
    this.bad.set({});
    this.subjectText = '';
    this.issuerText = this.account.me()!.issuer;
    this.member.set(member);
    this.role.set(member?.role ?? 'tenant_viewer');
    this.question.set(question);
  }

  protected stop() {
    const unsure = this.saving.problem() || this.saving.changed() !== null;
    this.question.set(null);
    if (unsure) {
      void this.list.reload(); // the list may be old, or an answer was lost
    }
  }

  protected async answer(event: Event) {
    event.preventDefault();
    const tenant = this.tenant();
    const member = this.member();
    const [question, role, path] = [this.question(), this.role(), { tenant }];
    const [issuer, subject] = [this.issuerText, this.subjectText];
    const wrong = (text: string) => text === '' || text.trim() !== text;
    if (question === 'add') {
      const bad: { subject?: string; issuer?: string } = {
        ...(wrong(subject) && { subject: this.t().members.bad }),
        ...(wrong(issuer) && { issuer: this.t().members.bad }),
      };
      this.bad.set(bad);
      if (bad.subject || bad.issuer) {
        return;
      }
    } else {
      this.bad.set({});
    }
    this.active = { tenant, member };
    const one = '/admin/v1/tenants/{tenant}/members/{member}';
    const saved = await this.saving.run(() => {
      if (question === 'add') {
        return this.api.post('/admin/v1/tenants/{tenant}/members', { issuer, subject, role }, { path });
      }
      const { id, etag } = member!;
      return question === 'role'
        ? this.api.patch(one, { role }, { path: { ...path, member: id }, ifMatch: etag })
        : this.api.delete(one, { path: { ...path, member: id } });
    });
    if (saved && this.tenant() === tenant) {
      const own = member !== null && this.isMe(member);
      this.question.set(null);
      if (own) {
        void this.account.load(); // the menu and the screens follow the new role
      }
      void this.list.reload();
    }
  }
}
