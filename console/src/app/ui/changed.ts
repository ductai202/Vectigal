import { Component, inject, input } from '@angular/core';
import { Language } from '../core/language';

/** Somebody else was faster. What was typed is still in the form around it. */
@Component({
  selector: 'app-changed',
  template: `
    @if (now() !== null) {
      <div class="note" role="alert">
        <p>{{ t().conflict.about }}</p>
        @if (now()) {
          <p>
            <strong>{{ t().conflict.now(now()!) }}</strong>
          </p>
        }
      </div>
    }
  `,
})
export class Changed {
  readonly now = input.required<string | null>();
  protected readonly t = inject(Language).texts;
}
