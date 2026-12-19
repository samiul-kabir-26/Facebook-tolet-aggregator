import {
  CheckpointError,
  ensureLoggedIn,
  NotLoggedInError,
  preflightCronSession,
  warnIfNotEnglish,
} from './browser/auth.js';
import { getPage, launchContext } from './browser/context.js';
import { randInt, sleep } from './browser/human.js';
import { ConfigError, loadConfig, loadCredentials, normalizeGroupUrl, type GroupConfig } from './config.js';
import { openDb } from './db/client.js';
import { Repository, type GroupRunInfo, type RunStatus } from './db/repository.js';
import { logger } from './logger.js';
import { buildReport, processPost } from './pipeline.js';
import { scrapeGroup } from './scraper/groupScraper.js';
import { acquireRunLock } from './runLock.js';

const MIN_RUN_GAP_MS = 30 * 60_000;
const DAY = 86_400_000;

export class RunTooSoonError extends ConfigError {
  constructor(public readonly minutesLeft: number) {
    super(`Last run finished less than 30 minutes ago. Wait ~${minutesLeft} min, or force the run.`);
  }
}

export type ProgressEvent =
  | { type: 'start'; groups: string[] }
  | { type: 'group-start'; index: number; total: number; name: string }
  | { type: 'group-done'; index: number; total: number; name: string; collected: number; matched: number; error: string | null }
  | { type: 'pause'; seconds: number };

export interface ScrapeRequest {
  days?: number;
  group?: string;
  maxPosts?: number;
  force?: boolean;
  /** 'cron' = unattended nightly run: never auto-login, fail fast, tighter caps. */
  mode?: 'attended' | 'cron';
  shouldStop?: () => boolean;
  onProgress?: (e: ProgressEvent) => void;
}

/**
 * Start of the scrape window. Explicit `days` wins. Otherwise the window is
 * the lookback period, extended back to the last completed run (minus
 * overlap) so a missed/failed night does not permanently lose posts;
 * dedupe + notified state absorb the overlap. Extension capped at 7 days.
 */
export function computeCutoff(opts: {
  now: Date;
  lookbackDays: number;
  explicitDays?: number;
  lastCompletedFinishedAt?: number | null;
  overlapHours?: number;
}): Date {
  const nowMs = opts.now.getTime();
  if (opts.explicitDays !== undefined) return new Date(nowMs - opts.explicitDays * DAY);
  let start = nowMs - opts.lookbackDays * DAY;
  if (opts.lastCompletedFinishedAt) {
    const fromLast = opts.lastCompletedFinishedAt - (opts.overlapHours ?? 2) * 3600_000;
    start = Math.min(start, fromLast);
  }
  return new Date(Math.max(start, nowMs - 7 * DAY));
}

export interface ScrapeSummary {
  groups: GroupRunInfo[];
  postsNew: number;
  postsMatched: number;
  errors: string[];
  lookbackDays: number;
  stopped: boolean;
  status: RunStatus;
  /** Matched posts waiting in the notification outbox after this run. */
  pendingNotifications: number;
  report: { htmlPath: string; csvPath: string; txtPath: string; latestPath: string; matched: number; total: number };
}

/** Waits `ms`, returning early if `shouldStop` turns true. */
async function interruptibleDelay(ms: number, shouldStop?: () => boolean): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (shouldStop?.()) return;
    await sleep(Math.min(1000, end - Date.now()));
  }
}

/** Full pipeline: scrape → store → filter → report. Throws NotLoggedInError / CheckpointError / ConfigError. */
export async function runScrape(req: ScrapeRequest = {}): Promise<ScrapeSummary> {
  const release = acquireRunLock();
  try {
    return await runScrapeLocked(req);
  } finally {
    release();
  }
}

async function runScrapeLocked(req: ScrapeRequest): Promise<ScrapeSummary> {
  const cron = req.mode === 'cron';
  const cfg = loadConfig();
  const emit = (e: ProgressEvent) => req.onProgress?.(e);
  let groups: GroupConfig[] = cfg.groups;
  if (req.group) {
    const url = normalizeGroupUrl(req.group);
    if (!url) throw new ConfigError(`Not a Facebook group URL: ${req.group}`);
    groups = [cfg.groups.find((g) => g.url === url) ?? { name: url.split('/groups/')[1] ?? url, url }];
  }
  if (!groups.length) throw new ConfigError('No groups configured. Add at least one Facebook group first.');

  const repo = new Repository(openDb());
  const last = repo.lastCompletedRun();
  if (!req.force && last?.finished_at && Date.now() - last.finished_at < MIN_RUN_GAP_MS) {
    throw new RunTooSoonError(Math.ceil((MIN_RUN_GAP_MS - (Date.now() - last.finished_at)) / 60_000));
  }

  const lookbackDays = req.days ?? cfg.lookbackDays;
  const maxPosts = req.maxPosts ?? (cron ? Math.min(cfg.scrape.maxPostsPerGroup, cfg.nightly.maxPostsPerGroup) : cfg.scrape.maxPostsPerGroup);
  const maxScrolls = cron ? Math.min(cfg.scrape.maxScrollsPerGroup, cfg.nightly.maxScrollsPerGroup) : cfg.scrape.maxScrollsPerGroup;
  const groupInfos: GroupRunInfo[] = [];
  const errors: string[] = [];
  let runId: number | null = null;
  let postsSeen = 0;
  let postsNew = 0;
  let postsMatched = 0;
  let stopped = false;

  if (cron && cfg.nightly.jitterMinutes > 0 && !process.env.TOLET_NO_JITTER) {
    const jitterMs = randInt(0, cfg.nightly.jitterMinutes * 60_000);
    logger.info({ jitterSeconds: Math.round(jitterMs / 1000) }, 'Cron jitter before nightly run');
    await interruptibleDelay(jitterMs, req.shouldStop);
  }

  let status: RunStatus = 'success';
  // Record the run before touching the browser, so a failed preflight /
  // checkpoint still leaves a 'failed' run instead of vanishing.
  const startedAt = new Date();
  runId = repo.createRun(startedAt, lookbackDays);
  const ctx = await launchContext();
  try {
    const page = await getPage(ctx);
    if (cron) {
      await preflightCronSession(page, logger);
    } else {
      await ensureLoggedIn(page, loadCredentials(), logger);
      await warnIfNotEnglish(page, logger);
    }

    const cutoff = computeCutoff({
      now: startedAt,
      lookbackDays,
      explicitDays: req.days,
      lastCompletedFinishedAt: last?.finished_at ?? null,
      overlapHours: cfg.nightly.overlapHours,
    });
    logger.info({ cutoff: cutoff.toISOString(), cron }, 'Scrape window');
    const budget = { remaining: groups.length * maxScrolls };
    emit({ type: 'start', groups: groups.map((g) => g.name) });

    for (const [i, g] of groups.entries()) {
      if (req.shouldStop?.()) {
        stopped = true;
        break;
      }
      emit({ type: 'group-start', index: i, total: groups.length, name: g.name });
      logger.info({ group: g.name }, `Scraping group ${i + 1}/${groups.length}`);
      let collected = 0;
      let created = 0;
      let matched = 0;
      try {
        const res = await scrapeGroup(page, g, {
          cutoff,
          now: new Date(),
          maxPosts,
          maxScrolls,
          scrollDelayMs: cfg.scrape.scrollDelayMs,
          staleStopThreshold: cfg.scrape.staleStopThreshold,
          budget,
          log: logger,
          shouldStop: req.shouldStop,
          // Persist each feed batch immediately: a checkpoint/crash later in
          // the group no longer discards everything collected so far.
          onBatch: (batch) => {
            const items = batch.map((p) => processPost(p, cfg.criteria, new Date()));
            created += repo.upsertPosts(items, runId!);
            matched += items.filter((it) => it.evaluation.matched).length;
            collected += items.length;
          },
        });
        postsSeen += collected;
        postsNew += created;
        postsMatched += matched;
        groupInfos.push({ name: g.name, url: g.url, collected, error: null });
        logger.info(
          { group: g.name, collected, new: created, matched, scrolls: res.scrolls, stop: res.stopReason, sortVerified: res.sortVerified, undated: res.undated },
          'Group done',
        );
        emit({ type: 'group-done', index: i, total: groups.length, name: g.name, collected, matched, error: null });
      } catch (e) {
        if (e instanceof CheckpointError || e instanceof NotLoggedInError) throw e;
        const msg = (e as Error).message.split('\n')[0] ?? String(e);
        logger.error({ group: g.name, err: msg }, 'Group failed; continuing');
        // Batches persisted before the failure still count.
        postsSeen += collected;
        postsNew += created;
        postsMatched += matched;
        groupInfos.push({ name: g.name, url: g.url, collected, error: msg });
        errors.push(`${g.name}: ${msg}`);
        emit({ type: 'group-done', index: i, total: groups.length, name: g.name, collected, matched, error: msg });
      }
      if (i < groups.length - 1 && !req.shouldStop?.()) {
        const ms = randInt(cfg.scrape.groupDelayMs[0], cfg.scrape.groupDelayMs[1]);
        logger.info(`Pausing ${Math.round(ms / 1000)}s before the next group…`);
        emit({ type: 'pause', seconds: Math.round(ms / 1000) });
        await interruptibleDelay(ms, req.shouldStop);
      }
    }
    if (req.shouldStop?.()) stopped = true;
    status = stopped || errors.length ? 'partial' : 'success';
  } catch (e) {
    status = 'failed';
    if (e instanceof CheckpointError || e instanceof NotLoggedInError) errors.push(e.message);
    throw e;
  } finally {
    if (runId !== null) {
      repo.finishRun(runId, { postsSeen, postsNew, postsMatched, groups: groupInfos, errors, status });
    }
    await ctx.close().catch(() => undefined);
  }

  const report = buildReport(repo, cfg, { days: lookbackDays }, new Date());
  const pendingNotifications = repo.pendingNotifications(cfg.criteria.notifyMinScore, 500).length;
  return { groups: groupInfos, postsNew, postsMatched, errors, lookbackDays, stopped, status, pendingNotifications, report };
}
