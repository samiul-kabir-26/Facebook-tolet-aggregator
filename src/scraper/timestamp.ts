const DHAKA_OFFSET_MS = 6 * 3600_000; // Asia/Dhaka is UTC+6 with no DST.
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const MONTHS: Record<string, number> = {
  january: 0, jan: 0, february: 1, feb: 1, march: 2, mar: 2, april: 3, apr: 3, may: 4,
  june: 5, jun: 5, july: 6, jul: 6, august: 7, aug: 7, september: 8, sep: 8, sept: 8,
  october: 9, oct: 9, november: 10, nov: 10, december: 11, dec: 11,
};
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function dhakaParts(d: Date) {
  const t = new Date(d.getTime() + DHAKA_OFFSET_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth(), d: t.getUTCDate(), dow: t.getUTCDay() };
}

function fromDhaka(y: number, m: number, d: number, h: number, min: number): Date {
  return new Date(Date.UTC(y, m, d, h, min) - DHAKA_OFFSET_MS);
}

function parseClock(s: string | undefined): { h: number; m: number } | null {
  if (s === undefined) return { h: 0, m: 0 };
  const mt = s.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!mt) return null;
  let h = Number(mt[1]);
  const m = mt[2] ? Number(mt[2]) : 0;
  const ap = mt[3];
  if (!ap && mt[2] === undefined) return null; // a bare "14" is ambiguous
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap === 'pm' && h !== 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
  }
  if (h > 23 || m > 59) return null;
  return { h, m };
}

const REL_UNITS: [RegExp, number][] = [
  [/^(?:s|sec|secs|second|seconds)$/, 1000],
  [/^(?:m|min|mins|minute|minutes)$/, MINUTE],
  [/^(?:h|hr|hrs|hour|hours)$/, HOUR],
  [/^(?:d|day|days)$/, DAY],
  [/^(?:w|wk|wks|week|weeks)$/, 7 * DAY],
  [/^(?:y|yr|yrs|year|years)$/, 365 * DAY],
];

/** Parses Facebook's English timestamp strings, interpreted in Asia/Dhaka. Returns null if unparseable. */
export function parseFacebookTimestamp(raw: string, now: Date): Date | null {
  let s = raw
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:posted|shared|updated)\s+/, '')
    .replace(/\s+ago$/, '')
    .replace(/\s*·.*$/, '');
  s = s.replace(new RegExp(`^(?:${WEEKDAYS.join('|')}),\\s*`), '');
  if (!s) return null;

  if (s === 'just now' || s === 'now') return new Date(now);

  const rel = s.match(/^(\d+|an?)\s*([a-z]+)$/);
  if (rel) {
    const n = rel[1] === 'a' || rel[1] === 'an' ? 1 : Number(rel[1]);
    const unit = REL_UNITS.find(([re]) => re.test(rel[2]!));
    if (unit) return new Date(now.getTime() - n * unit[1]);
  }

  const [datePart = '', timePart, ...rest] = s.split(' at ');
  if (rest.length) return null;
  const clock = parseClock(timePart);
  if (!clock) return null;
  const today = dhakaParts(now);

  if (datePart === 'today' || datePart === 'yesterday') {
    const d = dhakaParts(new Date(now.getTime() - (datePart === 'yesterday' ? DAY : 0)));
    return fromDhaka(d.y, d.m, d.d, clock.h, clock.m);
  }

  const wd = WEEKDAYS.indexOf(datePart);
  if (wd >= 0) {
    const back = (today.dow - wd + 7) % 7 || 7;
    const d = dhakaParts(new Date(now.getTime() - back * DAY));
    return fromDhaka(d.y, d.m, d.d, clock.h, clock.m);
  }

  let month: number | undefined;
  let day: number | undefined;
  let year: number | undefined;
  let mt = datePart.match(/^([a-z]+)\.? (\d{1,2})(?:,? (\d{4}))?$/);
  if (mt) {
    month = MONTHS[mt[1]!];
    day = Number(mt[2]);
    year = mt[3] ? Number(mt[3]) : undefined;
  } else if ((mt = datePart.match(/^(\d{1,2}) ([a-z]+)\.?(?:,? (\d{4}))?$/))) {
    day = Number(mt[1]);
    month = MONTHS[mt[2]!];
    year = mt[3] ? Number(mt[3]) : undefined;
  }
  if (month === undefined || day === undefined || day < 1 || day > 31) return null;

  if (year !== undefined) return fromDhaka(year, month, day, clock.h, clock.m);
  let result = fromDhaka(today.y, month, day, clock.h, clock.m);
  if (result.getTime() > now.getTime() + HOUR) result = fromDhaka(today.y - 1, month, day, clock.h, clock.m);
  return result;
}
