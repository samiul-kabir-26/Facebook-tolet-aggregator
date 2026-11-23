const BN_DIGITS = '০১২৩৪৫৬৭৮৯';

export function banglaDigitsToAscii(s: string): string {
  return s.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
}

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;

/** NFKC, Bangla digits -> ASCII, zero-width stripped, lowercased, whitespace collapsed. */
export function normalizeText(s: string): string {
  return banglaDigitsToAscii(s.normalize('NFKC'))
    .replace(ZERO_WIDTH, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}
