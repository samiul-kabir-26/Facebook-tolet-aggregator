import type { Criteria } from '../config.js';
import type { Evaluation, Extracted, FeatureName } from '../types.js';
import { computeScore, type ScoreInput } from './score.js';

const FEATURE_LABEL: Record<FeatureName, string> = { attachedBath: 'Attached bath', balcony: 'Balcony' };
const FEATURE_ABSENT: Record<FeatureName, string> = {
  attachedBath: 'Common bath, no attached bath',
  balcony: 'No balcony',
};

const taka = (n: number) => `৳${n.toLocaleString('en-US')}`;
const range = (r: { min: number; max: number }) => (r.min === r.max ? String(r.min) : `${r.min}–${r.max}`);

/** Dropped posts carry a plain-English reason shown in the report's "Filtered out" tab. */
function drop(reason: string): Evaluation {
  return { matched: false, score: 0, dropReason: reason };
}

export function evaluate(ex: Extracted, post: ScoreInput, c: Criteria, now: Date): Evaluation {
  // 1–2. Seekers and non-listings.
  if (ex.isSeeker) return drop('Someone looking for a place (not an offer)');
  if (ex.includeHits === 0) return drop("Doesn't look like a to-let post");

  const tenantConfigured = Boolean(c.tenantType?.length);

  // 3. Area hard filter: the post names only known areas outside the
  // configured list (e.g. only Mirpur while searching Farmgate) → drop.
  // No area mentioned at all still passes (unknown, scored down).
  if (c.dropOtherAreas && Object.keys(c.areas).length > 0 && ex.areas.length === 0 && ex.otherAreas.length > 0) {
    return drop(`In ${ex.otherAreas.join(' / ')}, outside your areas`);
  }

  // 4. Strict mode: unknown value for any configured criterion → drop.
  if (c.strict) {
    if (c.budget && ex.price === null) return drop('Rent not mentioned (strict mode)');
    if (c.bedrooms && ex.bedrooms === null) return drop('Number of rooms not mentioned (strict mode)');
    if (tenantConfigured && ex.tenantTypes.length === 0) return drop('Bachelor/family not mentioned (strict mode)');
    for (const f of c.features.required) {
      if (ex.features[f] === null) return drop(`${FEATURE_LABEL[f]} not mentioned (strict mode)`);
    }
  }

  // 5. Known value outside the configured range/set → drop.
  if (c.budget && ex.price !== null && (ex.price < c.budget.min || ex.price > c.budget.max)) {
    return drop(`Rent ${taka(ex.price)} is outside your budget (${taka(c.budget.min)}–${taka(c.budget.max)})`);
  }
  if (c.bedrooms && ex.bedrooms !== null && (ex.bedrooms < c.bedrooms.min || ex.bedrooms > c.bedrooms.max)) {
    return drop(`${ex.bedrooms} room(s); you want ${range(c.bedrooms)}`);
  }
  if (tenantConfigured && ex.tenantTypes.length > 0 && !ex.tenantTypes.some((t) => c.tenantType!.includes(t))) {
    return drop(`Only for ${ex.tenantTypes.join(' / ')}`);
  }
  if (c.gender && ex.genders.length > 0 && !ex.genders.includes(c.gender)) {
    return drop(`Only for ${ex.genders.map((g) => (g === 'female' ? 'females' : 'males')).join(' / ')}`);
  }
  for (const f of c.features.required) {
    if (ex.features[f] === false) return drop(FEATURE_ABSENT[f]);
  }
  if (
    c.excludeListingTypes.length > 0 &&
    ex.listingTypes.length > 0 &&
    ex.listingTypes.every((t) => c.excludeListingTypes.includes(t))
  ) {
    return drop(ex.listingTypes.includes('seat') ? 'Mess seat only' : `Listing type: ${ex.listingTypes.join(', ')}`);
  }

  // 6. Score.
  return { matched: true, score: computeScore(ex, post, c, now), dropReason: null };
}
