import { Injectable, signal } from '@angular/core';

const STORED = 'tollgate.look';
export type LookName = 'light' | 'dark' | 'auto';

/** public/look.js reads the same choice before the page is drawn, so it never flashes in the wrong look. */
@Injectable({ providedIn: 'root' })
export class Look {
  readonly current = signal<LookName>((document.documentElement.dataset['theme'] as LookName | undefined) ?? 'auto');

  use(look: LookName) {
    this.current.set(look);
    if (look === 'auto') {
      delete document.documentElement.dataset['theme'];
      localStorage.removeItem(STORED);
    } else {
      document.documentElement.dataset['theme'] = look;
      localStorage.setItem(STORED, look);
    }
  }
}
