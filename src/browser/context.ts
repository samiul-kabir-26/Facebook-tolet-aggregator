import fs from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';

export const PROFILE_DIR = path.resolve('profile');

export async function launchContext(): Promise<BrowserContext> {
  return chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1366, height: 900 },
    locale: 'en-US',
    timezoneId: 'Asia/Dhaka',
    args: ['--disable-blink-features=AutomationControlled'],
    ignoreDefaultArgs: ['--enable-automation'],
  });
}

/** Single page/tab only (§15). */
export async function getPage(ctx: BrowserContext): Promise<Page> {
  const [first, ...rest] = ctx.pages();
  for (const p of rest) await p.close();
  return first ?? (await ctx.newPage());
}

/** True when the saved profile holds a Facebook session cookie (opens the profile headless; no navigation). */
export async function hasSavedSession(): Promise<boolean> {
  if (!fs.existsSync(PROFILE_DIR)) return false;
  const ctx = await chromium.launchPersistentContext(PROFILE_DIR, { headless: true });
  try {
    return (await ctx.cookies('https://www.facebook.com')).some((c) => c.name === 'c_user');
  } finally {
    await ctx.close();
  }
}
