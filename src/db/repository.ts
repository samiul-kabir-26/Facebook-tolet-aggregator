import type { DB } from './client.js';
import type { Evaluation, Extracted, RawPost } from '../types.js';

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
      createRun: db.prepare('INSERT INTO runs (started_at, lookback_days) VALUES (?, ?)'),
      finishRun: db.prepare(
        `UPDATE runs SET finished_at=@finished_at, posts_seen=@posts_seen, posts_new=@posts_new,
         posts_matched=@posts_matched, groups_json=@groups_json, errors=@errors WHERE id=@id`,
      ),
      lastFinishedRun: db.prepare('SELECT * FROM runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1'),
      exists: db.prepare('SELECT 1 FROM posts WHERE id = ?'),
      upsert: db.prepare(
        `INSERT INTO posts (id, group_url, group_name, author, permalink, text, text_norm, content_hash,
           posted_at, raw_timestamp, date_unknown, image_count, price, bedrooms, areas, tenant_type, genders,
           listing_types, attached_bath, balcony, is_seeker, matched, score, drop_reason, first_seen_run, last_seen_run)
         VALUES (@id, @group_url, @group_name, @author, @permalink, @text, @text_norm, @content_hash,
           @posted_at, @raw_timestamp, @date_unknown, @image_count, @price, @bedrooms, @areas, @tenant_type, @genders,
           @listing_types, @attached_bath, @balcony, @is_seeker, @matched, @score, @drop_reason, @run, @run)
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
           matched=excluded.matched, score=excluded.score, drop_reason=excluded.drop_reason`,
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
    s: { postsSeen: number; postsNew: number; postsMatched: number; groups: GroupRunInfo[]; errors: string[] },
  ): void {
    this.stmts.finishRun.run({
      id,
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
