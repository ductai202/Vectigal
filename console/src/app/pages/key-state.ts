import type { Schema } from '../api/api';

export type KeyState = 'active' | 'replaced' | 'expired' | 'revoked';

/** A replaced key goes on working until its overlap ends. */
export function keyState(
  key: Pick<Schema['KeyView'], 'expires_at' | 'revoked_at' | 'rotated_at'>,
  now: number,
): KeyState {
  return key.revoked_at
    ? 'revoked'
    : Date.parse(key.expires_at) <= now
      ? 'expired'
      : key.rotated_at
        ? 'replaced'
        : 'active';
}
