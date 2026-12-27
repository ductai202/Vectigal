import { Component, inject, input, output } from '@angular/core';
import { Language } from '../core/language';

/** An error with a way to go on. */
@Component({
  selector: 'app-problem',
  template: `
    <div class="note" role="alert">
      <p>{{ language.problem(error()) }}</p>
      <button type="button" class="btn" (click)="again.emit()">{{ language.texts().common.again }}</button>
    </div>
  `,
})
export class Problem {
  readonly error = input.required<unknown>();
  readonly again = output<void>();
  protected readonly language = inject(Language);
}
