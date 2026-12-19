import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { openDb } from '../src/db/client.js';
import { LATEST_SCHEMA_VERSION } from '../src/db/migrations.js';
import { Repository, type StoredPostInput } from '../src/db/repository.js';
import { evaluate } from '../src/filter/match.js';
import { extract } from '../src/filter/extract.js';
import { normalizeText } from '../src/filter/normalize.js';
import { acquireRunLock, RunInProgressError } from '../src/runLock.js';
import { computeCutoff } from '../src/scrape.js';
import { exampleCriteria } from './helpers.js';
import example from './fixtures/criteria.example.json' with { type: 'json' };

function tmpDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tolet-')), 'test.db');
}

function stored(id: string, hash: string, matched = true, score = 50): StoredPostInput {
  return {
    post: {
      id,
      groupUrl: 'https://www.facebook.com/groups/1',
      groupName: 'G1',
      author: 'A',
      permalink: `https://www.facebook.com/groups/1/posts/${id}/`,
      text: 'Farmgate room',
      postedAt: new Date(),
      rawTimestamp: '1h',
      imageCount: 0,
      dateUnknown: false,
    },
    textNorm: 'farmgate room',
    contentHash: hash,
    extracted: {
      price: 6000,
      bedrooms: 1,
      areas: ['Farmgate'],
      otherAreas: [],
      tenantTypes: ['bachelor'],
      genders: [],
      listingTypes: ['room'],
      features: { attachedBath: true, balcony: null },
      isSeeker: false,
      includeHits: 2,
    },
    evaluation: { matched, score, dropReason: matched ? null : 'x' },
  };
}

describe('migrations', () => {
  it('creates fresh DB at latest version with state columns', () => {
    const db = openDb(tmpDb());
    expect(db.pragma('user_version', { simple: true })).toBe(LATEST_SCHEMA_VERSION);
    const cols = (db.prepare('PRAGMA table_info(posts)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('user_state');
    expect(cols).toContain('notified_at');
    expect(cols).toContain('discord_message_id');
    db.close();
  });

  it('migrates a pre-migration DB in place, preserving rows', () => {
    const file = tmpDb();
    const old = new Database(file);
    old.exec(`CREATE TABLE runs (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at INTEGER NOT NULL,
      finished_at INTEGER, posts_seen INTEGER NOT NULL DEFAULT 0, posts_new INTEGER NOT NULL DEFAULT 0,
      posts_matched INTEGER NOT NULL DEFAULT 0, lookback_days INTEGER, groups_json TEXT, errors TEXT);
      CREATE TABLE posts (id TEXT PRIMARY KEY, group_url TEXT NOT NULL, group_name TEXT NOT NULL, author TEXT,
      permalink TEXT, text TEXT NOT NULL, text_norm TEXT NOT NULL, content_hash TEXT NOT NULL, posted_at INTEGER,
      raw_timestamp TEXT, date_unknown INTEGER NOT NULL DEFAULT 0, image_count INTEGER NOT NULL DEFAULT 0,
      price INTEGER, bedrooms INTEGER, areas TEXT, tenant_type TEXT, genders TEXT, listing_types TEXT,
      attached_bath INTEGER, balcony INTEGER, is_seeker INTEGER NOT NULL DEFAULT 0,
      matched INTEGER NOT NULL DEFAULT 0, score INTEGER NOT NULL DEFAULT 0, drop_reason TEXT,
      first_seen_run INTEGER NOT NULL, last_seen_run INTEGER NOT NULL);
      INSERT INTO runs (started_at, finished_at) VALUES (1000, 2000);
      INSERT INTO runs (started_at) VALUES (3000);`);
    old.close();

    const db = openDb(file);
    expect(db.pragma('user_version', { simple: true })).toBe(LATEST_SCHEMA_VERSION);
    const runs = db.prepare('SELECT status FROM runs ORDER BY id').all() as { status: string }[];
    expect(runs.map((r) => r.status)).toEqual(['success', 'failed']);
    // Re-opening is a no-op.
    db.close();
    const again = openDb(file);
    expect(again.pragma('user_version', { simple: true })).toBe(LATEST_SCHEMA_VERSION);
    again.close();
  });
});

describe('outbox + user state', () => {
  it('sends each post once, collapses cross-group copies, state blocks re-send', () => {
    const repo = new Repository(openDb(tmpDb()));
    const run = repo.createRun(new Date(), 1);
    repo.upsertPosts([stored('1', 'hashA'), stored('2', 'hashA'), stored('3', 'hashB'), stored('4', 'hashC', false)], run);
    repo.finishRun(run, { postsSeen: 4, postsNew: 4, postsMatched: 3, groups: [], errors: [] });

    const pending = repo.pendingNotifications(15);
    expect(pending.map((p) => p.id).sort()).toEqual(['1', '3']); // copy 2 collapsed, unmatched 4 excluded

    repo.markNotified(pending.find((p) => p.id === '1')!, 'discord-123');
    expect(repo.pendingNotifications(15).map((p) => p.id)).toEqual(['3']);
    expect(repo.getPost('2')!.notified_at).not.toBeNull(); // copy marked too
    expect(repo.getPost('2')!.discord_message_id).toBe('discord-123');

    repo.setUserState(repo.getPost('3')!, 'dismissed');
    expect(repo.pendingNotifications(15)).toEqual([]);
    expect(repo.getPost('3')!.user_state).toBe('dismissed');

    // Re-scraping the same posts must not clear state/notified.
    const run2 = repo.createRun(new Date(), 1);
    repo.upsertPosts([stored('1', 'hashA'), stored('3', 'hashB')], run2);
    expect(repo.getPost('1')!.notified_at).not.toBeNull();
    expect(repo.getPost('3')!.user_state).toBe('dismissed');
    expect(repo.pendingNotifications(15)).toEqual([]);
  });

  it('respects notify min score and records run status', () => {
    const repo = new Repository(openDb(tmpDb()));
    const run = repo.createRun(new Date(), 1);
    repo.upsertPosts([stored('9', 'hashZ', true, 5)], run);
    expect(repo.pendingNotifications(15)).toEqual([]);
    expect(repo.pendingNotifications(0)).toHaveLength(1);
    repo.finishRun(run, { postsSeen: 1, postsNew: 1, postsMatched: 1, groups: [], errors: ['g: boom'] });
    expect(repo.lastCompletedRun()!.status).toBe('partial');
  });
});

describe('computeCutoff', () => {
  const now = new Date('2026-12-20T22:00:00+06:00');
  it('explicit days is wall-clock', () => {
    expect(computeCutoff({ now, lookbackDays: 1, explicitDays: 7 }).getTime()).toBe(now.getTime() - 7 * 86400_000);
  });
  it('extends back to last completed run after a missed night', () => {
    const last = now.getTime() - 3 * 86400_000;
    const cutoff = computeCutoff({ now, lookbackDays: 1, lastCompletedFinishedAt: last, overlapHours: 2 });
    expect(cutoff.getTime()).toBe(last - 2 * 3600_000);
  });
  it('caps extension at 7 days', () => {
    const last = now.getTime() - 30 * 86400_000;
    expect(computeCutoff({ now, lookbackDays: 1, lastCompletedFinishedAt: last }).getTime()).toBe(
      now.getTime() - 7 * 86400_000,
    );
  });
});

describe('run lock', () => {
  it('blocks a second holder and releases', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tolet-lock-')), 'scrape.lock');
    const release = acquireRunLock(file);
    expect(() => acquireRunLock(file)).toThrow(RunInProgressError);
    release();
    const release2 = acquireRunLock(file);
    release2();
  });
  it('takes over a stale lock from a dead pid', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tolet-lock-')), 'scrape.lock');
    fs.writeFileSync(file, JSON.stringify({ pid: 999999, startedAt: Date.now() }));
    const release = acquireRunLock(file);
    release();
  });
});

describe('config + area filter', () => {
  it('nightly defaults apply to old config files', () => {
    const cfg = parseConfig(example);
    expect(cfg.nightly.time).toBe('22:00');
    expect(cfg.nightly.overlapHours).toBe(2);
    expect(cfg.criteria.notifyMinScore).toBe(15);
  });
  it('drops posts only in other areas, keeps no-area posts', () => {
    const c = exampleCriteria();
    const post = { imageCount: 0, postedAt: null };
    const mirpur = evaluate(extract(normalizeText('Mirpur 10 single room bhara bachelor rent 6000 attached bath'), c), post, c, new Date());
    expect(mirpur.matched).toBe(false);
    expect(mirpur.dropReason).toContain('outside your areas');
    const noArea = evaluate(extract(normalizeText('single room bhara bachelor rent 6000 attached bath'), c), post, c, new Date());
    expect(noArea.matched).toBe(true);
  });
});
