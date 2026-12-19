import readline from 'node:readline';
import { Command, InvalidArgumentError } from 'commander';
import {
  CheckpointError,
  FB_HOME,
  hasLoginForm,
  hasSessionCookie,
  importCookies,
  isLoggedIn,
  NotLoggedInError,
  submitCredentials,
} from './browser/auth.js';
import { getPage, launchContext } from './browser/context.js';
import { ConfigError, loadConfig, loadCredentials, normalizeGroupUrl, readRawConfig, writeRawConfig } from './config.js';
import { openDb } from './db/client.js';
import { Repository, USER_STATES, type UserState } from './db/repository.js';
import { logger } from './logger.js';
import { buildReport, openFile } from './pipeline.js';
import { runScrape } from './scrape.js';
import { startUi } from './ui/server.js';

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
  cron?: boolean;
}

async function scrapeCmd(opts: ScrapeOpts): Promise<void> {
  const r = await runScrape({ ...opts, mode: opts.cron ? 'cron' : 'attended' });
  console.log('\n──────── Run summary ────────');
  for (const g of r.groups) console.log(`  ${g.name}: ${g.error ? `FAILED (${g.error})` : `${g.collected} posts`}`);
  console.log(`  Status:         ${r.status}`);
  console.log(`  New posts:      ${r.postsNew}`);
  console.log(`  Notify pending: ${r.pendingNotifications}`);
  console.log(`  Matched (run):  ${r.postsMatched}`);
  console.log(`  In report:      ${r.report.matched} matches, ${r.report.total - r.report.matched} filtered out (last ${r.lookbackDays} days)`);
  if (r.errors.length) console.log(`  Errors:         ${r.errors.length}`);
  console.log(`  Report: ${r.report.htmlPath}\n  CSV:    ${r.report.csvPath}\n  Text:   ${r.report.txtPath}\n`);
  if (opts.open) openFile(r.report.latestPath);
}

/** Notification outbox preview — what the Discord bot will send. Read-only. */
function outboxCmd(opts: { json?: boolean }): void {
  const cfg = loadConfig();
  const repo = new Repository(openDb());
  const pending = repo.pendingNotifications(cfg.criteria.notifyMinScore);
  if (opts.json) {
    console.log(JSON.stringify(pending, null, 2));
    return;
  }
  console.log(`${pending.length} post(s) pending notification (score >= ${cfg.criteria.notifyMinScore}):`);
  for (const p of pending) {
    console.log(
      `- [${p.score}] ${p.areas ?? 'area?'} ${p.price ? `৳${p.price}` : ''} ${p.date_unknown ? '(date unknown) ' : ''}${p.permalink ?? p.id}`,
    );
  }
}

function stateCmd(id: string, state: string): void {
  if (state !== 'clear' && !USER_STATES.includes(state as UserState)) {
    throw new ConfigError(`State must be one of: ${USER_STATES.join(', ')}, clear`);
  }
  const repo = new Repository(openDb());
  const post = repo.getPost(id);
  if (!post) throw new ConfigError(`No post with id ${id}`);
  const changed = repo.setUserState(post, state === 'clear' ? null : (state as UserState));
  console.log(`State "${state}" saved for ${changed} row(s) (post + cross-group copies).`);
}

function reportCmd(opts: { days?: number; all?: boolean; open: boolean }): void {
  const cfg = loadConfig();
  const repo = new Repository(openDb());
  const report = buildReport(repo, cfg, opts, new Date());
  console.log(
    `${report.matched} matches, ${report.total - report.matched} filtered out.\nReport: ${report.htmlPath}\nCSV:    ${report.csvPath}\nText:   ${report.txtPath}`,
  );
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
  .option('--cron', 'unattended nightly mode: no auto-login, fail fast, tighter caps, jitter')
  .action(action(scrapeCmd));

program
  .command('outbox')
  .description('List matched posts pending notification (Discord outbox preview)')
  .option('--json', 'print full rows as JSON')
  .action(action(outboxCmd));

program
  .command('state <postId> <state>')
  .description(`Save a classification: ${USER_STATES.join(' | ')} | clear`)
  .action(action(stateCmd));

program
  .command('ui')
  .description('Start the local step-by-step web interface')
  .option('--port <n>', 'port to listen on (127.0.0.1 only)', positiveInt, 4317)
  .option('--no-open', 'do not open the browser automatically')
  .action((opts: { port: number; open: boolean }) => startUi(opts));

program
  .command('report')
  .description('Re-evaluate stored posts with the current criteria and regenerate the report')
  .option('--days <n>', 'window in days', positiveInt)
  .option('--all', 'include all stored posts')
  .option('--no-open', 'do not open the report')
  .action(action(reportCmd));

await program.parseAsync();
