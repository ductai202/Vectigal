import { keyState } from './key-state';

describe('keyState', () => {
  const now = Date.parse('2026-12-27T12:00:00Z');
  const key = { expires_at: '2027-01-01T00:00:00Z', revoked_at: null, rotated_at: null };

  it.each([
    [key, 'active'],
    [{ ...key, rotated_at: '2026-12-27T00:00:00Z' }, 'replaced'],
    [{ ...key, expires_at: '2026-12-27T12:00:00Z' }, 'expired'],
    [{ ...key, expires_at: '2026-12-01T00:00:00Z', rotated_at: '2026-11-30T00:00:00Z' }, 'expired'],
    [{ ...key, expires_at: '2026-12-01T00:00:00Z', revoked_at: '2026-11-30T00:00:00Z' }, 'revoked'],
  ])('knows whether a key still works: %o', (value, state) => expect(keyState(value, now)).toBe(state));
});
