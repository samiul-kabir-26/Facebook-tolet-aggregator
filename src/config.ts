import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { FEATURE_NAMES, GENDERS, LISTING_TYPES, TENANT_TYPES } from './types.js';

export const CONFIG_PATH = path.resolve('config.json');
export const EXAMPLE_CONFIG_PATH = path.resolve('config.example.json');

/** Accepts www/m/mbasic/web facebook group URLs and returns https://www.facebook.com/groups/<id>. */
export function normalizeGroupUrl(input: string): string | null {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (!/(^|\.)facebook\.com$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/groups\/([^/?#]+)/);
  if (!m?.[1]) return null;
  return `https://www.facebook.com/groups/${m[1]}`;
}

const range = z
  .object({ min: z.number().int().nonnegative(), max: z.number().int().positive() })
  .refine((r) => r.min <= r.max, { message: 'min must be <= max' });

const delayRange = z
  .tuple([z.number().int().nonnegative(), z.number().int().nonnegative()])
  .refine(([a, b]) => a <= b, { message: 'first value must be <= second value' });

const groupSchema = z.object({
  name: z.string().min(1),
  url: z
    .string()
    .refine((u) => normalizeGroupUrl(u) !== null, {
      message: 'must be a Facebook group URL like https://www.facebook.com/groups/1234567890',
    })
    .transform((u) => normalizeGroupUrl(u) as string),
});

const scrapeSchema = z.object({
  maxPostsPerGroup: z.number().int().positive().default(150),
  maxScrollsPerGroup: z.number().int().positive().default(60),
  scrollDelayMs: delayRange.default([3000, 8000]),
  groupDelayMs: delayRange.default([20000, 60000]),
  staleStopThreshold: z.number().int().positive().default(3),
});

const criteriaSchema = z.object({
  includeKeywords: z.array(z.string().min(1)).min(1),
  excludeKeywords: z.array(z.string().min(1)).default([]),
  areas: z.record(z.string(), z.array(z.string().min(1)).min(1)).default({}),
  // Rent and room count are intentionally unconstrained by default (no UI to set them).
  budget: range.optional(),
  bedrooms: range.optional(),
  // Default filter: bachelor to-let posts.
  tenantType: z.array(z.enum(TENANT_TYPES)).default(['bachelor']),
  gender: z.enum(GENDERS).nullable().optional(),
  features: z
    .object({
      required: z.array(z.enum(FEATURE_NAMES)).default([]),
      preferred: z.array(z.enum(FEATURE_NAMES)).default([]),
    })
    .default({ required: [], preferred: [] }),
  excludeListingTypes: z.array(z.enum(LISTING_TYPES)).default([]),
  strict: z.boolean().default(false),
  // A post that names only known areas outside the configured list (e.g. only
  // Mirpur/Uttara when searching Farmgate) is dropped, not just scored down.
  dropOtherAreas: z.boolean().default(true),
  // Minimum score for a post to enter the notification outbox (Discord list).
  notifyMinScore: z.number().int().default(15),
});

const nightlySchema = z.object({
  // Local run time (Asia/Dhaka), "HH:MM". 22:00 or 00:00 — Samiul to confirm;
  // the systemd timer / scheduler reads this, the value itself runs nothing.
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM')
    .default('22:00'),
  // Window overlap behind the last completed run, so boundary posts are
  // re-seen and deduped instead of missed.
  overlapHours: z.number().min(0).max(48).default(2),
  // Random start delay in cron mode, so runs are not at a predictable second.
  jitterMinutes: z.number().int().min(0).max(60).default(10),
  // Hard caps for the unattended 24h run (much shallower than attended).
  maxPostsPerGroup: z.number().int().positive().default(50),
  maxScrollsPerGroup: z.number().int().positive().default(30),
});

export const configSchema = z.object({
  groups: z.array(groupSchema).default([]),
  lookbackDays: z.number().int().min(1).max(90).default(7),
  scrape: scrapeSchema.default({
    maxPostsPerGroup: 150,
    maxScrollsPerGroup: 60,
    scrollDelayMs: [3000, 8000],
    groupDelayMs: [20000, 60000],
    staleStopThreshold: 3,
  }),
  criteria: criteriaSchema,
  nightly: nightlySchema.default({
    time: '22:00',
    overlapHours: 2,
    jitterMinutes: 10,
    maxPostsPerGroup: 50,
    maxScrollsPerGroup: 30,
  }),
});

export type Config = z.infer<typeof configSchema>;
export type Criteria = Config['criteria'];
export type GroupConfig = Config['groups'][number];

export class ConfigError extends Error {}

export function readRawConfig(): Record<string, unknown> {
  if (!fs.existsSync(CONFIG_PATH)) {
    if (!fs.existsSync(EXAMPLE_CONFIG_PATH)) throw new ConfigError('config.json not found.');
    fs.copyFileSync(EXAMPLE_CONFIG_PATH, CONFIG_PATH);
  }
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as Record<string, unknown>;
  } catch (e) {
    throw new ConfigError(`config.json is not valid JSON: ${(e as Error).message}`);
  }
}

export function writeRawConfig(raw: Record<string, unknown>): void {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(raw, null, 2) + '\n');
}

export function parseConfig(raw: unknown): Config {
  const res = configSchema.safeParse(raw);
  if (!res.success) {
    const lines = res.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new ConfigError(`Invalid config.json:\n${lines.join('\n')}`);
  }
  return res.data;
}

export function loadConfig(): Config {
  return parseConfig(readRawConfig());
}

export interface Credentials {
  email: string;
  password: string;
}

/** Optional credentials from .env (FB_EMAIL / FB_PASSWORD). Never logged. */
export function loadCredentials(): Credentials | null {
  const envPath = path.resolve('.env');
  if (fs.existsSync(envPath)) {
    try {
      process.loadEnvFile(envPath);
    } catch {
      /* ignore malformed .env; treated as no credentials */
    }
  }
  const email = process.env.FB_EMAIL?.trim();
  const password = process.env.FB_PASSWORD;
  if (!email || !password) return null;
  return { email, password };
}
