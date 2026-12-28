const LARGEST_COUNT = 1_000_000_000;
const LARGEST_MICRO = 1_000_000_000_000_000;

/**
 * Whole millionths of a dollar from what a person typed. Null is an empty field, and undefined is no amount.
 * A comma is refused, because "1,200" is 1200 in English and 1.2 in Vietnamese.
 */
export function toMicro(text: string): number | null | undefined {
  if (text.trim() === '') {
    return null;
  }
  const parts = /^(\d{1,10})(?:\.(\d{1,6}))?$/.exec(text.trim());
  const micro = parts ? Number(parts[1]) * 1_000_000 + Number((parts[2] ?? '').padEnd(6, '0')) : NaN;
  return micro <= LARGEST_MICRO ? micro : undefined;
}

export function fromMicro(micro: number): string {
  const rest = String(micro % 1_000_000)
    .padStart(6, '0')
    .replace(/0+$/, '');
  return String(Math.floor(micro / 1_000_000)) + (rest && '.' + rest);
}

/** The same for a whole number, for example of requests. */
export function toCount(text: string): number | null | undefined {
  if (text.trim() === '') {
    return null;
  }
  const count = /^\d{1,10}$/.test(text.trim()) ? Number(text) : NaN;
  return count <= LARGEST_COUNT ? count : undefined;
}
