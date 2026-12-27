import { TestBed } from '@angular/core/testing';
import { Look } from './look';

describe('Look', () => {
  beforeEach(() => localStorage.clear());

  it('follows the device until somebody chooses', () => {
    const look = TestBed.inject(Look);
    expect(look.current()).toBe('auto');
    look.use('dark');
    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(localStorage.getItem('tollgate.look')).toBe('dark');
    look.use('auto');
    expect(document.documentElement.dataset['theme']).toBeUndefined();
    expect(localStorage.getItem('tollgate.look')).toBeNull();
  });
});
