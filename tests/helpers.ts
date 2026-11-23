import { parseConfig, type Criteria } from '../src/config.js';
import example from '../config.example.json' with { type: 'json' };

export function exampleCriteria(overrides: Partial<Criteria> = {}): Criteria {
  const cfg = parseConfig(example);
  return { ...cfg.criteria, ...overrides };
}
