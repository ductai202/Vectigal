import { Component, inject } from '@angular/core';
import { Language } from '../core/language';
import { Look } from '../core/look';

/** Language and look. Every screen has it, also before signing in. */
@Component({
  selector: 'app-preferences',
  template: `
    <div class="seg" role="group" [attr.aria-label]="t().language.label">
      @for (code of codes; track code) {
        <button type="button" [lang]="code" [attr.aria-pressed]="language.code() === code" (click)="language.use(code)">
          {{ t().language[code] }}
        </button>
      }
    </div>
    <div class="seg" role="group" [attr.aria-label]="t().look.label">
      @for (name of looks; track name) {
        <button type="button" [attr.aria-pressed]="look.current() === name" (click)="look.use(name)">
          {{ t().look[name] }}
        </button>
      }
    </div>
  `,
})
export class Preferences {
  protected readonly language = inject(Language);
  protected readonly look = inject(Look);
  protected readonly t = this.language.texts;
  protected readonly codes = ['en', 'vi'] as const;
  protected readonly looks = ['light', 'dark', 'auto'] as const;
}
