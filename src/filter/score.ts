import type { Criteria } from '../config.js';
import type { Extracted } from '../types.js';

export interface ScoreInput {
  imageCount: number;
  postedAt: Date | null;
}

const HOUR = 3600_000;

/** Integer score; higher is better. Assumes the post already passed the hard filters in match.ts. */
export function computeScore(ex: Extracted, post: ScoreInput, c: Criteria, now: Date): number {
  let score = 0;
  const areasConfigured = Object.keys(c.areas).length > 0;

  if (areasConfigured) {
    if (ex.areas.length > 0) score += 40;
    else if (!c.strict) score -= 15;
  }

  if (c.budget) {
    if (ex.price !== null) score += 30;
    else if (!c.strict) score -= 10;
  }

  if (c.bedrooms) {
    if (ex.bedrooms !== null) score += 20;
    else if (!c.strict) score -= 5;
  }

  if (c.tenantType?.length && ex.tenantTypes.some((t) => c.tenantType!.includes(t))) score += 10;

  for (const f of c.features.required) {
    if (ex.features[f] === true) score += 15;
    else if (!c.strict) score -= 5;
  }
  for (const f of c.features.preferred) {
    if (ex.features[f] === true) score += 5;
  }

  score += Math.min(15, Math.max(0, ex.includeHits - 1) * 5);

  if (post.imageCount >= 1) score += 5;

  if (post.postedAt) {
    const age = now.getTime() - post.postedAt.getTime();
    if (age <= 24 * HOUR) score += 10;
    else if (age <= 72 * HOUR) score += 5;
  }
  return score;
}
