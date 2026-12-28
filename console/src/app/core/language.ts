import { computed, effect, Injectable, signal } from '@angular/core';
import { ApiError } from '../api/api';
import { en, vi } from './texts';

const STORED = 'tollgate.language';
type Code = 'en' | 'vi';

/** The texts, numbers, and dates in the language of the person. Times are always in UTC, as budgets are. */
@Injectable({ providedIn: 'root' })
export class Language {
  readonly code = signal<Code>(first());
  readonly texts = computed(() => (this.code() === 'vi' ? vi : en));

  constructor() {
    effect(() => (document.documentElement.lang = this.code()));
  }

  use(code: Code) {
    this.code.set(code);
    localStorage.setItem(STORED, code);
  }

  /** From millionths of a dollar. A small cost keeps its digits, because "$0.00" would look free. */
  money(micro: number): string {
    const small = micro !== 0 && Math.abs(micro) < 1_000_000;
    return new Intl.NumberFormat(this.numbers(), {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: small ? 6 : 2,
    }).format(micro / 1_000_000);
  }

  number(value: number): string {
    return new Intl.NumberFormat(this.numbers()).format(value);
  }

  date(time: string): string {
    return this.format(time, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  /** For example 24 December 2026. */
  day(time: string): string {
    return this.format(time, { day: 'numeric', month: 'long', year: 'numeric' });
  }

  time(time: string): string {
    return this.format(time, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  }

  /** The day on which the budgets after this budget month start. */
  monthAfter(month: string): string {
    const next = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(4)), 1));
    return this.format(next.toISOString(), { day: 'numeric', month: 'long' });
  }

  /** From a budget month, for example 202612. */
  month(month: string): string {
    return this.format(`${month.slice(0, 4)}-${month.slice(4)}-01T00:00:00Z`, { month: 'long' }).replace(
      'Tháng',
      'tháng',
    );
  }

  problem(error: unknown): string {
    const t = this.texts().problem;
    switch (error instanceof ApiError ? error.status : -1) {
      case 0:
        return t.network;
      case 400:
        return t.invalid;
      case 401:
        return t.signedOut;
      case 403:
        return t.forbidden;
      case 404:
        return t.missing;
      case 412:
        return t.changed;
      case 502:
      case 503:
      case 504:
        return t.unavailable;
      default:
        return t.other;
    }
  }

  private numbers = () => (this.code() === 'vi' ? 'vi-VN' : 'en-US');

  private format(time: string, parts: Intl.DateTimeFormatOptions): string {
    return new Intl.DateTimeFormat(this.code() === 'vi' ? 'vi-VN' : 'en-GB', { ...parts, timeZone: 'UTC' }).format(
      new Date(time),
    );
  }
}

function first(): Code {
  const stored = localStorage.getItem(STORED);
  return stored === 'en' || stored === 'vi' ? stored : navigator.language.startsWith('vi') ? 'vi' : 'en';
}
