import fs from 'node:fs';
import type { BrowserContext, Page } from 'playwright';
import type { Credentials } from '../config.js';
import type { Logger } from '../logger.js';
import { humanType, randInt, sleep } from './human.js';

export class NotLoggedInError extends Error {
  constructor(msg = 'Not logged in to Facebook. Run "npm run login" first.') {
    super(msg);
  }
}
export class CheckpointError extends Error {
  constructor(
    msg = 'Facebook is showing a security checkpoint. Stop here and resolve it by hand: run "npm run login" ' +
      '(or open facebook.com in your normal browser), complete the check, then try again later.',
  ) {
    super(msg);
  }
}

export const FB_HOME = 'https://www.facebook.com/';
const CHECKPOINT_TEXT = [
  /confirm your identity/i,
  /we suspended your account/i,
  /your account has been (locked|disabled|suspended)/i,
  /we('ve| have) temporarily (blocked|restricted)/i,
  /you('re| are) temporarily (blocked|restricted)/i,
  /help us confirm (it'?s|that it'?s) you/i,
  /security check/i,
  /enter the characters you see/i,
];

const isCheckpointUrl = (url: string) => /\/checkpoint(\/|\?|$)/.test(url);
const isLoginUrl = (url: string) => /\/login(\/|\.php|\?|$)/.test(url);
const is2faUrl = (url: string) => /two_step_verification|two_factor|\/checkpoint/.test(url);

export async function hasLoginForm(page: Page): Promise<boolean> {
  return (await page.locator('input[name="email"]').count()) > 0 && (await page.locator('input[name="pass"]').count()) > 0;
}

export async function hasSessionCookie(ctx: BrowserContext): Promise<boolean> {
  return (await ctx.cookies('https://www.facebook.com')).some((c) => c.name === 'c_user');
}

export async function isCheckpoint(page: Page): Promise<boolean> {
  if (isCheckpointUrl(page.url())) return true;
  const head = await page
    .evaluate(() => (document.body?.innerText ?? '').slice(0, 4000))
    .catch(() => '');
  // Only treat it as a checkpoint when the page is not a normal feed.
  const hasFeed = await page.locator('[role="feed"], [role="main"] [role="article"]').count().catch(() => 0);
  return hasFeed === 0 && CHECKPOINT_TEXT.some((re) => re.test(head));
}

export async function assertNoCheckpoint(page: Page): Promise<void> {
  if (await isCheckpoint(page)) throw new CheckpointError();
}

export async function isLoggedIn(page: Page): Promise<boolean> {
  await page.goto(FB_HOME, { waitUntil: 'domcontentloaded' });
  await sleep(randInt(2000, 4000));
  if (isLoginUrl(page.url()) || (await hasLoginForm(page))) return false;
  await assertNoCheckpoint(page);
  return hasSessionCookie(page.context());
}

/** Types stored credentials into the login form and submits. The password is never logged. */
export async function submitCredentials(page: Page, creds: Credentials): Promise<void> {
  if (!(await hasLoginForm(page))) {
    await page.goto('https://www.facebook.com/login/', { waitUntil: 'domcontentloaded' });
    await sleep(randInt(1500, 3000));
  }
  await humanType(page, 'input[name="email"]', creds.email);
  await sleep(randInt(300, 800));
  await humanType(page, 'input[name="pass"]', creds.password);
  await sleep(randInt(400, 900));
  const button = page.locator('button[name="login"], [type="submit"]').first();
  if ((await button.count()) > 0) await button.click();
  else await page.keyboard.press('Enter');
}

/** Waits for the user to finish 2FA / approvals in the visible browser. */
export async function waitForLogin(page: Page, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(3000);
    const url = page.url();
    if (!isLoginUrl(url) && !is2faUrl(url) && (await hasSessionCookie(page.context())) && !(await hasLoginForm(page))) {
      return true;
    }
  }
  return false;
}

/**
 * Makes sure the session is logged in. If it is not and .env credentials exist,
 * types them in and gives the user up to 3 minutes to complete 2FA in the window.
 */
export async function ensureLoggedIn(page: Page, creds: Credentials | null, log: Logger): Promise<void> {
  if (await isLoggedIn(page)) return;
  if (!creds) throw new NotLoggedInError();
  log.info('Session expired; signing in with credentials from .env. Complete any 2FA prompt in the browser window.');
  await submitCredentials(page, creds);
  if (!(await waitForLogin(page, 180_000))) {
    if (isCheckpointUrl(page.url())) throw new CheckpointError();
    throw new NotLoggedInError('Automatic sign-in did not finish within 3 minutes. Run "npm run login" first.');
  }
  log.info('Signed in.');
}

export async function uiLanguage(page: Page): Promise<string> {
  return page.evaluate(() => document.documentElement.lang || '').catch(() => '');
}

export async function warnIfNotEnglish(page: Page, log: Logger): Promise<void> {
  const lang = await uiLanguage(page);
  if (lang && !lang.toLowerCase().startsWith('en')) {
    log.warn(
      { lang },
      'Facebook UI language is not English. Timestamps will not parse. Switch to English (US) in Facebook settings → Language.',
    );
  }
}

/**
 * Cron-mode session preflight. NEVER types credentials: automated password
 * login from a datacenter IP is the fastest way to checkpoint the account.
 * Fails fast with an actionable message so the nightly run alerts instead
 * of hanging on a 2FA prompt nobody is watching.
 */
export async function preflightCronSession(page: Page, log: Logger): Promise<void> {
  if (!(await hasSessionCookie(page.context()))) {
    throw new NotLoggedInError(
      'No saved Facebook session for the nightly run. Re-import cookies (npm run import-cookies) or run "npm run login".',
    );
  }
  if (!(await isLoggedIn(page))) {
    throw new NotLoggedInError(
      'Saved Facebook session is expired/rejected. Re-import fresh cookies; the nightly run will not log in by password.',
    );
  }
  const lang = await uiLanguage(page);
  if (lang && !lang.toLowerCase().startsWith('en')) {
    throw new NotLoggedInError(
      `Facebook UI language is "${lang}", not English; timestamps would not parse. Switch to English (US) and re-import cookies.`,
    );
  }
  log.info('Cron session preflight ok.');
}

interface ExportedCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: number;
  expirationDate?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
}

function mapSameSite(s: string | undefined): 'Strict' | 'Lax' | 'None' {
  switch ((s ?? '').toLowerCase()) {
    case 'strict':
      return 'Strict';
    case 'none':
    case 'no_restriction':
      return 'None';
    default:
      return 'Lax';
  }
}

/** Imports a cookie export (Cookie-Editor / EditThisCookie JSON array) into the persistent profile. */
export async function importCookies(ctx: BrowserContext, file: string): Promise<number> {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  const list = (Array.isArray(parsed) ? parsed : (parsed as { cookies?: unknown[] }).cookies) as ExportedCookie[] | undefined;
  if (!Array.isArray(list)) throw new Error('Cookie file must be a JSON array of cookies.');
  const fb = list.filter((c) => c && typeof c.name === 'string' && /facebook\.com$/.test(c.domain ?? '.facebook.com'));
  if (!fb.some((c) => c.name === 'c_user') || !fb.some((c) => c.name === 'xs')) {
    throw new Error('Cookie file does not contain the Facebook session cookies "c_user" and "xs".');
  }
  await ctx.addCookies(
    fb.map((c) => {
      const expires = c.expires ?? c.expirationDate;
      const sameSite = mapSameSite(c.sameSite);
      return {
        name: c.name,
        value: c.value,
        domain: c.domain ?? '.facebook.com',
        path: c.path ?? '/',
        expires: typeof expires === 'number' && expires > 0 ? Math.floor(expires) : -1,
        httpOnly: Boolean(c.httpOnly),
        secure: sameSite === 'None' ? true : Boolean(c.secure ?? true),
        sameSite,
      };
    }),
  );
  return fb.length;
}

/**
 * Opens facebook.com in the visible window and waits (no terminal needed) until the user
 * has logged in, closed the window, or the timeout passes. Types .env credentials if present.
 */
export async function interactiveLogin(
  ctx: BrowserContext,
  page: Page,
  creds: Credentials | null,
  timeoutMs: number,
): Promise<boolean> {
  let closed = false;
  ctx.on('close', () => {
    closed = true;
  });
  await page.goto(FB_HOME, { waitUntil: 'domcontentloaded' });
  if (creds && (await hasLoginForm(page))) await submitCredentials(page, creds);
  let loggedIn = false;
  const deadline = Date.now() + timeoutMs;
  while (!closed && Date.now() < deadline) {
    await sleep(2000);
    try {
      const url = page.url();
      loggedIn = await hasSessionCookie(ctx);
      if (loggedIn && !isLoginUrl(url) && !is2faUrl(url) && !(await hasLoginForm(page))) {
        await sleep(1500);
        return true;
      }
    } catch {
      if (closed) break;
    }
  }
  return loggedIn;
}
