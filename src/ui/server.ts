import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { CheckpointError, interactiveLogin, NotLoggedInError } from '../browser/auth.js';
import { getPage, hasSavedSession, launchContext } from '../browser/context.js';
import {
  ConfigError,
  EXAMPLE_CONFIG_PATH,
  loadConfig,
  loadCredentials,
  parseConfig,
  readRawConfig,
  writeRawConfig,
} from '../config.js';
import { openDb } from '../db/client.js';
import { Repository } from '../db/repository.js';
import { logBus, logger } from '../logger.js';
import { buildReport, openFile } from '../pipeline.js';
import { runScrape, RunTooSoonError, type ScrapeSummary } from '../scrape.js';

type JobKind = 'login' | 'scrape';
interface Job {
  kind: JobKind;
  startedAt: number;
  stopRequested: boolean;
  progress: unknown[];
}

const LOGIN_TIMEOUT_MS = 5 * 60_000;
const MAX_BODY = 1_000_000;
const OUTPUT_DIR = path.resolve('output');
const PAGE_PATH = new URL('./index.html', import.meta.url);

let job: Job | null = null;
let lastOutcome: unknown = null;
const clients = new Set<http.ServerResponse>();

function broadcast(event: string, data: unknown): void {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.write(payload);
}

function jobInfo() {
  return job ? { kind: job.kind, startedAt: job.startedAt, stopRequested: job.stopRequested, progress: job.progress } : null;
}

function setJob(j: Job | null): void {
  job = j;
  broadcast('job', jobInfo());
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function errorKind(e: unknown): { kind: string; message: string; minutesLeft?: number } {
  if (e instanceof NotLoggedInError) return { kind: 'login', message: e.message };
  if (e instanceof CheckpointError) return { kind: 'checkpoint', message: e.message };
  if (e instanceof RunTooSoonError) return { kind: 'tooSoon', message: e.message, minutesLeft: e.minutesLeft };
  if (e instanceof ConfigError) return { kind: 'config', message: e.message };
  return { kind: 'error', message: (e as Error)?.message ?? String(e) };
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new ConfigError('Request too large');
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new ConfigError('Expected a JSON object');
  return parsed as Record<string, unknown>;
}

function summarize(s: ScrapeSummary) {
  return {
    groups: s.groups,
    postsNew: s.postsNew,
    postsMatched: s.postsMatched,
    errors: s.errors,
    lookbackDays: s.lookbackDays,
    stopped: s.stopped,
    reportMatched: s.report.matched,
    reportTotal: s.report.total,
  };
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

function getState() {
  const raw = readRawConfig();
  const example = JSON.parse(fs.readFileSync(EXAMPLE_CONFIG_PATH, 'utf8')) as { criteria: { areas: Record<string, string[]> } };
  const run = new Repository(openDb()).lastFinishedRun();
  return {
    config: raw,
    presetAreas: example.criteria.areas,
    hasEnvCreds: loadCredentials() !== null,
    job: jobInfo(),
    lastOutcome,
    lastRun: run
      ? { finishedAt: run.finished_at, postsSeen: run.posts_seen, postsNew: run.posts_new, postsMatched: run.posts_matched }
      : null,
    reportExists: fs.existsSync(path.join(OUTPUT_DIR, 'latest.html')),
  };
}

/** Merges the posted (partial) config into config.json after full validation. */
function saveConfig(body: Record<string, unknown>) {
  const incoming = (body.config ?? {}) as Record<string, unknown>;
  const raw = readRawConfig();
  const next: Record<string, unknown> = { ...raw, ...incoming };
  for (const key of ['criteria', 'scrape'] as const) {
    if (incoming[key] && typeof incoming[key] === 'object') {
      next[key] = { ...(raw[key] as object), ...(incoming[key] as object) };
    }
  }
  // The UI sends null for "no limit / don't filter": drop those optional keys.
  const criteria = next.criteria as Record<string, unknown> | undefined;
  if (criteria) {
    for (const k of ['budget', 'bedrooms', 'tenantType'] as const) if (criteria[k] === null) delete criteria[k];
  }
  const parsed = parseConfig(next); // throws ConfigError with readable messages
  next.groups = parsed.groups; // store normalized URLs
  writeRawConfig(next);
  return { ok: true, config: next };
}

function startLogin() {
  if (job) return { status: 409, body: { error: `Busy: a ${job.kind} is already running.` } };
  setJob({ kind: 'login', startedAt: Date.now(), stopRequested: false, progress: [] });
  void (async () => {
    let loggedIn = false;
    try {
      const ctx = await launchContext();
      try {
        const page = await getPage(ctx);
        loggedIn = await interactiveLogin(ctx, page, loadCredentials(), LOGIN_TIMEOUT_MS);
      } finally {
        await ctx.close().catch(() => undefined);
      }
      if (!loggedIn) loggedIn = await hasSavedSession().catch(() => false);
    } catch (e) {
      logger.error({ err: (e as Error).message }, 'Login window failed');
    } finally {
      setJob(null);
      broadcast('session', { loggedIn });
    }
  })();
  return { status: 202, body: { ok: true } };
}

function startScrape(body: Record<string, unknown>) {
  if (job) return { status: 409, body: { error: `Busy: a ${job.kind} is already running.` } };
  try {
    const cfg = loadConfig();
    if (!cfg.groups.length) return { status: 400, body: { kind: 'config', error: 'Add at least one group first.' } };
  } catch (e) {
    return { status: 400, body: { kind: 'config', error: (e as Error).message } };
  }
  const current: Job = { kind: 'scrape', startedAt: Date.now(), stopRequested: false, progress: [] };
  setJob(current);
  lastOutcome = null;
  void (async () => {
    try {
      const summary = await runScrape({
        days: typeof body.days === 'number' ? body.days : undefined,
        maxPosts: typeof body.maxPosts === 'number' ? body.maxPosts : undefined,
        force: body.force === true,
        shouldStop: () => current.stopRequested,
        onProgress: (e) => {
          current.progress.push(e);
          broadcast('progress', e);
        },
      });
      lastOutcome = { ok: true, summary: summarize(summary), at: Date.now() };
    } catch (e) {
      const k = errorKind(e);
      if (k.kind === 'error') logger.error({ err: e }, 'Scrape failed');
      lastOutcome = { ok: false, ...k, at: Date.now() };
    } finally {
      setJob(null);
      broadcast('outcome', lastOutcome);
    }
  })();
  return { status: 202, body: { ok: true } };
}

function refilter() {
  if (job?.kind === 'scrape') return { status: 409, body: { error: 'A search is running.' } };
  const cfg = loadConfig();
  const r = buildReport(new Repository(openDb()), cfg, {}, new Date());
  lastOutcome = { ok: true, refilterOnly: true, summary: { reportMatched: r.matched, reportTotal: r.total }, at: Date.now() };
  return { status: 200, body: lastOutcome };
}

function serveFile(res: http.ServerResponse, file: string, type: string, download?: string): void {
  if (!fs.existsSync(file)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found yet. Run a search first.');
    return;
  }
  const headers: Record<string, string> = { 'Content-Type': type, 'Cache-Control': 'no-store' };
  if (download) headers['Content-Disposition'] = `attachment; filename="${download}"`;
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}

// ---------------------------------------------------------------------------

export function startUi(opts: { port: number; open: boolean }): void {
  const allowedHosts = new Set([`127.0.0.1:${opts.port}`, `localhost:${opts.port}`]);
  const allowedOrigins = new Set([...allowedHosts].map((h) => `http://${h}`));

  logBus.on('log', (rec: { level: number; msg?: string; time: number; group?: string; err?: unknown }) => {
    broadcast('log', {
      level: rec.level >= 50 ? 'error' : rec.level >= 40 ? 'warn' : 'info',
      msg: rec.msg ?? '',
      group: rec.group,
      err: typeof rec.err === 'string' ? rec.err : undefined,
      time: rec.time,
    });
  });

  const server = http.createServer((req, res) => {
    void (async () => {
      // DNS-rebinding and cross-site request protection: only this origin may talk to us.
      if (!allowedHosts.has(req.headers.host ?? '')) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      if (req.method === 'POST') {
        if (!allowedOrigins.has(req.headers.origin ?? '') || !req.headers['content-type']?.startsWith('application/json')) {
          res.writeHead(403).end('Forbidden');
          return;
        }
      }
      try {
        const route = `${req.method} ${url.pathname}`;
        switch (route) {
          case 'GET /':
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(fs.readFileSync(PAGE_PATH));
            return;
          case 'GET /api/state':
            return send(res, 200, getState());
          case 'GET /api/session':
            if (job) return send(res, 200, { status: 'busy' });
            return send(res, 200, { status: (await hasSavedSession()) ? 'loggedIn' : 'loggedOut' });
          case 'GET /api/events':
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
            res.write(`event: job\ndata: ${JSON.stringify(jobInfo())}\n\n`);
            clients.add(res);
            req.on('close', () => clients.delete(res));
            return;
          case 'POST /api/config':
            return send(res, 200, saveConfig(await readJson(req)));
          case 'POST /api/login': {
            const r = startLogin();
            return send(res, r.status, r.body);
          }
          case 'POST /api/scrape': {
            const r = startScrape(await readJson(req));
            return send(res, r.status, r.body);
          }
          case 'POST /api/stop':
            if (job?.kind === 'scrape') {
              job.stopRequested = true;
              broadcast('job', jobInfo());
            }
            return send(res, 200, { ok: true });
          case 'POST /api/refilter': {
            const r = refilter();
            return send(res, r.status, r.body);
          }
          case 'GET /report/latest.html':
            return serveFile(res, path.join(OUTPUT_DIR, 'latest.html'), 'text/html; charset=utf-8');
          case 'GET /report/latest.csv':
            return serveFile(res, path.join(OUTPUT_DIR, 'latest.csv'), 'text/csv; charset=utf-8', 'tolet-matches.csv');
          case 'GET /report/latest.txt':
            return serveFile(res, path.join(OUTPUT_DIR, 'latest.txt'), 'text/plain; charset=utf-8', 'tolet-matches.txt');
          default:
            res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
        }
      } catch (e) {
        const k = errorKind(e);
        if (e instanceof SyntaxError) return send(res, 400, { kind: 'config', error: 'Invalid JSON body' });
        if (k.kind === 'error') logger.error({ err: e }, 'UI request failed');
        send(res, k.kind === 'error' ? 500 : 400, { kind: k.kind, error: k.message });
      }
    })();
  });

  // Keep SSE connections alive.
  setInterval(() => {
    for (const c of clients) c.write(': ping\n\n');
  }, 25_000).unref();

  server.on('error', (e: NodeJS.ErrnoException) => {
    console.error(
      e.code === 'EADDRINUSE' ? `Port ${opts.port} is busy. Try: npm run ui -- --port 4318` : `Server error: ${e.message}`,
    );
    process.exit(1);
  });
  server.listen(opts.port, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${opts.port}/`;
    console.log(`\nTo-Let Aggregator UI running at ${url}\nKeep this terminal open. Press Ctrl+C to stop.\n`);
    if (opts.open) openFile(url);
  });
}
