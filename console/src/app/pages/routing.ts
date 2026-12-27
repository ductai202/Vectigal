import {
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  output,
  resource,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, ApiError, Schema } from '../api/api';
import { Account } from '../core/account';
import { Language } from '../core/language';
import { PagedList } from '../core/paged-list';
import { Saving } from '../core/saving';
import { ChangeList } from '../ui/change-list';
import { Changed } from '../ui/changed';
import { Dialog } from '../ui/dialog';
import { Problem } from '../ui/problem';

type Routing = Schema['RoutingDocument'];

const DRAFT = '/admin/v1/routing/draft';
const pretty = (routing: Routing) => JSON.stringify(routing, null, 2);

/** What the server says about each part. These are for the person who writes the document, and stay in English. */
const details = (error: unknown) =>
  error instanceof ApiError && error.status === 400
    ? Object.entries(error.fields).flatMap(([field, texts]) => texts.map((text) => `${field}: ${text}`))
    : [];

/** Publishes the draft, or an old version again, after showing exactly what changes. */
@Component({
  selector: 'app-publish',
  imports: [ChangeList, Dialog, Problem],
  template: `
    <app-dialog
      [title]="version() === null ? t().routing.publishTitle : t().versions.backTitle(version()!)"
      [locked]="working()"
      (closed)="closed.emit()"
    >
      <p>{{ version() === null ? t().routing.about : t().versions.backAbout }}</p>
      @if (moved()) {
        <p class="note" role="alert">{{ t().routing.moved }}</p>
      }
      @if (changes.error(); as error) {
        <app-problem [error]="error" (again)="changes.reload()" />
      } @else if (!changes.hasValue()) {
        <p role="status">{{ t().common.loading }}</p>
      } @else if (changes.value().body.changes.length === 0) {
        <p>{{ version() === null ? t().routing.same : t().routing.sameVersion }}</p>
      } @else {
        <div class="card scroll" tabindex="0" role="region" [attr.aria-label]="t().routing.review">
          @for (change of changes.value().body.changes; track change.kind + change.id) {
            <section class="event">
              <div class="grow">
                <h2 class="small-title">
                  {{ t().routing.kinds[change.kind] ?? change.kind }} <span class="mono">{{ change.id }}</span>
                  <span class="tag">{{
                    change.from === null
                      ? t().routing.added
                      : change.to === null
                        ? t().routing.removed
                        : t().routing.updated
                  }}</span>
                </h2>
                <app-change-list [from]="change.from" [to]="change.to" />
              </div>
            </section>
          }
        </div>
      }
      @for (line of lines(); track line) {
        <p class="err" role="alert">{{ line }}</p>
      }
      <p class="err" role="alert">{{ problem() }}</p>
      <div class="actions">
        <button type="button" class="btn" [disabled]="working()" (click)="closed.emit()">
          {{ t().common.cancel }}
        </button>
        @if (changes.hasValue() && changes.value().body.changes.length > 0) {
          <button type="button" class="btn main" [disabled]="working() || changes.isLoading()" (click)="publish()">
            {{
              working()
                ? t().common.working
                : version() === null
                  ? t().routing.publish
                  : t().versions.backTo(version()!)
            }}
          </button>
        }
      </div>
    </app-dialog>
  `,
})
export class PublishRouting {
  /** Null publishes the draft. */
  readonly version = input.required<number | null>();
  readonly published = output<number>();
  readonly closed = output<void>();

  private readonly api = inject(Api);
  private readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly working = signal(false);
  protected readonly moved = signal(false);
  protected readonly problem = signal('');
  protected readonly lines = signal<string[]>([]);
  private readonly path = () => ({ version: String(this.version()) });
  protected readonly changes = resource({
    loader: () =>
      this.version() === null
        ? this.api.read('/admin/v1/routing/draft/changes', { path: {} })
        : this.api.read('/admin/v1/routing/versions/{version}/changes', { path: this.path() }),
  });

  protected async publish() {
    const { body, etag } = this.changes.value()!;
    const seen = { current_version: body.current_version };
    this.problem.set('');
    this.lines.set([]);
    this.moved.set(false);
    this.working.set(true);
    try {
      const made =
        this.version() === null
          ? await this.api.post('/admin/v1/routing/draft/publish', seen, { path: {}, ifMatch: etag! })
          : await this.api.post('/admin/v1/routing/versions/{version}/rollback', seen, { path: this.path() });
      this.published.emit(made.version);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.status === 412)) {
        this.moved.set(true);
        this.changes.reload();
      } else {
        this.lines.set(details(error));
        this.problem.set(this.language.problem(error));
      }
    } finally {
      this.working.set(false);
    }
  }
}

/** The models and deployments that all tenants share, as the document that the server keeps. */
@Component({
  selector: 'app-draft',
  host: { '(window:beforeunload)': 'leaving($event)' },
  imports: [Changed, Problem, PublishRouting, RouterLink],
  template: `
    <div class="road">
      <div class="row between">
        <div class="grow">
          <h1>{{ t().routing.title }}</h1>
          <p>{{ t().routing.about }}</p>
        </div>
        @if (first.hasValue() && saving.changed() === null) {
          <div class="row">
            <button type="button" class="btn" [disabled]="saving.working()" (click)="save()">
              {{ t().routing.save }}
            </button>
            <button type="button" class="btn main" [disabled]="saving.working()" (click)="review()">
              {{ t().routing.review }}
            </button>
          </div>
        }
      </div>
    </div>
    <div class="body wide">
      @if (done(); as version) {
        <p class="note" role="status">
          {{ t().routing.published(version) }} <a routerLink="/routing/versions">{{ t().versions.title }}</a>
        </p>
      }
      @if (first.error(); as error) {
        <app-problem [error]="error" (again)="first.reload()" />
      } @else if (!first.hasValue()) {
        <p role="status">{{ t().common.loading }}</p>
      } @else {
        <app-changed [now]="saving.changed()" />
        @if (theirs(); as other) {
          <div class="actions">
            <button type="button" class="btn" [disabled]="saving.working()" (click)="useTheirs()">
              {{ t().conflict.theirs }}
            </button>
            <button type="button" class="btn main" [disabled]="saving.working()" (click)="save()">
              {{ t().conflict.mine }}
            </button>
          </div>
          <div>
            <label for="theirs">{{ t().routing.theirs }}</label>
            <textarea id="theirs" class="mono code" rows="12" readonly [value]="other"></textarea>
          </div>
        }
        <div class="columns side">
          <div class="stack">
            @for (list of parts(); track list.title) {
              <h2>{{ list.title }}</h2>
              <div class="card">
                @for (name of list.names; track name) {
                  <button type="button" class="pick mono" (click)="jump(list.field, name)">{{ name }}</button>
                }
              </div>
            }
          </div>
          <div>
            <label for="document">{{ t().routing.document }}</label>
            <textarea
              #area
              id="document"
              class="mono code"
              rows="28"
              spellcheck="false"
              autocapitalize="off"
              aria-describedby="document-problem"
              [value]="text()"
              [attr.aria-invalid]="lines().length > 0"
              (input)="write(area.value)"
            ></textarea>
            <div id="document-problem" role="alert">
              @for (line of lines(); track line) {
                <p class="err">{{ line }}</p>
              }
            </div>
            <p class="err" role="alert">{{ saving.problem() }}</p>
            <p role="status">{{ saved() ? t().routing.saved : '' }}</p>
          </div>
        </div>
      }
    </div>
    @if (reviewing()) {
      <app-publish [version]="null" (published)="finish($event)" (closed)="reviewing.set(false)" />
    }
  `,
})
export class DraftPage {
  private readonly api = inject(Api);
  private readonly language = inject(Language);
  protected readonly t = this.language.texts;
  private readonly area = viewChild<ElementRef<HTMLTextAreaElement>>('area');

  private etag = '';
  protected readonly text = signal('');
  private readonly stored = signal('');
  protected readonly theirs = signal<string | null>(null);
  protected readonly lines = signal<string[]>([]);
  protected readonly saved = signal(false);
  protected readonly reviewing = signal(false);
  protected readonly done = signal<number | null>(null);

  protected readonly first = resource({
    loader: async () => {
      const { body, etag } = await this.api.read(DRAFT, { path: {} });
      this.take(body, etag!);
      return true;
    },
  });
  protected readonly saving = new Saving(this.language, async () => {
    const { body, etag } = await this.api.read(DRAFT, { path: {} });
    this.etag = etag!;
    this.theirs.set(pretty(body));
    return '';
  });

  /** The names in what is typed, as long as it can be read. */
  protected readonly parts = computed(() => {
    let read: { aliases?: { name?: unknown }[]; deployments?: { id?: unknown }[] } | null = null;
    try {
      read = JSON.parse(this.text());
    } catch {
      // While somebody types, it often cannot.
    }
    const names = (list: unknown, field: string) =>
      Array.isArray(list) ? [...new Set(list.map((i) => i?.[field]).filter((n) => typeof n === 'string'))] : [];
    return [
      { title: this.t().routing.models, field: 'name', names: names(read?.aliases, 'name') },
      { title: this.t().routing.deployments, field: 'id', names: names(read?.deployments, 'id') },
    ].filter((list) => list.names.length > 0);
  });

  constructor() {
    inject(Account).tenantId.set(null);
  }

  mayLeave(): boolean {
    return this.text() === this.stored() || confirm(this.t().routing.leave);
  }

  protected leaving(event: Event) {
    if (this.text() !== this.stored()) {
      event.preventDefault();
    }
  }

  protected write(text: string) {
    this.text.set(text);
    this.lines.set([]);
    this.saved.set(false);
    this.done.set(null);
  }

  protected async save(): Promise<boolean> {
    let body: Routing;
    this.saved.set(false);
    this.lines.set([]);
    try {
      body = JSON.parse(this.text());
    } catch (error) {
      this.lines.set([`${this.t().routing.badJson} ${(error as Error).message}`]);
      return false;
    }
    const typed = this.text();
    const saved = await this.saving.run(async () => {
      try {
        const reply = await this.api.put(DRAFT, body, { path: {}, ifMatch: this.etag });
        this.etag = reply.etag!;
        this.theirs.set(null);
        this.stored.set(typed);
      } catch (error) {
        this.lines.set(details(error));
        throw error;
      }
    });
    this.saved.set(saved);
    return saved;
  }

  protected async review() {
    this.done.set(null);
    if (this.text() === this.stored() || (await this.save())) {
      this.reviewing.set(true);
    }
  }

  protected useTheirs() {
    this.text.set(this.theirs()!);
    this.stored.set(this.theirs()!);
    this.theirs.set(null);
    this.lines.set([]);
    this.saving.changed.set(null);
    this.saving.problem.set('');
  }

  protected finish(version: number) {
    this.reviewing.set(false);
    this.saved.set(false);
    this.done.set(version);
  }

  /** Selects a part of the document, which is easier than searching for it. */
  protected jump(field: string, name: string) {
    const area = this.area()!.nativeElement;
    // An alias also names its deployments by "id", so the one that is defined is the last.
    const text = JSON.stringify(field) + ':';
    const value = JSON.stringify(name);
    const found = [...this.text().matchAll(/"(?:name|id)"\s*:\s*("(?:[^"\\]|\\.)*")/g)].filter(
      (m) => m[0].startsWith(text) && m[1] === value,
    );
    const list = this.text().indexOf(field === 'id' ? '"deployments"' : '"aliases"');
    const at = found.find((m) => m.index > list) ?? found[0];
    if (at) {
      area.focus();
      area.setSelectionRange(at.index, at.index + at[0].length);
      const line = this.text().slice(0, at.index).split('\n').length;
      area.scrollTop = (line - 3) * parseFloat(getComputedStyle(area).lineHeight);
    }
  }

  private take(body: Routing, etag: string) {
    this.etag = etag;
    this.text.set(pretty(body));
    this.stored.set(this.text());
  }
}

/** What was published, and the way back. */
@Component({
  selector: 'app-versions',
  imports: [Problem, PublishRouting],
  template: `
    <div class="road">
      <div>
        <h1>{{ t().versions.title }}</h1>
        <p>{{ t().versions.about }}</p>
      </div>
      @if (list.items().at(0); as newest) {
        <p class="headline">
          <strong>{{ newest.version }}</strong> <span>{{ t().versions.inForce }}</span>
        </p>
      }
    </div>
    <div class="body">
      @if (done(); as version) {
        <p class="note" role="status">{{ t().routing.published(version) }}</p>
      }
      @if (list.state() === 'failed') {
        <app-problem [error]="list.error()" (again)="list.reload()" />
      } @else if (list.state() === 'loading') {
        <p role="status">{{ t().common.loading }}</p>
      } @else if (list.items().length === 0) {
        <p>{{ t().versions.empty }}</p>
      } @else {
        <div class="card" tabindex="0" role="region" [attr.aria-label]="t().versions.title">
          <table>
            <thead>
              <tr>
                <th scope="col">{{ t().versions.version }}</th>
                <th scope="col">{{ t().versions.published }}</th>
                <th scope="col">{{ t().versions.by }}</th>
                <th scope="col">{{ t().common.action }}</th>
              </tr>
            </thead>
            <tbody>
              @for (row of list.items(); track row.version; let newest = $first) {
                <tr>
                  <th scope="row">
                    <strong>{{ row.version }}</strong>
                    @if (row.rolled_back_from !== null) {
                      <div class="quiet small">{{ t().versions.from(row.rolled_back_from) }}</div>
                    }
                  </th>
                  <td class="nowrap">
                    {{ language.date(row.published_at) }}, {{ language.time(row.published_at) }} UTC
                  </td>
                  <td class="mono">
                    {{
                      account.isMe(row.publisher_issuer, row.publisher_subject)
                        ? t().members.you
                        : row.publisher_subject
                    }}
                  </td>
                  <td>
                    @if (newest) {
                      <span class="tag go">{{ t().versions.inForce }}</span>
                    } @else {
                      <button
                        type="button"
                        class="btn"
                        [attr.aria-label]="t().versions.backTo(row.version)"
                        (click)="ask(row.version)"
                      >
                        {{ t().versions.back }}
                      </button>
                    }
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
    @if (back(); as version) {
      <app-publish [version]="version" (published)="finish($event)" (closed)="stop()" />
    }
  `,
})
export class VersionsPage {
  private readonly api = inject(Api);
  protected readonly account = inject(Account);
  protected readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly back = signal<number | null>(null);
  protected readonly done = signal<number | null>(null);
  protected readonly list = new PagedList<Schema['PolicyVersionSummary']>((cursor) =>
    this.api.get('/admin/v1/routing/versions', { path: {}, query: { Cursor: cursor } }),
  );

  constructor() {
    this.account.tenantId.set(null);
    effect(() => void this.list.restart());
  }

  protected ask(version: number) {
    this.done.set(null);
    this.back.set(version);
  }

  protected stop() {
    this.back.set(null);
    void this.list.reload(); // somebody else may have published one
  }

  protected finish(version: number) {
    this.done.set(version);
    this.stop();
  }
}
