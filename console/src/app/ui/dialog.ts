import { afterNextRender, Component, ElementRef, inject, input, OnDestroy, output, viewChild } from '@angular/core';

let count = 0;

/** The dialog of the browser. It keeps the focus inside, and gives it back to the button that opened it. */
@Component({
  selector: 'app-dialog',
  template: `
    <dialog #dialog class="dialog" [attr.aria-labelledby]="id" (cancel)="cancelled($event)">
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
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    afterNextRender(() => {
      this.dialog().nativeElement.showModal();
      this.host.nativeElement.querySelector<HTMLElement>('input, textarea, select, h1')?.focus();
    });
  }

  protected cancelled(event: Event) {
    event.preventDefault(); // whoever opened it decides
    if (!this.locked()) {
      this.closed.emit();
    }
  }

  ngOnDestroy() {
    this.dialog().nativeElement.close();
  }
}
