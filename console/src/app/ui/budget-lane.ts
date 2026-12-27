import { Component, computed, inject, input } from '@angular/core';
import { Language } from '../core/language';

/** How far a project is on the road to its budget. The gate at the end closes when nothing is left. */
@Component({
  selector: 'app-budget-lane',
  template: `
    <div class="lane-box" [class.closed]="part() >= 100" [class.no-gate]="budget() === null">
      <div class="lane" role="img" [attr.aria-label]="label()"><div class="fill" [style.width.%]="part()"></div></div>
      <div class="barrier" aria-hidden="true"></div>
    </div>
  `,
})
export class BudgetLane {
  readonly spent = input.required<number>();
  readonly budget = input.required<number | null>();
  private readonly t = inject(Language).texts;

  protected readonly part = computed(() => {
    const budget = this.budget();
    return budget === null ? 0 : share(this.spent(), budget);
  });
  protected readonly label = computed(() =>
    this.budget() === null ? this.t().projects.noBudget : this.t().project.meter(this.part()),
  );
}

/** Whole percent, rounded down, so 100 means that nothing is left. A budget of 0 is always used up. */
export function share(spent: number, budget: number): number {
  return spent >= budget ? 100 : Math.max(0, Math.floor((spent / budget) * 100));
}
