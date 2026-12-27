import { afterNextRender, Component, ElementRef, inject, input, OnDestroy, output, viewChild } from '@angular/core';

let count = 0;

/** The dialog of the browser. The focus stays inside, and goes back to the button that opened it. */
@Component({
  selector: 'app-dialog',
  template: `
    <dialog
      #dialog
      class="dialog"
      [attr.aria-labelledby]="id"
      [attr.closedby]="locked() ? 'none' : null"
      (cancel)="cancelled($event)"
      (close)="gone()"
    >
      <h1 [id]="id" tabindex="-1">{{ title() }}</h1>
      <ng-content />
    </dialog>
  `,
})
export class Dialog implements OnDestroy {
  readonly title = input.required<string>();
  /** The Escape key does nothing, because closing would lose something. */
  readonly locked = input(false);
  readonly closed = output<void>();

  protected readonly id = `dialog-${++count}`;
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private before: Element | null = null;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    afterNextRender(() => {
      this.before = document.activeElement;
      this.dialog().nativeElement.showModal();
      const { nativeElement: host } = this.host;
      (host.querySelector<HTMLElement>('input, textarea, select') ?? host.querySelector('h1'))?.focus();
    });
  }

  protected cancelled(event: Event) {
    event.preventDefault(); // whoever opened it decides
    if (!this.locked()) {
      this.closed.emit();
    }
  }

  /** After a few presses of Escape, a browser may close the dialog without asking. */
  protected gone() {
    if (this.locked()) {
      this.dialog().nativeElement.showModal();
    } else {
      this.closed.emit();
    }
  }

  ngOnDestroy() {
    this.dialog().nativeElement.close();
    // The browser would do this too, but Angular has taken the dialog out of the page by now.
    if (this.before instanceof HTMLElement && this.before.isConnected) {
      this.before.focus();
    }
  }
}
