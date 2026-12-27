import { PagedList } from './paged-list';

const page = (...items: string[]) => ({ items, next_cursor: null });

describe('PagedList', () => {
  it('keeps the rows while the same list is loaded again', async () => {
    const list = new PagedList(() => Promise.resolve(page('a')));
    await list.restart();
    const again = list.reload();
    expect([list.items(), list.state()]).toEqual([['a'], 'ready']);
    await again;
  });

  it('shows nothing of the old list while another one is loaded', async () => {
    const list = new PagedList(() => Promise.resolve(page('of another tenant')));
    await list.restart();
    const other = list.restart();
    expect([list.items(), list.state()]).toEqual([[], 'loading']);
    await other;
  });
});
