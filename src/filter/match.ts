import type { Criteria } from '../config.js';
import type { Evaluation, Extracted } from '../types.js';
import { computeScore, type ScoreInput } from './score.js';

function drop(reason: string): Evaluation {
  return { matched: false, score: 0, dropReason: reason };
}

export function evaluate(ex: Extracted, post: ScoreInput, c: Criteria, now: Date): Evaluation {
  // 1–2. Seekers and non-listings.
  if (ex.isSeeker) return drop('seeker');
  if (ex.includeHits === 0) return drop('no include keyword');

  const areasConfigured = Object.keys(c.areas).length > 0;
  const tenantConfigured = Boolean(c.tenantType?.length);

  // 3. Strict mode: unknown value for any configured criterion → drop.
  if (c.strict) {
    if (areasConfigured && ex.areas.length === 0) return drop('area unknown (strict)');
    if (c.budget && ex.price === null) return drop('price unknown (strict)');
    if (c.bedrooms && ex.bedrooms === null) return drop('rooms unknown (strict)');
    if (tenantConfigured && ex.tenantTypes.length === 0) return drop('tenant type unknown (strict)');
    for (const f of c.features.required) {
      if (ex.features[f] === null) return drop(`${f} unknown (strict)`);
    }
  }

  // 4. Known value outside the configured range/set → drop.
  if (areasConfigured && ex.areas.length === 0 && ex.otherAreas.length > 0) {
    return drop(`area outside criteria (${ex.otherAreas.join(', ')})`);
  }
  if (c.budget && ex.price !== null && (ex.price < c.budget.min || ex.price > c.budget.max)) {
    return drop(`price ${ex.price} outside budget`);
  }
  if (c.bedrooms && ex.bedrooms !== null && (ex.bedrooms < c.bedrooms.min || ex.bedrooms > c.bedrooms.max)) {
    return drop(`${ex.bedrooms} rooms outside range`);
  }
  if (tenantConfigured && ex.tenantTypes.length > 0 && !ex.tenantTypes.some((t) => c.tenantType!.includes(t))) {
    return drop(`tenant type conflict (${ex.tenantTypes.join(', ')})`);
  }
  if (c.gender && ex.genders.length > 0 && !ex.genders.includes(c.gender)) {
    return drop(`gender conflict (${ex.genders.join(', ')})`);
  }
  for (const f of c.features.required) {
    if (ex.features[f] === false) return drop(`${f} explicitly absent`);
  }
  if (
    c.excludeListingTypes.length > 0 &&
    ex.listingTypes.length > 0 &&
    ex.listingTypes.every((t) => c.excludeListingTypes.includes(t))
  ) {
    return drop(`listing type excluded (${ex.listingTypes.join(', ')})`);
  }

  // 5. Score.
  return { matched: true, score: computeScore(ex, post, c, now), dropReason: null };
}
