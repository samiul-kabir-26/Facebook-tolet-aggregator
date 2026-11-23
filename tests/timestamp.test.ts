import { describe, expect, it } from 'vitest';
import { parseFacebookTimestamp as p } from '../src/scraper/timestamp.js';

// Monday 23 Nov 2026, 12:00 in Dhaka.
const now = new Date('2026-11-23T12:00:00+06:00');
const iso = (d: Date | null) => d?.toISOString() ?? null;
const dhaka = (s: string) => new Date(`${s}+06:00`).toISOString();

describe('parseFacebookTimestamp', () => {
  it.each([
    ['Just now', dhaka('2026-11-23T12:00:00')],
    ['1m', dhaka('2026-11-23T11:59:00')],
    ['5 mins', dhaka('2026-11-23T11:55:00')],
    ['3h', dhaka('2026-11-23T09:00:00')],
    ['5 hrs', dhaka('2026-11-23T07:00:00')],
    ['2d', dhaka('2026-11-21T12:00:00')],
    ['1w', dhaka('2026-11-16T12:00:00')],
    ['an hour ago', dhaka('2026-11-23T11:00:00')],
    ['Yesterday at 3:45 PM', dhaka('2026-11-22T15:45:00')],
    ['Monday at 9:10 AM', dhaka('2026-11-16T09:10:00')],
    ['Friday at 9:10 AM', dhaka('2026-11-20T09:10:00')],
    ['Saturday at 12:05 AM', dhaka('2026-11-21T00:05:00')],
    ['March 3 at 2:10 PM', dhaka('2026-03-03T14:10:00')],
    ['March 3, 2025 at 2:10 PM', dhaka('2025-03-03T14:10:00')],
    ['3 March at 14:10', dhaka('2026-03-03T14:10:00')],
    ['Monday, March 3, 2025 at 2:10 PM', dhaka('2025-03-03T14:10:00')],
    ['December 20 at 10:00 AM', dhaka('2025-12-20T10:00:00')],
    ['November 20', dhaka('2026-11-20T00:00:00')],
  ])('%s', (raw, want) => {
    expect(iso(p(raw, now))).toBe(want);
  });

  it.each(['', 'garbage', 'Foo 3 at 1:00 PM', '3 March at 25:00', 'ঘণ্টা আগে'])('null for %j', (raw) => {
    expect(p(raw, now)).toBeNull();
  });
});
