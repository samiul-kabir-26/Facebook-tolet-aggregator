import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Config, Criteria } from './config.js';
import type { GroupRunInfo, Repository, StoredPostInput } from './db/repository.js';
import { extract } from './filter/extract.js';
import { evaluate } from './filter/match.js';
import { normalizeText } from './filter/normalize.js';
import { contentHash } from './scraper/postId.js';
import type { RawPost } from './types.js';
import { renderCsv } from './report/csv.js';
import { renderHtml, type ReportItem } from './report/html.js';
import { renderText } from './report/text.js';

const DAY = 86_400_000;

export function processPost(post: RawPost, criteria: Criteria, now: Date): StoredPostInput {
  const textNorm = normalizeText(post.text);
  const extracted = extract(textNorm, criteria);
  const evaluation = evaluate(extracted, post, criteria, now);
  return { post, textNorm, contentHash: contentHash(post.author, textNorm), extracted, evaluation };
}

/** Re-runs extraction + matching on every stored post with the current criteria. */
export function reevaluateAll(repo: Repository, criteria: Criteria, now: Date): void {
  const updates = repo.allPosts().map((r) => {
    const textNorm = normalizeText(r.text);
    const extracted = extract(textNorm, criteria);
    const postedAt = r.posted_at ? new Date(r.posted_at) : null;
    const evaluation = evaluate(extracted, { imageCount: r.image_count, postedAt }, criteria, now);
    return { id: r.id, textNorm, extracted, evaluation };
  });
  repo.updateEvaluations(updates);
}

function dhakaStamp(d: Date): string {
  const t = new Date(d.getTime() + 6 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}-${p(t.getUTCHours())}${p(t.getUTCMinutes())}`;
}

export interface ReportOptions {
  days?: number;
  all?: boolean;
}

export function buildReport(repo: Repository, cfg: Config, opts: ReportOptions, now: Date) {
  reevaluateAll(repo, cfg.criteria, now);
  const run = repo.lastFinishedRun();
  const days = opts.days ?? cfg.lookbackDays;
  const since = opts.all ? 0 : now.getTime() - days * DAY;
  const rows = repo.postsSince(since);

  // Cross-group dedupe: keep the earliest-posted copy, list the other groups as "also posted in".
  const byHash = new Map<string, typeof rows>();
  for (const r of rows) {
    const list = byHash.get(r.content_hash) ?? [];
    list.push(r);
    byHash.set(r.content_hash, list);
  }
  const items: ReportItem[] = [];
  for (const group of byHash.values()) {
    const matched = group.filter((r) => r.matched);
    const pool = matched.length ? matched : group;
    pool.sort((a, b) => (a.posted_at ?? Infinity) - (b.posted_at ?? Infinity));
    const keep = pool[0]!;
    const alsoIn = [...new Set(group.map((r) => r.group_name))].filter((g) => g !== keep.group_name);
    const firstSeen = Math.min(...group.map((r) => r.first_seen_run));
    items.push({ row: keep, alsoIn, isNew: run !== undefined && firstSeen === run.id, matched: matched.length > 0 });
  }
  // Matches first (best score, then newest); filtered-out posts after, newest first.
  items.sort(
    (a, b) =>
      Number(b.matched) - Number(a.matched) ||
      (a.matched ? b.row.score - a.row.score : 0) ||
      (b.row.posted_at ?? b.row.first_seen_at) - (a.row.posted_at ?? a.row.first_seen_at),
  );

  const groups: GroupRunInfo[] = run?.groups_json ? (JSON.parse(run.groups_json) as GroupRunInfo[]) : [];
  const errors: string[] = run?.errors ? (JSON.parse(run.errors) as string[]) : [];
  const meta = {
    generatedAt: now,
    run,
    windowLabel: opts.all ? 'all time' : `last ${days} day(s)`,
    groups,
    errors,
  };

  const outDir = path.resolve('output');
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = dhakaStamp(now);
  const htmlPath = path.join(outDir, `report-${stamp}.html`);
  const csvPath = path.join(outDir, `report-${stamp}.csv`);
  const txtPath = path.join(outDir, `report-${stamp}.txt`);
  fs.writeFileSync(htmlPath, renderHtml(items, meta));
  fs.copyFileSync(htmlPath, path.join(outDir, 'latest.html'));
  fs.writeFileSync(csvPath, renderCsv(items));
  fs.copyFileSync(csvPath, path.join(outDir, 'latest.csv'));
  fs.writeFileSync(txtPath, renderText(items, meta));
  fs.copyFileSync(txtPath, path.join(outDir, 'latest.txt'));
  const matchedCount = items.filter((i) => i.matched).length;
  return {
    htmlPath,
    csvPath,
    txtPath,
    latestPath: path.join(outDir, 'latest.html'),
    matched: matchedCount,
    total: items.length,
  };
}

export function openFile(file: string): void {
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [file]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '""', file]]
        : ['xdg-open', [file]];
  const child = spawn(cmd, args as string[], { detached: true, stdio: 'ignore' });
  child.on('error', () => undefined);
  child.unref();
}
