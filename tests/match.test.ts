import { describe, expect, it } from 'vitest';
import fixtures from './fixtures/posts.json' with { type: 'json' };
import { extract } from '../src/filter/extract.js';
import { evaluate } from '../src/filter/match.js';
import { normalizeText } from '../src/filter/normalize.js';
import { exampleCriteria } from './helpers.js';

const now = new Date('2026-11-23T12:00:00+06:00');
const post = { imageCount: 0, postedAt: null };

describe('fixtures', () => {
  const c = exampleCriteria();
  for (const f of fixtures) {
    it(f.id, () => {
      const ex = extract(normalizeText(f.text), c);
      const ev = evaluate(ex, post, c, now);
      const e = f.expect as Record<string, unknown>;
      if ('price' in e) expect(ex.price).toBe(e.price);
      if ('bedrooms' in e) expect(ex.bedrooms).toBe(e.bedrooms);
      if ('areas' in e) expect(ex.areas).toEqual(e.areas);
      if ('tenantTypes' in e) expect(ex.tenantTypes).toEqual(e.tenantTypes);
      if ('attachedBath' in e) expect(ex.features.attachedBath).toBe(e.attachedBath);
      if ('balcony' in e) expect(ex.features.balcony).toBe(e.balcony);
      if ('isSeeker' in e) expect(ex.isSeeker).toBe(e.isSeeker);
      if ('listingTypes' in e) expect(ex.listingTypes).toEqual(e.listingTypes);
      expect({ id: f.id, matched: ev.matched, reason: ev.dropReason }).toMatchObject({ matched: e.matched });
    });
  }
});

describe('strict vs non-strict', () => {
  const text = normalizeText('Farmgate e room available for bachelor');
  it('keeps unknowns with penalties when non-strict', () => {
    const c = exampleCriteria({ strict: false });
    const ev = evaluate(extract(text, c), post, c, now);
    expect(ev.matched).toBe(true);
    // +40 area, -10 price, +20 rooms? no: rooms unknown -5, +10 tenant, -5 attachedBath unknown, +5 extra include hits
    expect(ev.score).toBe(40 - 10 - 5 + 10 - 5 + 5);
  });
  it('drops unknowns when strict', () => {
    const c = exampleCriteria({ strict: true });
    const ev = evaluate(extract(text, c), post, c, now);
    expect(ev.matched).toBe(false);
  });
});

describe('budget boundaries', () => {
  const c = exampleCriteria({ budget: { min: 3000, max: 12000 } });
  const run = (price: string) =>
    evaluate(extract(normalizeText(`Farmgate single room, attached bath, rent ${price} tk`), c), post, c, now);
  it('includes min and max', () => {
    expect(run('3000').matched).toBe(true);
    expect(run('12000').matched).toBe(true);
  });
  it('excludes outside', () => {
    expect(run('12001').matched).toBe(false);
    expect(run('2999').matched).toBe(false);
  });
});

describe('score bonuses', () => {
  const c = exampleCriteria();
  const text = normalizeText('Rajabazar single room, attached bath, balcony, bachelor, rent 8000 tk');
  it('adds recency, image and feature bonuses', () => {
    const ex = extract(text, c);
    const base = evaluate(ex, post, c, now).score;
    const fresh = evaluate(ex, { imageCount: 2, postedAt: new Date(now.getTime() - 3600_000) }, c, now).score;
    expect(fresh - base).toBe(10 + 5);
    expect(base).toBeGreaterThanOrEqual(40 + 30 + 20 + 10 + 15 + 5);
  });
  it('drops posts restricted to the other gender when gender is set', () => {
    const cg = exampleCriteria({ gender: 'male' });
    const ex = extract(normalizeText('Farmgate room for female only, attached bath, 7000 tk'), cg);
    expect(evaluate(ex, post, cg, now).matched).toBe(false);
  });
});
