import { Component, signal } from '@angular/core';
import { Screen } from '../../testing';
import { Dialog } from './dialog';

@Component({
  imports: [Dialog],
  template: `<app-dialog title="Hello" [locked]="locked()" (closed)="closed = closed + 1" />`,
})
class Page {
  readonly locked = signal(true);
  closed = 0;
}

describe('Dialog', () => {
  it('tells the browser not to close it while it is locked', async () => {
    const screen = await Screen.open(Page);
    const dialog = document.querySelector('dialog')!;
    expect(dialog.getAttribute('closedby')).toBe('none');
    screen.fixture.componentInstance.locked.set(false);
    await screen.settle();
    expect(dialog.hasAttribute('closedby')).toBe(false);
  });

  // Chrome closes a dialog after a few presses of Escape, also if the page has refused.
  it('comes back if the browser closes it anyway', async () => {
    const screen = await Screen.open(Page);
    await screen.settle();
    const dialog = document.querySelector('dialog')!;
    dialog.close();
    await screen.settle();
    expect(dialog.open).toBe(true);
    expect(screen.fixture.componentInstance.closed).toBe(0);

    screen.fixture.componentInstance.locked.set(false);
    await screen.settle();
    dialog.close();
    await screen.settle();
    expect(screen.fixture.componentInstance.closed).toBe(1);
  });
});
