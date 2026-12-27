import { signal } from '@angular/core';
import { ApiError } from '../api/api';
import { Language } from './language';

/**
 * Saves a change that names the version it was made from. If somebody else was faster, it shows what is there now
 * and waits. It never sends the change again by itself, because that would undo the other one unseen.
 */
export class Saving {
  readonly working = signal(false);
  readonly problem = signal('');
  /** What is there now, as text, after somebody else was faster. */
  readonly changed = signal<string | null>(null);

  constructor(
    private readonly language: Language,
    /** Reads it again, keeps the new version for the next try, and says what is there now. */
    private readonly look: () => Promise<string>,
    /** A text for an error of this form, or nothing for the usual text. */
    private readonly explain: (error: ApiError) => string | undefined = () => undefined,
  ) {}

  /** True if it was saved. */
  async run(send: () => Promise<unknown>): Promise<boolean> {
    this.working.set(true);
    this.problem.set('');
    this.changed.set(null);
    try {
      await send();
      return true;
    } catch (error) {
      try {
        if (error instanceof ApiError && error.status === 412) {
          this.changed.set(await this.look());
        } else {
          this.fail(error);
        }
      } catch (second) {
        this.fail(second);
      }
      return false;
    } finally {
      this.working.set(false);
    }
  }

  private fail(error: unknown) {
    this.problem.set((error instanceof ApiError && this.explain(error)) || this.language.problem(error));
  }
}
