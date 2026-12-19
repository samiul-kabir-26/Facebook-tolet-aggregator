import { parseConfig, type Criteria } from '../src/config.js';
// A fully-populated criteria (budget, rooms, areas, features, …) so the filter/score
// logic stays under test. The shipped config.example.json is intentionally minimal
// (bachelor only, no rent/room limits), so it is not used as the test reference.
import example from './fixtures/criteria.example.json' with { type: 'json' };

export function exampleCriteria(overrides: Partial<Criteria> = {}): Criteria {
  const cfg = parseConfig(example);
  return { ...cfg.criteria, ...overrides };
}
