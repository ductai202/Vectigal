import { signal, untracked } from '@angular/core';

interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

/** Reads page after page until it finds one. For things that have no address of their own. */
export async function findItem<T>(read: (cursor: string | null) => Promise<Page<T>>, wanted: (item: T) => boolean) {
  for (let cursor: string | null = null; ;) {
    const page: Page<T> = await read(cursor);
    const found = page.items.find(wanted);
    if (found || page.next_cursor === null) {
      return found;
    }
    cursor = page.next_cursor;
  }
}

/** A list that grows when the person asks for more. */
export class PagedList<T> {
  readonly items = signal<readonly T[]>([]);
  readonly next = signal<string | null>(null);
  readonly state = signal<'loading' | 'ready' | 'failed'>('loading');
  readonly error = signal<unknown>(null);
  private run = 0;

  constructor(private readonly read: (cursor: string | null) => Promise<Page<T>>) {}

  reload = () => this.load(null);
  /** For another tenant or project. Its page must not show rows of the one before. */
  restart = () => {
    this.items.set([]);
    this.next.set(null);
    this.state.set('loading');
    return this.load(null);
  };
  more = () => this.load(this.next());

  private async load(cursor: string | null) {
    const run = ++this.run; // an older answer that arrives late is ignored
    // An effect that calls this must not run again because the state changes.
    if (untracked(this.state) !== 'ready') {
      this.state.set('loading');
    }
    try {
      const page = await this.read(cursor);
      if (run === this.run) {
        this.items.update((old) => (cursor === null ? page.items : [...old, ...page.items]));
        this.next.set(page.next_cursor);
        this.state.set('ready');
      }
    } catch (error) {
      if (run === this.run) {
        this.error.set(error);
        this.state.set('failed');
      }
    }
  }
}
