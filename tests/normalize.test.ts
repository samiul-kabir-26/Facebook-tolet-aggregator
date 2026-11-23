import { describe, expect, it } from 'vitest';
import { banglaDigitsToAscii, normalizeText } from '../src/filter/normalize.js';

describe('normalize', () => {
  it('converts Bangla digits', () => {
    expect(banglaDigitsToAscii('১৫,০০০ টাকা')).toBe('15,000 টাকা');
  });
  it('collapses whitespace and lowercases', () => {
    expect(normalizeText('  To   LET\n\tFarmgate  ')).toBe('to let farmgate');
  });
  it('strips zero-width characters', () => {
    expect(normalizeText('to\u200B-let\uFEFF')).toBe('to-let');
  });
  it('applies NFKC', () => {
    expect(normalizeText('ｒｅｎｔ')).toBe('rent');
  });
});
