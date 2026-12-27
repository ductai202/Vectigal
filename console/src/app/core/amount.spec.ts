import { fromMicro, toCount, toMicro } from './amount';

describe('amounts that a person types', () => {
  it('become whole millionths of a dollar, without rounding', () => {
    expect(toMicro('1200')).toBe(1_200_000_000);
    expect(toMicro(' 0.000001 ')).toBe(1);
    expect(toMicro('0.29')).toBe(290_000); // 0.29 * 1e6 is not whole in floating point
    expect(toMicro('1000000000')).toBe(1_000_000_000_000_000);
  });

  it('are refused when they could mean something else', () => {
    // "1,200" is 1200 in English, and 1.2 in Vietnamese.
    for (const text of ['1,200', '1.2.3', '-1', '1e3', '0.0000001', '$5', '1000000001', 'abc', '.5']) {
      expect(toMicro(text), text).toBeUndefined();
    }
  });

  it('are null when the field is empty, because that is no limit', () => {
    expect(toMicro(' ')).toBeNull();
    expect(toCount('')).toBeNull();
  });

  it('come back as the text that gives the same number', () => {
    for (const micro of [0, 1, 290_000, 1_200_500_000, 1_000_000_000_000_000]) {
      expect(toMicro(fromMicro(micro))).toBe(micro);
    }
    expect(fromMicro(1_200_500_000)).toBe('1200.5');
  });

  it('count in whole numbers', () => {
    expect(toCount('600')).toBe(600);
    for (const text of ['1.5', '-1', '1000000001', '1,000']) {
      expect(toCount(text), text).toBeUndefined();
    }
  });
});
