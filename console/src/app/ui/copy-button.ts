import { Component, inject, input, signal } from '@angular/core';
import { Language } from '../core/language';

@Component({
  selector: 'app-copy',
  template: `
    <button type="button" class="btn" (click)="copy()">{{ label() }}</button>
    <span role="status">{{ result() === null ? '' : result() ? t().common.copied : t().common.copyFailed }}</span>
  `,
})
export class CopyButton {
  readonly value = input.required<string>();
  readonly label = input.required<string>();
  protected readonly t = inject(Language).texts;
  protected readonly result = signal<boolean | null>(null);

  protected async copy() {
    try {
      await navigator.clipboard.writeText(this.value());
      this.result.set(true);
    } catch {
      this.result.set(false);
    }
  }
}
