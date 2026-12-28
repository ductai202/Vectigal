import { Component, computed, inject, input, output, resource, signal } from '@angular/core';
import { Api, Schema } from '../api/api';
import { Language } from '../core/language';
import { Saving } from '../core/saving';
import { Changed } from '../ui/changed';
import { Dialog } from '../ui/dialog';
import { Problem } from '../ui/problem';

type Tenant = Schema['TenantView'];
type Typed = Pick<Tenant, 'name' | 'status' | 'allowed_retention' | 'allowed_aliases'> & { regions: string };
type Problems = Partial<Record<'name' | 'regions' | 'retention', string>>;

const RETENTION = ['zero', '30d'] as const;
const asList = (text: string) => text.split(/[\s,]+/).filter((part) => part !== '');
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Creates a tenant, or changes one. A change sends only what was touched. */
@Component({
  selector: 'app-tenant-form',
  imports: [Changed, Dialog, Problem],
  template: `
    <app-dialog
      [title]="tenant() ? t().edit.tenant : t().tenantForm.createTitle"
      [locked]="saving.working()"
      (closed)="closed.emit()"
    >
      @if (start.error(); as error) {
        <app-problem [error]="error" (again)="start.reload()" />
      } @else if (!start.hasValue()) {
        <p role="status">{{ t().common.loading }}</p>
      } @else {
        <form class="stack" (submit)="save($event)">
          <label>
            {{ t().common.name }}
            <input
              #name
              maxlength="100"
              autocomplete="off"
              aria-describedby="tenant-name-problem"
              [attr.aria-invalid]="!!problems().name"
              [value]="typed().name"
              (input)="set({ name: name.value })"
            />
          </label>
          <p id="tenant-name-problem" class="err" role="alert">{{ problems().name }}</p>
          @if (tenant()) {
            <fieldset>
              <legend>{{ t().common.status }}</legend>
              @for (s of states; track s) {
                <label class="check"
                  ><input
                    type="radio"
                    name="status"
                    [checked]="typed().status === s"
                    (change)="set({ status: s })"
                  /><span>{{ t().edit[s] }}</span></label
                >
              }
              <p class="quiet small">{{ t().edit.pauseHint }}</p>
            </fieldset>
          }
          <label>
            {{ t().tenantForm.regions }}
            <input
              #regions
              class="mono"
              autocomplete="off"
              aria-describedby="tenant-regions-hint tenant-regions-problem"
              [attr.aria-invalid]="!!problems().regions"
              [value]="typed().regions"
              (input)="set({ regions: regions.value })"
            />
          </label>
          <p id="tenant-regions-hint" class="quiet small">{{ t().tenantForm.regionsHint }}</p>
          <p id="tenant-regions-problem" class="err" role="alert">{{ problems().regions }}</p>
          <fieldset aria-describedby="tenant-retention-problem">
            <legend>{{ t().tenantForm.retention }}</legend>
            @for (r of retention; track r) {
              <label class="check"
                ><input
                  type="checkbox"
                  [checked]="typed().allowed_retention.includes(r)"
                  (change)="toggle('allowed_retention', r)"
                /><span>{{ r === 'zero' ? t().tenantForm.zero : t().tenantForm.days }}</span></label
              >
            }
          </fieldset>
          <p id="tenant-retention-problem" class="err" role="alert">{{ problems().retention }}</p>
          <fieldset>
            <legend>{{ t().tenantForm.models }}</legend>
            @for (alias of allAliases(); track alias) {
              <label class="check"
                ><input
                  type="checkbox"
                  [checked]="typed().allowed_aliases.includes(alias)"
                  (change)="toggle('allowed_aliases', alias)"
                /><span class="mono">{{ alias }}</span></label
              >
            } @empty {
              <p class="quiet">{{ t().tenantForm.noModels }}</p>
            }
          </fieldset>
          <app-changed [now]="saving.changed()" />
          <p class="err" role="alert">{{ saving.problem() }}</p>
          <div class="actions">
            <button type="button" class="btn" [disabled]="saving.working()" (click)="closed.emit()">
              {{ t().common.cancel }}
            </button>
            <button type="submit" class="btn main" [disabled]="saving.working()">
              {{
                saving.working()
                  ? t().common.working
                  : saving.changed() !== null
                    ? t().conflict.mine
                    : tenant()
                      ? t().edit.save
                      : t().tenantForm.create
              }}
            </button>
          </div>
        </form>
      }
    </app-dialog>
  `,
})
export class TenantForm {
  /** Null creates one. */
  readonly tenant = input.required<string | null>();
  readonly created = output<Tenant>();
  readonly closed = output<void>();

  private readonly api = inject(Api);
  private readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly retention = RETENTION;
  protected readonly states: Tenant['status'][] = ['active', 'disabled'];

  private etag = '';
  private before: Typed | null = null;
  private readonly touched = new Set<keyof Typed>();
  private readonly extraAliases = signal<readonly string[]>([]);
  protected readonly typed = signal<Typed>({
    name: '',
    status: 'active',
    regions: '',
    allowed_retention: [],
    allowed_aliases: [],
  });
  protected readonly problems = signal<Problems>({});
  protected readonly start = resource({
    loader: async () => {
      const tenant = this.tenant();
      const [read, versions] = await Promise.all([
        tenant ? this.read(tenant) : null,
        this.api.get('/admin/v1/routing/versions', { path: {}, query: { Limit: '1' } }),
      ]);
      const version = versions.items.at(0)?.version;
      const routing =
        version === undefined
          ? null
          : (await this.api.get('/admin/v1/routing/versions/{version}', { path: { version: String(version) } }))
              .routing;
      if (read) {
        this.etag = read.etag!;
        const { name, status, allowed_regions, allowed_retention, allowed_aliases } = read.body;
        this.before = { name, status, regions: allowed_regions.join(', '), allowed_retention, allowed_aliases };
        this.typed.set(this.before);
      }
      // One that is not in force any more may stay, and can be taken off.
      return {
        aliases: [...new Set([...(routing?.aliases ?? []).map((a) => a.name), ...(read?.body.allowed_aliases ?? [])])],
      };
    },
  });
  protected readonly allAliases = computed(() => [
    ...new Set([...(this.start.hasValue() ? this.start.value().aliases : []), ...this.extraAliases()]),
  ]);
  protected readonly saving = new Saving(
    this.language,
    async () => {
      const now = await this.read(this.tenant()!);
      this.etag = now.etag!;
      const b = now.body;
      this.before = {
        name: b.name,
        status: b.status,
        regions: b.allowed_regions.join(', '),
        allowed_retention: b.allowed_retention,
        allowed_aliases: b.allowed_aliases,
      };
      this.extraAliases.update((prev) => [...new Set([...prev, ...b.allowed_aliases])]);
      return [
        b.name,
        this.t().edit[b.status],
        b.allowed_regions.join(', '),
        b.allowed_retention.join(', '),
        b.allowed_aliases.join(', ') || this.t().keys.noModels,
      ].join(' · ');
    },
    (error) => (error.status === 409 ? this.t().tenantForm.taken : undefined),
  );

  private read = (tenant: string) => this.api.read('/admin/v1/tenants/{tenant}', { path: { tenant } });

  protected set(change: Partial<Typed>) {
    for (const key of Object.keys(change) as (keyof Typed)[]) {
      this.touched.add(key);
    }
    this.typed.update((typed) => ({ ...typed, ...change }));
  }

  protected toggle(list: 'allowed_retention' | 'allowed_aliases', item: string) {
    const all: readonly string[] = list === 'allowed_retention' ? RETENTION : this.allAliases();
    const now = this.typed()[list];
    this.set({ [list]: all.filter((a) => (a === item ? !now.includes(a) : now.includes(a))) });
  }

  protected async save(event: Event) {
    event.preventDefault();
    const t = this.t();
    const { name, status, regions, allowed_retention, allowed_aliases } = this.typed();
    const allowed_regions = [...new Set(asList(regions))];
    this.problems.set({
      ...((name === '' || name.trim() !== name) && { name: t.projects.badName }),
      ...((allowed_regions.length === 0 || !allowed_regions.every((r) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(r))) && {
        regions: t.tenantForm.badRegions,
      }),
      ...(allowed_retention.length === 0 && { retention: t.tenantForm.badRetention }),
    });
    if (Object.keys(this.problems()).length > 0) {
      return;
    }
    const wanted = { name, allowed_regions, allowed_retention, allowed_aliases };
    const tenant = this.tenant();
    if (tenant === null) {
      let made: Tenant | undefined;
      if (await this.saving.run(async () => (made = await this.api.post('/admin/v1/tenants', wanted, { path: {} })))) {
        this.created.emit(made!);
      }
      return;
    }
    const before = this.before!;
    const old: Record<string, unknown> = { ...before, allowed_regions: asList(before.regions) };
    const touchedKey = (field: string): keyof Typed =>
      field === 'allowed_regions' ? 'regions' : (field as keyof Typed);
    const change = Object.fromEntries(
      Object.entries({ ...wanted, status }).filter(
        ([field, value]) => this.touched.has(touchedKey(field)) && !same(value, old[field]),
      ),
    ) as Schema['UpdateTenant'];
    const send = () => this.api.patch('/admin/v1/tenants/{tenant}', change, { path: { tenant }, ifMatch: this.etag });
    if (Object.keys(change).length === 0 || (await this.saving.run(send))) {
      this.closed.emit();
    }
  }
}
