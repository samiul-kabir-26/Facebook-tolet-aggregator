import type { Criteria } from '../config.js';
import type { Extracted, FeatureFlags, Gender, ListingType, TenantType } from '../types.js';
import { foldBangla, normalizeText } from './normalize.js';

// ---------------------------------------------------------------------------
// Term matching helpers. All matching runs on normalizeText() output, so every
// keyword and regex source is normalized the same way (NFKC decomposes Bangla
// nukta letters such as ড় / য়, so literals must go through NFKC as well).
// ---------------------------------------------------------------------------

const BN = '\\u0980-\\u09FF';

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Regex source for a literal keyword: word-boundary aware for Latin edges, substring for Bangla. */
export function termPattern(term: string): string {
  const t = normalizeText(term);
  const pre = /^[a-z0-9]/.test(t) ? '(?<![a-z0-9])' : '';
  const post = /[a-z0-9]$/.test(t) ? '(?![a-z0-9])' : '';
  return pre + escapeRe(t) + post;
}

const termCache = new Map<string, RegExp>();
function termRe(term: string): RegExp {
  let re = termCache.get(term);
  if (!re) {
    re = new RegExp(termPattern(term));
    termCache.set(term, re);
  }
  return re;
}

export function containsTerm(textNorm: string, term: string): boolean {
  return termRe(term).test(textNorm);
}

/** Compile a hand-written regex source that may contain Bangla literals. */
function rx(src: string, flags = ''): RegExp {
  return new RegExp(foldBangla(src.normalize('NFKC')), flags);
}

/** Normalizes a Bangla literal the same way post text is normalized. */
const bn = (s: string) => foldBangla(s.normalize('NFKC'));

function anyRe(res: RegExp[], text: string): boolean {
  return res.some((r) => r.test(text));
}

// ---------------------------------------------------------------------------
// Price
// ---------------------------------------------------------------------------

const RENT_TERMS = ['rent', 'rental', 'tk', 'taka', 'bdt', 'bhara', 'vara', 'vhara', 'ভাড়া', 'টাকা', '৳', '/-', '/='];
const IGNORE_TERMS = [
  'advance', 'adv', 'অগ্রিম', 'এডভান্স', 'অ্যাডভান্স', 'deposit', 'security money', 'জামানত',
  'service charge', 'সার্ভিস চার্জ', 'gas bill', 'গ্যাস বিল', 'current bill', 'electricity', 'বিদ্যুৎ বিল',
  'utility', 'utilities', 'sqft', 'sq ft', 'sft', 'square feet', 'স্কয়ার ফিট', 'বর্গফুট',
  'floor', 'তলা', 'phone', 'mobile', 'call', 'contact', 'whatsapp', 'imo', 'যোগাযোগ', 'মোবাইল', 'ফোন',
  'road', 'রোড', 'block', 'ব্লক', 'sector', 'সেক্টর', 'house no', 'বাড়ি নং', 'বাসা নং',
];

const RENT_KW_RE = new RegExp(RENT_TERMS.map(termPattern).join('|'), 'g');
const IGNORE_KW_RE = new RegExp(IGNORE_TERMS.map(termPattern).join('|'), 'g');
const PHONE_RE = /(?:\+?88[\s-]?)?01[3-9]\d{2}[\s-]?\d{3}[\s-]?\d{3}/g;
const NUMBER_RE = rx('(?<![\\d.,])(\\d{1,3}(?:,\\d{2,3})+|\\d+(?:\\.\\d+)?)(?:\\s*(k(?![a-z])|হাজার|hajar|hazar))?(?![\\d])', 'g');

const PRICE_MIN = 2000;
const PRICE_MAX = 500000;
const RENT_NEAR = 40;

interface Span {
  start: number;
  end: number;
}

function spans(re: RegExp, text: string): Span[] {
  const out: Span[] = [];
  for (const m of text.matchAll(re)) out.push({ start: m.index, end: m.index + m[0].length });
  return out;
}

function distance(a: Span, b: Span): number {
  if (b.end <= a.start) return a.start - b.end;
  if (b.start >= a.end) return b.start - a.end;
  return 0;
}

function nearest(num: Span, kws: Span[]): number {
  let best = Infinity;
  for (const k of kws) best = Math.min(best, distance(num, k));
  return best;
}

const BN_NUMBER_WORDS: Record<string, number> = {
  'এক': 1, 'দেড়': 1.5, 'দুই': 2, 'আড়াই': 2.5, 'তিন': 3, 'চার': 4, 'পাঁচ': 5, 'ছয়': 6, 'সাত': 7, 'আট': 8,
  'নয়': 9, 'দশ': 10, 'এগারো': 11, 'এগার': 11, 'বারো': 12, 'বার': 12, 'তেরো': 13, 'তের': 13, 'চৌদ্দ': 14,
  'পনেরো': 15, 'পনের': 15, 'ষোল': 16, 'ষোলো': 16, 'সতেরো': 17, 'সতের': 17, 'আঠারো': 18, 'আঠার': 18, 'উনিশ': 19,
  'বিশ': 20, 'পঁচিশ': 25, 'ত্রিশ': 30,
};
const BN_NUM_MAP = new Map(Object.entries(BN_NUMBER_WORDS).map(([k, v]) => [bn(k), v]));
const BN_NUM_ALT = [...BN_NUM_MAP.keys()].sort((a, b) => b.length - a.length).map(escapeRe).join('|');
const HAJAR = '(?:হাজার|hajar|hazar)';
/** "সাড়ে ছয় হাজার" → 6500, "দশ হাজার" → 10000 */
const BN_WORD_THOUSANDS_RE = rx(`(?<![${BN}])(সাড়ে\\s*)?(${BN_NUM_ALT})\\s*${HAJAR}`, 'g');
/** "৬ হাজার ৫০০" → 6500 */
const DIGIT_THOUSANDS_HUNDREDS_RE = rx(`(?<![\\d.,])(\\d{1,3})\\s*${HAJAR}\\s*(\\d{3})(?!\\d)`, 'g');

/** Rewrites Bangla number words / "x হাজার yyy" as plain digits so the number scanner sees them. */
export function expandBanglaNumbers(textNorm: string): string {
  return textNorm
    .replace(BN_WORD_THOUSANDS_RE, (_m, sare: string | undefined, word: string) =>
      String(Math.round(((BN_NUM_MAP.get(word) ?? 0) + (sare ? 0.5 : 0)) * 1000)),
    )
    .replace(DIGIT_THOUSANDS_HUNDREDS_RE, (_m, th: string, rest: string) => String(Number(th) * 1000 + Number(rest)));
}

export function extractPrice(textNorm: string): number | null {
  const text = expandBanglaNumbers(textNorm).replace(PHONE_RE, (m) => '#'.repeat(m.length));
  const rentKws = spans(RENT_KW_RE, text);
  const ignoreKws = spans(IGNORE_KW_RE, text);

  const candidates: { value: number; rentDist: number; idx: number }[] = [];
  for (const m of text.matchAll(NUMBER_RE)) {
    const raw = m[1];
    if (!raw) continue;
    const isK = Boolean(m[2]);
    let value = parseFloat(raw.replace(/,/g, ''));
    if (isK) value *= 1000;
    value = Math.round(value);
    if (value < PRICE_MIN || value > PRICE_MAX) continue;

    const span = { start: m.index, end: m.index + m[0].length };
    const rentDist = nearest(span, rentKws);
    const ignoreDist = nearest(span, ignoreKws);
    if (ignoreDist <= 25 && ignoreDist <= rentDist) continue;
    // Bare years ("from January 2026") are not rents unless a currency marker is adjacent.
    if (!isK && !raw.includes(',') && value >= 2015 && value <= 2035 && rentDist > 1) continue;
    candidates.push({ value, rentDist, idx: span.start });
  }
  if (candidates.length === 0) return null;

  const near = candidates.filter((c) => c.rentDist <= RENT_NEAR);
  if (near.length > 0) {
    near.sort((a, b) => a.rentDist - b.rentDist || a.idx - b.idx);
    return near[0]!.value;
  }
  return candidates[0]!.value;
}

// ---------------------------------------------------------------------------
// Bedrooms / rooms
// ---------------------------------------------------------------------------

const WORD_NUMS: Record<string, number> = {
  one: 1, single: 1, two: 2, double: 2, three: 3, four: 4,
  ekta: 1, ek: 1, duita: 2, duta: 2, dui: 2, tinta: 3, tin: 3, charta: 4, char: 4,
  'এক': 1, 'একটি': 1, 'একটা': 1, 'সিঙ্গেল': 1, 'দুই': 2, 'দুইটি': 2, 'দুটি': 2, 'দুটো': 2, 'দুইটা': 2,
  'তিন': 3, 'তিনটি': 3, 'তিনটা': 3, 'চার': 4, 'চারটি': 4, 'চারটা': 4,
};

const ROOM_UNIT_LATIN = '(?:bed(?:room)?s?|bhk|br|rooms?)(?![a-z])';
const ROOM_UNIT_BN = '(?:রুম|বেড|কক্ষ)';

const BED_DIGIT_RE = rx(`(?<![\\d.,])(\\d)\\s*(?:টি|টা|খানা|ti|ta|t)?\\s*(?:${ROOM_UNIT_LATIN}|${ROOM_UNIT_BN})`, 'g');
/** "রুম ২টি", "bedroom: 2" (count after the noun). */
const BED_DIGIT_AFTER_RE = rx(
  `(?<![a-z])(?:bed ?rooms?|rooms?)\\s*[:ঃ-]?\\s*(\\d)(?:\\s*(?:টি|টা|ti|ta))?(?![\\d,.]|\\s*(?:k|tk|taka|টাকা|হাজার)(?![a-z]))|(?:বেড ?রুম|রুম|কক্ষ)\\s*[:ঃ-]?\\s*(\\d)\\s*(?:টি|টা)(?![\\d])`,
  'g',
);
const BED_WORD_LATIN_RE = rx(
  `(?<![a-z])(one|single|two|double|three|four|ekta|ek|duita|duta|dui|tinta|tin|charta|char)\\s*(?:bed(?:room)?s?|rooms?|rum)(?![a-z])`,
  'g',
);
const BED_WORD_BN_RE = rx(
  `(?<![${BN}])(একটি|একটা|এক|সিঙ্গেল|দুইটি|দুইটা|দুটি|দুটো|দুই|তিনটি|তিনটা|তিন|চারটি|চারটা|চার)\\s*${ROOM_UNIT_BN}`,
  'g',
);

const WORD_NUMS_NORM = new Map(Object.entries(WORD_NUMS).map(([k, v]) => [bn(k), v]));

export function extractBedrooms(textNorm: string, listingTypes: ListingType[] = []): number | null {
  const found: { idx: number; n: number }[] = [];
  for (const m of textNorm.matchAll(BED_DIGIT_RE)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 9) found.push({ idx: m.index, n });
  }
  for (const m of textNorm.matchAll(BED_DIGIT_AFTER_RE)) {
    const n = Number(m[1] ?? m[2]);
    if (n >= 1 && n <= 9) found.push({ idx: m.index, n });
  }
  for (const re of [BED_WORD_LATIN_RE, BED_WORD_BN_RE]) {
    for (const m of textNorm.matchAll(re)) {
      const n = WORD_NUMS_NORM.get(m[1] ?? '');
      if (n) found.push({ idx: m.index, n });
    }
  }
  if (found.length === 0) return null;
  // A sublet/room post often mentions the whole flat ("3 bed flat, 1 room sublet"):
  // the room on offer is the smallest number mentioned.
  if (listingTypes.includes('sublet') || listingTypes.includes('room')) {
    return Math.min(...found.map((f) => f.n));
  }
  found.sort((a, b) => a.idx - b.idx);
  return found[0]!.n;
}

// ---------------------------------------------------------------------------
// Areas
// ---------------------------------------------------------------------------

/** Well-known Dhaka areas, used to detect posts that are clearly somewhere else. */
export const KNOWN_DHAKA_AREAS: Record<string, string[]> = {
  Mirpur: ['mirpur', 'মিরপুর'],
  Uttara: ['uttara', 'উত্তরা'],
  Mohammadpur: ['mohammadpur', 'mohammodpur', 'মোহাম্মদপুর'],
  Dhanmondi: ['dhanmondi', 'ধানমন্ডি', 'ধানমণ্ডি'],
  Gulshan: ['gulshan', 'গুলশান'],
  Banani: ['banani', 'বনানী'],
  Badda: ['badda', 'বাড্ডা'],
  Rampura: ['rampura', 'রামপুরা'],
  Bashundhara: ['bashundhara', 'বসুন্ধরা'],
  Khilgaon: ['khilgaon', 'খিলগাঁও'],
  Motijheel: ['motijheel', 'মতিঝিল'],
  Jatrabari: ['jatrabari', 'যাত্রাবাড়ী', 'যাত্রাবাড়ি'],
  Malibagh: ['malibagh', 'মালিবাগ'],
  Moghbazar: ['moghbazar', 'mogbazar', 'মগবাজার'],
  Shyamoli: ['shyamoli', 'শ্যামলী'],
  Adabor: ['adabor', 'আদাবর'],
  Lalbagh: ['lalbagh', 'লালবাগ'],
  Wari: ['wari', 'ওয়ারী'],
  Baridhara: ['baridhara', 'বারিধারা'],
  Basabo: ['basabo', 'বাসাবো'],
  Shantinagar: ['shantinagar', 'শান্তিনগর'],
  Azimpur: ['azimpur', 'আজিমপুর'],
  Kallyanpur: ['kallyanpur', 'kalyanpur', 'কল্যাণপুর'],
  Agargaon: ['agargaon', 'আগারগাঁও'],
  Banasree: ['banasree', 'banashree', 'বনশ্রী'],
  Mohakhali: ['mohakhali', 'মহাখালী'],
  Savar: ['savar', 'সাভার'],
  Gazipur: ['gazipur', 'গাজীপুর'],
  Keraniganj: ['keraniganj', 'কেরানীগঞ্জ'],
  Narayanganj: ['narayanganj', 'নারায়ণগঞ্জ'],
};

function matchAreas(textNorm: string, areas: Record<string, string[]>): string[] {
  return Object.entries(areas)
    .filter(([, aliases]) => aliases.some((a) => containsTerm(textNorm, a)))
    .map(([name]) => name);
}

export function extractAreas(textNorm: string, configured: Record<string, string[]>) {
  const areas = matchAreas(textNorm, configured);
  const configuredAliases = new Set(Object.values(configured).flat().map(normalizeText));
  const configuredNames = new Set(Object.keys(configured).map((n) => n.toLowerCase()));
  const others: Record<string, string[]> = {};
  for (const [name, aliases] of Object.entries(KNOWN_DHAKA_AREAS)) {
    if (configuredNames.has(name.toLowerCase())) continue;
    const rest = aliases.filter((a) => !configuredAliases.has(normalizeText(a)));
    if (rest.length) others[name] = rest;
  }
  return { areas, otherAreas: matchAreas(textNorm, others) };
}

// ---------------------------------------------------------------------------
// Tenant type and gender
// ---------------------------------------------------------------------------

const FAMILY_RES = [rx('(?<![a-z])(?:famil(?:y|ies)|famili|fammily|femili)(?![a-z])'), rx('ফ্যামিলি|ফ্যামেলি|ফেমিলি|ফেমেলি|পরিবার')];
const BACHELOR_RES = [
  rx('(?<![a-z])(?:bachelors?|bachelar|bacelor|becholor|bechelor|students?|mess|job ?holders?|service ?holders?)(?![a-z])'),
  rx('ব্যাচেলর|ব্যাচেলার|ব্যচেলর|ব্যাচলর|বেচেলর|বেচেলার|ছাত্র|শিক্ষার্থী|চাকরিজীবী|চাকুরীজীবী|চাকরীজীবি|মেস(?!েজ|েঞ্জ)'),
];
const BACHELOR_NEGATED_RES = [
  rx('(?<![a-z])(?:no|not for|not allowed for)\\s+bachelors?(?![a-z])'),
  rx('bachelors?\\s+(?:not allowed|not permitted|are not allowed)'),
  rx(`(?:ব্যাচেলর|ব্যাচেলার)[^।.!\\n]{0,25}(?:না(?![${BN}])|নিষেধ|নয়|দেওয়া হবে না|দেয়া হবে না)`),
];
const FAMILY_ONLY_RES = [
  rx('(?<![a-z])(?:only (?:for )?(?:small )?famil(?:y|ies)|famil(?:y|ies) only)(?![a-z])'),
  rx('(?:শুধু|শুধুমাত্র|কেবল)\\s*(?:ছোট\\s*)?(?:ফ্যামিলি|ফ্যামেলি|পরিবার)'),
];

const FEMALE_RES = [
  rx('(?<![a-z])(?:female|ladies|lady|girls?|women|woman)(?![a-z])'),
  rx('মহিলা|মেয়ে|ছাত্রী|নারী|লেডিস'),
];
const MALE_RES = [rx('(?<![a-z])(?:male|boys?|gents)(?![a-z])'), rx('ছেলে|ছাত্র(?!ী)|পুরুষ|জেন্টস')];
const FEMALE_ONLY_RES = [
  rx('(?<![a-z])(?:only (?:for )?(?:female|ladies|girls|women)|(?:female|ladies|girls|women) only)(?![a-z])'),
  rx('(?:শুধু|শুধুমাত্র|কেবল)\\s*(?:মহিলা|মেয়ে|ছাত্রী)'),
];
const MALE_ONLY_RES = [
  rx('(?<![a-z])(?:only (?:for )?(?:male|boys|gents)|(?:male|boys|gents) only)(?![a-z])'),
  rx('(?:শুধু|শুধুমাত্র|কেবল)\\s*(?:ছেলে|ছাত্র(?!ী)|পুরুষ)'),
];

export function extractTenant(textNorm: string): { tenantTypes: TenantType[]; genders: Gender[] } {
  let family = anyRe(FAMILY_RES, textNorm);
  let bachelor = anyRe(BACHELOR_RES, textNorm);
  if (anyRe(BACHELOR_NEGATED_RES, textNorm)) bachelor = false;
  if (anyRe(FAMILY_ONLY_RES, textNorm)) {
    family = true;
    bachelor = false;
  }
  const tenantTypes: TenantType[] = [];
  if (family) tenantTypes.push('family');
  if (bachelor) tenantTypes.push('bachelor');

  let female = anyRe(FEMALE_RES, textNorm);
  let male = anyRe(MALE_RES, textNorm);
  if (anyRe(FEMALE_ONLY_RES, textNorm)) male = false;
  if (anyRe(MALE_ONLY_RES, textNorm)) female = false;
  const genders: Gender[] = [];
  if (male) genders.push('male');
  if (female) genders.push('female');
  return { tenantTypes, genders };
}

// ---------------------------------------------------------------------------
// Listing type
// ---------------------------------------------------------------------------

const LISTING_RES: Record<ListingType, RegExp[]> = {
  seat: [rx('(?<![a-z])seats?(?![a-z])'), rx('সিট(?!ি)')],
  sublet: [rx('(?<![a-z])sub[- ]?let(?![a-z])'), rx('সাবলেট|সাব-লেট|সাব লেট')],
  room: [
    rx('(?<![a-z])(?<!(?:bed|drawing|dining|living|wash|bath|store|class|show)\\s?)rooms?(?![a-z])'),
    rx('(?<!বেড|বেড |ড্রয়িং |ডাইনিং |ওয়াশ|বাথ)রুম'),
  ],
  flat: [rx('(?<![a-z])(?:flat|apartment)s?(?![a-z])'), rx('ফ্ল্যাট|ফ্লাট|ফ্লেট|অ্যাপার্টমেন্ট')],
};

export function extractListingTypes(textNorm: string): ListingType[] {
  return (Object.keys(LISTING_RES) as ListingType[]).filter((t) => anyRe(LISTING_RES[t], textNorm));
}

// ---------------------------------------------------------------------------
// Features: attached bath, balcony
// ---------------------------------------------------------------------------

const ATTACH_BN = '(?:এটাচ|এটাচড|এটাচ্ড|এ্যাটাচ|এ্যাটাচড|অ্যাটাচ|অ্যাটাচড|এটাস্ট|এ্যাটাস্ট|অ্যাটাস্ট|এটাষ্ট|সংযুক্ত|লাগোয়া)';
const BATH_BN = '(?:বাথ|বাথরুম|টয়লেট|ওয়াশরুম|ওয়াশ রুম)';
const ATTACHED_POS = [
  rx('at+ach(?:ed|d)?\\s*(?:bath|toilet|wash\\s?room)'),
  rx('(?:bath(?:room)?|toilet|wash\\s?room)\\s*(?:is\\s*)?at+ach(?:ed|d)?'),
  rx('(?<![a-z])with\\s+(?:an?\\s+)?(?:attached\\s+)?(?:bath(?:room)?|toilet|wash\\s?room)(?![a-z])'),
  rx('(?<![a-z])at+ach(?:ed|d)?(?![a-z])'),
  rx(`${ATTACH_BN}\\s*${BATH_BN}`),
  rx(`${BATH_BN}\\s*${ATTACH_BN}`),
  rx(ATTACH_BN),
];
const ATTACHED_NEG = [
  rx('(?<![a-z])(?:common|shared|sharing)\\s*(?:bath(?:room)?|toilet|wash\\s?room)'),
  rx('(?<![a-z])no attached'),
  rx(`(?:কমন|শেয়ার(?:ড)?)\\s*${BATH_BN}`),
];

const BALCONY_POS = [
  rx('(?<![a-z])(?:balcony|balconi|belcony|belconi|belkoni|balkoni|belkuni|veranda|verandah|baranda|barandah)(?![a-z])'),
  rx('বারান্দা|বেলকনি|ব্যালকনি|বেলকুনি|বেলকোনি|ব্যালকোনি|ব্যলকনি|বেলকনী'),
];
const BALCONY_NEG = [
  rx('(?<![a-z])(?:no|without)\\s+(?:a\\s+)?(?:balcony|veranda)'),
  rx('(?:বারান্দা|বেলকনি|ব্যালকনি|বেলকুনি)\\s*(?:নেই|নাই)'),
  rx('(?<![a-z])(?:balcony|belkoni|baranda)\\s+(?:nai|nei)(?![a-z])'),
];

export function extractFeatures(textNorm: string): FeatureFlags {
  const attachedBath = anyRe(ATTACHED_POS, textNorm) ? true : anyRe(ATTACHED_NEG, textNorm) ? false : null;
  const balcony = anyRe(BALCONY_NEG, textNorm) ? false : anyRe(BALCONY_POS, textNorm) ? true : null;
  return { attachedBath, balcony };
}

// ---------------------------------------------------------------------------

export function countIncludeHits(textNorm: string, includeKeywords: string[]): number {
  return includeKeywords.filter((k) => containsTerm(textNorm, k)).length;
}

export function isSeekerPost(textNorm: string, excludeKeywords: string[]): boolean {
  return excludeKeywords.some((k) => containsTerm(textNorm, k));
}

export function extract(textNorm: string, criteria: Criteria): Extracted {
  const listingTypes = extractListingTypes(textNorm);
  const { areas, otherAreas } = extractAreas(textNorm, criteria.areas);
  const { tenantTypes, genders } = extractTenant(textNorm);
  return {
    price: extractPrice(textNorm),
    bedrooms: extractBedrooms(textNorm, listingTypes),
    areas,
    otherAreas,
    tenantTypes,
    genders,
    listingTypes,
    features: extractFeatures(textNorm),
    isSeeker: isSeekerPost(textNorm, criteria.excludeKeywords),
    includeHits: countIncludeHits(textNorm, criteria.includeKeywords),
  };
}
