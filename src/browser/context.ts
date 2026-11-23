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
