import { Component, computed, inject, input } from '@angular/core';
import { Language } from '../core/language';

interface Row {
  path: string;
  from: unknown;
  to: unknown;
}

/** The single values that differ. A list or an object is followed down to them. */
export function differences(from: unknown, to: unknown, path = ''): Row[] {
  if (!isTree(from) && !isTree(to)) {
    return (from ?? null) === (to ?? null) ? [] : [{ path, from: from ?? null, to: to ?? null }];
  }
  const [before, after] = [isTree(from) ? from : {}, isTree(to) ? to : {}] as Record<string, unknown>[];
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  if (names.length === 0) {
    return isTree(from) && isTree(to) && Array.isArray(from) === Array.isArray(to)
      ? []
      : [{ path, from: from ?? null, to: to ?? null }];
  }
  return names.flatMap((name) => differences(before[name], after[name], path ? `${path}.${name}` : name));
}

const isTree = (value: unknown): value is object => typeof value === 'object' && value !== null;

/** What changed, value by value. */
@Component({
  selector: 'app-change-list',
  template: `
    @if (rows().length > 0) {
      <ul class="changes">
        @for (row of rows(); track row.path) {
          <li>
            <span class="mono">{{ row.path.replace(money, '') }}</span>
            <span>{{ t().changes.fromTo(text(row, row.from), text(row, row.to)) }}</span>
          </li>
        }
      </ul>
    }
  `,
})
export class ChangeList {
  readonly from = input<unknown>();
  readonly to = input<unknown>();
  private readonly language = inject(Language);
  protected readonly t = this.language.texts;
  protected readonly money = /_micro_usd$/;
  protected readonly rows = computed(() => differences(this.from(), this.to()));

  protected text(row: Row, value: unknown): string {
    return value === null
      ? this.t().changes.nothing
      : typeof value === 'number'
        ? this.money.test(row.path)
          ? this.language.money(value)
          : this.language.number(value)
        : Array.isArray(value)
          ? '[]'
          : typeof value === 'object'
            ? '{}'
            : String(value);
  }
}
