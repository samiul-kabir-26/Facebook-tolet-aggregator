import readline from 'node:readline';
import { Command, InvalidArgumentError } from 'commander';
import {
  CheckpointError,
  ensureLoggedIn,
  FB_HOME,
  hasLoginForm,
  hasSessionCookie,
  importCookies,
  isLoggedIn,
  NotLoggedInError,
  submitCredentials,
  warnIfNotEnglish,
} from './browser/auth.js';
import { getPage, launchContext } from './browser/context.js';
import { randomDelay } from './browser/human.js';
import {
  ConfigError,
  loadConfig,
  loadCredentials,
  normalizeGroupUrl,
  readRawConfig,
  writeRawConfig,
  type GroupConfig,
} from './config.js';
import { openDb } from './db/client.js';
import { Repository, type GroupRunInfo } from './db/repository.js';
import { logger } from './logger.js';
import { buildReport, openFile, processPost } from './pipeline.js';
import { scrapeGroup } from './scraper/groupScraper.js';

const MIN_RUN_GAP_MS = 30 * 60_000;
const DAY = 86_400_000;

function positiveInt(v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new InvalidArgumentError('must be a positive integer');
  return n;
}

// ---------------------------------------------------------------------------
// login / import-cookies
// ---------------------------------------------------------------------------

async function loginCmd(): Promise<void> {
  const ctx = await launchContext();
  let open = true;
  const page = await getPage(ctx);
  const closed = new Promise<void>((res) => {
    ctx.on('close', () => {
      open = false;
      res();
    });
    page.on('close', () => res());
  });
  await page.goto(FB_HOME, { waitUntil: 'domcontentloaded' });

  const creds = loadCredentials();
  if (creds && (await hasLoginForm(page))) {
    console.log('Typing the email/password from .env into the login form…');
    await submitCredentials(page, creds);
  }
  console.log(
    '\nLog in to Facebook in the opened browser window (complete 2FA / approvals if asked).\n' +
      'When you can see your News Feed, press Enter here (or just close the browser).\n',
  );

  const rl = readline.createInterface({ input: process.stdin });
  const enter = new Promise<void>((res) => rl.once('line', () => res()));
  await Promise.race([closed, enter]);
  rl.close();

  if (open) {
    const ok = await hasSessionCookie(ctx);
    await ctx.close();
    if (!ok) throw new NotLoggedInError('No Facebook session found. Run "npm run login" again and finish logging in.');
    console.log('Logged in. Session saved in ./profile — "npm run scrape" will reuse it.');
  } else {
    console.log('Browser closed. Session (if you logged in) is saved in ./profile.');
  }
}

async function importCookiesCmd(file: string): Promise<void> {
  const ctx = await launchContext();
  try {
    const n = await importCookies(ctx, file);
    const page = await getPage(ctx);
    if (!(await isLoggedIn(page))) {
      throw new NotLoggedInError('Cookies imported, but Facebook does not accept them (expired?). Use "npm run login".');
    }
    console.log(`Imported ${n} Facebook cookies. Session saved in ./profile. You can delete ${file} now.`);
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// groups
// ---------------------------------------------------------------------------

function rawGroups(raw: Record<string, unknown>): { name: string; url: string }[] {
  return Array.isArray(raw.groups) ? (raw.groups as { name: string; url: string }[]) : [];
}

function groupsList(): void {
  const groups = rawGroups(readRawConfig());
  if (!groups.length) return console.log('No groups configured. Add one with: npm run groups -- add <url>');
  groups.forEach((g, i) => console.log(`${i + 1}. ${g.name}\n   ${g.url}`));
}

function groupsAdd(urls: string[], opts: { name?: string }): void {
  const raw = readRawConfig();
  const groups = rawGroups(raw).filter((g) => !/\/groups\/1234567890$/.test(g.url)); // drop the example placeholder
  for (const input of urls) {
    const url = normalizeGroupUrl(input);
    if (!url) {
      console.error(`Skipping "${input}": not a Facebook group URL (expected https://www.facebook.com/groups/...)`);
      continue;
    }
    if (groups.some((g) => normalizeGroupUrl(g.url) === url)) {
      console.log(`Already configured: ${url}`);
      continue;
    }
    const name = (urls.length === 1 && opts.name) || `Group ${url.split('/groups/')[1]}`;
    groups.push({ name, url });
    console.log(`Added: ${name} → ${url}`);
  }
  raw.groups = groups;
  writeRawConfig(raw);
}

function groupsRemove(target: string): void {
  const raw = readRawConfig();
  const groups = rawGroups(raw);
  const url = normalizeGroupUrl(target);
  const keep = groups.filter((g) => g.name !== target && (url === null || normalizeGroupUrl(g.url) !== url));
  if (keep.length === groups.length) throw new ConfigError(`No group matches "${target}".`);
  raw.groups = keep;
  writeRawConfig(raw);
  console.log(`Removed ${groups.length - keep.length} group(s).`);
}

// ---------------------------------------------------------------------------
// scrape / report
// ---------------------------------------------------------------------------

interface ScrapeOpts {
  days?: number;
  group?: string;
  open: boolean;
  maxPosts?: number;
  force?: boolean;
}

async function scrapeCmd(opts: ScrapeOpts): Promise<void> {
  const cfg = loadConfig();
  let groups: GroupConfig[] = cfg.groups;
  if (opts.group) {
    const url = normalizeGroupUrl(opts.group);
    if (!url) throw new ConfigError(`--group: not a Facebook group URL: ${opts.group}`);
    groups = [cfg.groups.find((g) => g.url === url) ?? { name: url.split('/groups/')[1] ?? url, url }];
  }
  if (!groups.length) throw new ConfigError('No groups configured. Add one with: npm run groups -- add <group url>');

  const repo = new Repository(openDb());
  const last = repo.lastFinishedRun();
  if (!opts.force && last?.finished_at && Date.now() - last.finished_at < MIN_RUN_GAP_MS) {
    const mins = Math.ceil((MIN_RUN_GAP_MS - (Date.now() - last.finished_at)) / 60_000);
    throw new ConfigError(`Last run finished less than 30 minutes ago. Wait ~${mins} min, or pass --force.`);
  }

  const lookbackDays = opts.days ?? cfg.lookbackDays;
  const maxPosts = opts.maxPosts ?? cfg.scrape.maxPostsPerGroup;
  const ctx = await launchContext();
  const groupInfos: GroupRunInfo[] = [];
  const errors: string[] = [];
  let runId: number | null = null;
  let postsSeen = 0;
  let postsNew = 0;
  let postsMatched = 0;

  try {
    const page = await getPage(ctx);
    await ensureLoggedIn(page, loadCredentials(), logger);
    await warnIfNotEnglish(page, logger);

    const startedAt = new Date();
    runId = repo.createRun(startedAt, lookbackDays);
    const cutoff = new Date(startedAt.getTime() - lookbackDays * DAY);
    const budget = { remaining: groups.length * cfg.scrape.maxScrollsPerGroup };

    for (const [i, g] of groups.entries()) {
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
      } catch (e) {
        if (e instanceof CheckpointError || e instanceof NotLoggedInError) throw e;
        const msg = (e as Error).message.split('\n')[0] ?? String(e);
        logger.error({ group: g.name, err: msg }, 'Group failed; continuing');
        groupInfos.push({ name: g.name, url: g.url, collected: 0, error: msg });
        errors.push(`${g.name}: ${msg}`);
      }
      if (i < groups.length - 1) {
        logger.info('Pausing before the next group…');
        await randomDelay(cfg.scrape.groupDelayMs);
      }
    }
  } catch (e) {
    if (e instanceof CheckpointError || e instanceof NotLoggedInError) errors.push(e.message);
    throw e;
  } finally {
    if (runId !== null) repo.finishRun(runId, { postsSeen, postsNew, postsMatched, groups: groupInfos, errors });
    await ctx.close().catch(() => undefined);
  }

  const report = buildReport(repo, cfg, { days: lookbackDays }, new Date());
  console.log('\n──────── Run summary ────────');
  for (const g of groupInfos) console.log(`  ${g.name}: ${g.error ? `FAILED (${g.error})` : `${g.collected} posts`}`);
  console.log(`  New posts:      ${postsNew}`);
  console.log(`  Matched (run):  ${postsMatched}`);
  console.log(`  In report:      ${report.matched} listings (last ${lookbackDays} days)`);
  if (errors.length) console.log(`  Errors:         ${errors.length}`);
  console.log(`  Report: ${report.htmlPath}\n  CSV:    ${report.csvPath}\n`);
  if (opts.open) openFile(report.latestPath);
}

function reportCmd(opts: { days?: number; all?: boolean; open: boolean }): void {
  const cfg = loadConfig();
  const repo = new Repository(openDb());
  const report = buildReport(repo, cfg, opts, new Date());
  console.log(`${report.matched} matching listings.\nReport: ${report.htmlPath}\nCSV:    ${report.csvPath}`);
  if (opts.open) openFile(report.latestPath);
}

// ---------------------------------------------------------------------------

function action<A extends unknown[]>(fn: (...args: A) => unknown) {
  return async (...args: A) => {
    try {
      await fn(...args);
      process.exit(0);
    } catch (e) {
      if (e instanceof NotLoggedInError) {
        logger.error(e.message);
        process.exit(2);
      }
      if (e instanceof CheckpointError) {
        logger.error(e.message);
        process.exit(3);
      }
      if (e instanceof ConfigError) {
        console.error(e.message);
        process.exit(1);
      }
      logger.error({ err: e }, 'Unexpected error');
      process.exit(1);
    }
  };
}

const program = new Command().name('tolet').description('Facebook group to-let aggregator (read-only)');

program
  .command('login')
  .description('Open a browser to log in to Facebook; the session is saved in ./profile')
  .action(action(loginCmd));

program
  .command('import-cookies <file>')
  .description('Import a Facebook cookie export (JSON array from Cookie-Editor etc.) instead of logging in')
  .action(action(importCookiesCmd));

const groupsCmd = program.command('groups').description('Manage the Facebook groups to scrape');
groupsCmd.command('list').description('List configured groups').action(action(groupsList));
groupsCmd
  .command('add <urls...>')
  .description('Add one or more group URLs')
  .option('-n, --name <name>', 'display name (when adding a single group)')
  .action(action(groupsAdd));
groupsCmd.command('remove <urlOrName>').description('Remove a group').action(action(groupsRemove));

program
  .command('scrape')
  .description('Scrape groups → store → filter → report')
  .option('--days <n>', 'lookback window in days', positiveInt)
  .option('--group <url>', 'scrape only this group')
  .option('--max-posts <n>', 'per-group post cap', positiveInt)
  .option('--no-open', 'do not open the report when done')
  .option('--force', 'ignore the 30-minute gap between runs')
  .action(action(scrapeCmd));

program
  .command('report')
  .description('Re-evaluate stored posts with the current criteria and regenerate the report')
  .option('--days <n>', 'window in days', positiveInt)
  .option('--all', 'include all stored posts')
  .option('--no-open', 'do not open the report')
  .action(action(reportCmd));

await program.parseAsync();
