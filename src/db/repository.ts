import type { DB } from './client.js';
import type { Evaluation, Extracted, RawPost } from '../types.js';

export type RunStatus = 'running' | 'success' | 'partial' | 'failed';
export type UserState = 'checked' | 'contacted' | 'dismissed' | 'watchlist';
export const USER_STATES: readonly UserState[] = ['checked', 'contacted', 'dismissed', 'watchlist'];

export interface RunRow {
  id: number;
  started_at: number;
  finished_at: number | null;
  posts_seen: number;
  posts_new: number;
  posts_matched: number;
  lookback_days: number | null;
  groups_json: string | null;
  errors: string | null;
  status: RunStatus | null;
}

export interface PostRow {
  id: string;
  group_url: string;
  group_name: string;
  author: string | null;
  permalink: string | null;
  text: string;
  text_norm: string;
  content_hash: string;
  posted_at: number | null;
  raw_timestamp: string | null;
  date_unknown: number;
  image_count: number;
  price: number | null;
  bedrooms: number | null;
  areas: string | null;
  tenant_type: string | null;
  genders: string | null;
  listing_types: string | null;
  attached_bath: number | null;
  balcony: number | null;
  is_seeker: number;
  matched: number;
  score: number;
  drop_reason: string | null;
  first_seen_run: number;
  last_seen_run: number;
  user_state: UserState | null;
  state_at: number | null;
  notified_at: number | null;
  discord_message_id: string | null;
  id_source: string | null;
}

export interface GroupRunInfo {
  name: string;
  url: string;
  collected: number;
  error: string | null;
}

export interface StoredPostInput {
  post: RawPost;
  textNorm: string;
  contentHash: string;
  extracted: Extracted;
  evaluation: Evaluation;
}

const boolToInt = (b: boolean | null) => (b === null ? null : b ? 1 : 0);
const listOrNull = (a: string[]) => (a.length ? a.join(',') : null);

function evalParams(ex: Extracted, ev: Evaluation) {
  return {
    price: ex.price,
    bedrooms: ex.bedrooms,
    areas: listOrNull(ex.areas),
    tenant_type: listOrNull(ex.tenantTypes),
    genders: listOrNull(ex.genders),
    listing_types: listOrNull(ex.listingTypes),
    attached_bath: boolToInt(ex.features.attachedBath),
    balcony: boolToInt(ex.features.balcony),
    is_seeker: ex.isSeeker ? 1 : 0,
    matched: ev.matched ? 1 : 0,
    score: ev.score,
    drop_reason: ev.dropReason,
  };
}

export class Repository {
  private stmts;

  constructor(private db: DB) {
    this.stmts = {
      createRun: db.prepare("INSERT INTO runs (started_at, lookback_days, status) VALUES (?, ?, 'running')"),
      finishRun: db.prepare(
        `UPDATE runs SET finished_at=@finished_at, posts_seen=@posts_seen, posts_new=@posts_new,
         posts_matched=@posts_matched, groups_json=@groups_json, errors=@errors, status=@status WHERE id=@id`,
      ),
      lastFinishedRun: db.prepare('SELECT * FROM runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1'),
      lastCompletedRun: db.prepare(
        "SELECT * FROM runs WHERE finished_at IS NOT NULL AND status IN ('success','partial') ORDER BY id DESC LIMIT 1",
      ),
      getPost: db.prepare('SELECT * FROM posts WHERE id = ?'),
      pendingNotifications: db.prepare(
        `SELECT * FROM posts
         WHERE matched = 1 AND notified_at IS NULL AND user_state IS NULL AND score >= ?
         ORDER BY score DESC, COALESCE(posted_at, 0) DESC LIMIT ?`,
      ),
      markNotified: db.prepare(
        'UPDATE posts SET notified_at = ?, discord_message_id = COALESCE(?, discord_message_id) WHERE id = ? AND notified_at IS NULL',
      ),
      markNotifiedByHash: db.prepare(
        'UPDATE posts SET notified_at = ?, discord_message_id = COALESCE(?, discord_message_id) WHERE content_hash = ? AND notified_at IS NULL',
      ),
      setUserState: db.prepare('UPDATE posts SET user_state = ?, state_at = ? WHERE id = ?'),
      setUserStateByHash: db.prepare('UPDATE posts SET user_state = ?, state_at = ? WHERE content_hash = ?'),
      exists: db.prepare('SELECT 1 FROM posts WHERE id = ?'),
      upsert: db.prepare(
        `INSERT INTO posts (id, group_url, group_name, author, permalink, text, text_norm, content_hash,
           posted_at, raw_timestamp, date_unknown, image_count, price, bedrooms, areas, tenant_type, genders,
           listing_types, attached_bath, balcony, is_seeker, matched, score, drop_reason, first_seen_run, last_seen_run, id_source)
         VALUES (@id, @group_url, @group_name, @author, @permalink, @text, @text_norm, @content_hash,
           @posted_at, @raw_timestamp, @date_unknown, @image_count, @price, @bedrooms, @areas, @tenant_type, @genders,
           @listing_types, @attached_bath, @balcony, @is_seeker, @matched, @score, @drop_reason, @run, @run, @id_source)
         ON CONFLICT(id) DO UPDATE SET
           last_seen_run=excluded.last_seen_run, text=excluded.text, text_norm=excluded.text_norm,
           content_hash=excluded.content_hash,
           permalink=COALESCE(excluded.permalink, posts.permalink),
           posted_at=COALESCE(posts.posted_at, excluded.posted_at),
           date_unknown=CASE WHEN COALESCE(posts.posted_at, excluded.posted_at) IS NULL THEN 1 ELSE 0 END,
           image_count=MAX(posts.image_count, excluded.image_count),
           price=excluded.price, bedrooms=excluded.bedrooms, areas=excluded.areas,
           tenant_type=excluded.tenant_type, genders=excluded.genders, listing_types=excluded.listing_types,
           attached_bath=excluded.attached_bath, balcony=excluded.balcony, is_seeker=excluded.is_seeker,
           matched=excluded.matched, score=excluded.score, drop_reason=excluded.drop_reason,
           id_source=COALESCE(excluded.id_source, posts.id_source)`,
      ),
      allPosts: db.prepare('SELECT * FROM posts'),
      updateEval: db.prepare(
        `UPDATE posts SET price=@price, bedrooms=@bedrooms, areas=@areas, tenant_type=@tenant_type,
           genders=@genders, listing_types=@listing_types, attached_bath=@attached_bath, balcony=@balcony,
           is_seeker=@is_seeker, matched=@matched, score=@score, drop_reason=@drop_reason, text_norm=@text_norm
         WHERE id=@id`,
      ),
      reportPosts: db.prepare(
        `SELECT p.*, r.started_at AS first_seen_at FROM posts p JOIN runs r ON r.id = p.first_seen_run
         WHERE COALESCE(p.posted_at, r.started_at) >= ?`,
      ),
    };
  }

  createRun(startedAt: Date, lookbackDays: number): number {
    return Number(this.stmts.createRun.run(startedAt.getTime(), lookbackDays).lastInsertRowid);
  }

  finishRun(
    id: number,
    s: {
      postsSeen: number;
      postsNew: number;
      postsMatched: number;
      groups: GroupRunInfo[];
      errors: string[];
      status?: RunStatus;
    },
  ): void {
    this.stmts.finishRun.run({
      id,
      status: s.status ?? (s.errors.length ? 'partial' : 'success'),
      finished_at: Date.now(),
      posts_seen: s.postsSeen,
      posts_new: s.postsNew,
      posts_matched: s.postsMatched,
      groups_json: JSON.stringify(s.groups),
      errors: s.errors.length ? JSON.stringify(s.errors) : null,
    });
  }

  lastFinishedRun(): RunRow | undefined {
    return this.stmts.lastFinishedRun.get() as RunRow | undefined;
  }

  /** Last run that actually completed (success or partial). Drives the nightly window. */
  lastCompletedRun(): RunRow | undefined {
    return this.stmts.lastCompletedRun.get() as RunRow | undefined;
  }

  getPost(id: string): PostRow | undefined {
    return this.stmts.getPost.get(id) as PostRow | undefined;
  }

  /**
   * Notification outbox: matched posts never notified and never classified.
   * Cross-group copies (same content_hash) collapse to the best-scoring one;
   * markNotified/markUserState by hash then cover every copy, so a post can
   * never be sent twice.
   */
  pendingNotifications(minScore = 0, limit = 100): PostRow[] {
    const rows = this.stmts.pendingNotifications.all(minScore, limit * 4) as PostRow[];
    const byHash = new Map<string, PostRow>();
    for (const r of rows) if (!byHash.has(r.content_hash)) byHash.set(r.content_hash, r);
    return [...byHash.values()].slice(0, limit);
  }

  /** Marks a post (and every cross-group copy) notified. Returns rows changed. */
  markNotified(post: PostRow, discordMessageId: string | null, at = Date.now()): number {
    const tx = this.db.transaction(() => {
      const a = this.stmts.markNotified.run(at, discordMessageId, post.id).changes;
      const b = this.stmts.markNotifiedByHash.run(at, discordMessageId, post.content_hash).changes;
      return a + b;
    });
    return tx();
  }

  /** Saves Samiul's classification for a post and every cross-group copy. Returns rows changed. */
  setUserState(post: PostRow, state: UserState | null, at = Date.now()): number {
    const tx = this.db.transaction(() => {
      const a = this.stmts.setUserState.run(state, state ? at : null, post.id).changes;
      const b = this.stmts.setUserStateByHash.run(state, state ? at : null, post.content_hash).changes;
      return a + b;
    });
    return tx();
  }

  /** Upserts a batch in one transaction; returns how many ids were new. */
  upsertPosts(items: StoredPostInput[], runId: number): number {
    const tx = this.db.transaction((rows: StoredPostInput[]) => {
      let created = 0;
      for (const { post, textNorm, contentHash, extracted, evaluation } of rows) {
        if (!this.stmts.exists.get(post.id)) created++;
        this.stmts.upsert.run({
          id: post.id,
          group_url: post.groupUrl,
          group_name: post.groupName,
          author: post.author,
          permalink: post.permalink,
          text: post.text,
          text_norm: textNorm,
          content_hash: contentHash,
          posted_at: post.postedAt?.getTime() ?? null,
          raw_timestamp: post.rawTimestamp,
          date_unknown: post.dateUnknown ? 1 : 0,
          image_count: post.imageCount,
          run: runId,
          id_source: post.permalink ? 'permalink' : 'fallback',
          ...evalParams(extracted, evaluation),
        });
      }
      return created;
    });
    return tx(items);
  }

  allPosts(): PostRow[] {
    return this.stmts.allPosts.all() as PostRow[];
  }

  updateEvaluations(items: { id: string; textNorm: string; extracted: Extracted; evaluation: Evaluation }[]): void {
    const tx = this.db.transaction((rows: typeof items) => {
      for (const r of rows) {
        this.stmts.updateEval.run({ id: r.id, text_norm: r.textNorm, ...evalParams(r.extracted, r.evaluation) });
      }
    });
    tx(items);
  }

  /** Posts (matched or not) posted — or first seen, when the date is unknown — at/after `since`. */
  postsSince(since: number): (PostRow & { first_seen_at: number })[] {
    return this.stmts.reportPosts.all(since) as (PostRow & { first_seen_at: number })[];
  }
}
