const BN_DIGITS = '০১২৩৪৫৬৭৮৯';

export function banglaDigitsToAscii(s: string): string {
  return s.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
}

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;

/**
 * Folds common Bangla spelling variation so keyword matching is forgiving:
 * - drops chandrabindu (ঁ) and hasanta (্): খুঁজছি = খুজছি, এটাচ্ড = এটাচড
 * - long vowels → short: ী→ি, ূ→ু, ঈ→ই, ঊ→উ (চাকুরীজীবি = চাকুরিজিবি)
 * Applied to post text and to every keyword/regex, so both sides fold the same way.
 * Only used for matching; reports always show the original text.
 */
export function foldBangla(s: string): string {
  return s
    .replace(/[ঁ্]/g, '')
    .replace(/ী/g, 'ি')
    .replace(/ূ/g, 'ু')
    .replace(/ঈ/g, 'ই')
    .replace(/ঊ/g, 'উ');
}

/** NFKC, Bangla digits → ASCII, zero-width stripped, Bangla spelling folded, lowercased, whitespace collapsed. */
export function normalizeText(s: string): string {
  return foldBangla(banglaDigitsToAscii(s.normalize('NFKC')).replace(ZERO_WIDTH, ''))
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}
