import { CheckpointError, ensureLoggedIn, NotLoggedInError, warnIfNotEnglish } from './browser/auth.js';
import { getPage, launchContext } from './browser/context.js';
import { randInt, sleep } from './browser/human.js';
import { ConfigError, loadConfig, loadCredentials, normalizeGroupUrl, type GroupConfig } from './config.js';
import { openDb } from './db/client.js';
import { Repository, type GroupRunInfo } from './db/repository.js';
import { logger } from './logger.js';
import { buildReport, processPost } from './pipeline.js';
import { scrapeGroup } from './scraper/groupScraper.js';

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
  shouldStop?: () => boolean;
  onProgress?: (e: ProgressEvent) => void;
}

export interface ScrapeSummary {
  groups: GroupRunInfo[];
  postsNew: number;
  postsMatched: number;
  errors: string[];
  lookbackDays: number;
  stopped: boolean;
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
  const last = repo.lastFinishedRun();
  if (!req.force && last?.finished_at && Date.now() - last.finished_at < MIN_RUN_GAP_MS) {
    throw new RunTooSoonError(Math.ceil((MIN_RUN_GAP_MS - (Date.now() - last.finished_at)) / 60_000));
  }

  const lookbackDays = req.days ?? cfg.lookbackDays;
  const maxPosts = req.maxPosts ?? cfg.scrape.maxPostsPerGroup;
  const groupInfos: GroupRunInfo[] = [];
  const errors: string[] = [];
  let runId: number | null = null;
  let postsSeen = 0;
  let postsNew = 0;
  let postsMatched = 0;
  let stopped = false;

  const ctx = await launchContext();
  try {
    const page = await getPage(ctx);
    await ensureLoggedIn(page, loadCredentials(), logger);
    await warnIfNotEnglish(page, logger);

    const startedAt = new Date();
    runId = repo.createRun(startedAt, lookbackDays);
    const cutoff = new Date(startedAt.getTime() - lookbackDays * DAY);
    const budget = { remaining: groups.length * cfg.scrape.maxScrollsPerGroup };
    emit({ type: 'start', groups: groups.map((g) => g.name) });

    for (const [i, g] of groups.entries()) {
      if (req.shouldStop?.()) {
        stopped = true;
        break;
      }
      emit({ type: 'group-start', index: i, total: groups.length, name: g.name });
      logger.info({ group: g.name }, `Scraping group ${i + 1}/${groups.length}`);
      try {
        const res = await scrapeGroup(page, g, {
          cutoff,
          now: new Date(),
          maxPosts,
          maxScrolls: cfg.scrape.maxScrollsPerGroup,
          scrollDelayMs: cfg.scrape.scrollDelayMs,
          staleStopThreshold: cfg.scrape.staleStopThreshold,
          budget,
          log: logger,
          shouldStop: req.shouldStop,
        });
        const now = new Date();
        const items = res.posts.map((p) => processPost(p, cfg.criteria, now));
        const created = repo.upsertPosts(items, runId);
        const matched = items.filter((it) => it.evaluation.matched).length;
        postsSeen += items.length;
        postsNew += created;
        postsMatched += matched;
        groupInfos.push({ name: g.name, url: g.url, collected: items.length, error: null });
        logger.info(
          { group: g.name, collected: items.length, new: created, matched, scrolls: res.scrolls, stop: res.stopReason },
          'Group done',
        );
        emit({ type: 'group-done', index: i, total: groups.length, name: g.name, collected: items.length, matched, error: null });
      } catch (e) {
        if (e instanceof CheckpointError || e instanceof NotLoggedInError) throw e;
        const msg = (e as Error).message.split('\n')[0] ?? String(e);
        logger.error({ group: g.name, err: msg }, 'Group failed; continuing');
        groupInfos.push({ name: g.name, url: g.url, collected: 0, error: msg });
        errors.push(`${g.name}: ${msg}`);
        emit({ type: 'group-done', index: i, total: groups.length, name: g.name, collected: 0, matched: 0, error: msg });
      }
      if (i < groups.length - 1 && !req.shouldStop?.()) {
        const ms = randInt(cfg.scrape.groupDelayMs[0], cfg.scrape.groupDelayMs[1]);
        logger.info(`Pausing ${Math.round(ms / 1000)}s before the next group…`);
        emit({ type: 'pause', seconds: Math.round(ms / 1000) });
        await interruptibleDelay(ms, req.shouldStop);
      }
    }
    if (req.shouldStop?.()) stopped = true;
  } catch (e) {
    if (e instanceof CheckpointError || e instanceof NotLoggedInError) errors.push(e.message);
    throw e;
  } finally {
    if (runId !== null) repo.finishRun(runId, { postsSeen, postsNew, postsMatched, groups: groupInfos, errors });
    await ctx.close().catch(() => undefined);
  }

  const report = buildReport(repo, cfg, { days: lookbackDays }, new Date());
  return { groups: groupInfos, postsNew, postsMatched, errors, lookbackDays, stopped, report };
}
