import type { Page } from 'playwright';
import type { GroupConfig } from '../config.js';
import type { Logger } from '../logger.js';
import type { RawPost } from '../types.js';
import { assertNoCheckpoint, NotLoggedInError } from '../browser/auth.js';
import { evalIn } from '../browser/evalIn.js';
import { humanScroll, jitterMouse, randInt, randomDelay, sleep } from '../browser/human.js';
import { extractPost, SEL, type Selectors } from './extractPost.js';

const SORT_CURRENT_RE_SRC = '^(Most relevant|New posts|New activity|Recent activity|Top posts|Most recent)$';
const SORT_CHRONO_RE = /^(New posts|Most recent)$/i;
const SORT_MENU_ITEM = '[role="menuitem"], [role="menuitemradio"], [role="radio"], [role="option"]';
const NO_NEW_SCROLL_LIMIT = 4;

export interface ScrapeOptions {
  cutoff: Date;
  now: Date;
  maxPosts: number;
  maxScrolls: number;
  scrollDelayMs: readonly [number, number];
  staleStopThreshold: number;
  /** Checked between feed batches; returning true ends the group early. */
  shouldStop?: () => boolean;
  /** Shared hard cap on scroll actions for the whole run (§15). */
  budget: { remaining: number };
  log: Logger;
}

export interface GroupScrapeResult {
  posts: RawPost[];
  scrolls: number;
  stopReason: string;
}

/** Tags feed items that have content and were not processed yet; returns their keys. */
function collectNewInPage(sel: Selectors): string[] {
  const feed = document.querySelector(sel.feed);
  const items: Element[] = feed
    ? Array.from(feed.children)
    : Array.from(document.querySelectorAll(sel.article)).filter((a) => !a.parentElement?.closest(sel.article));
  let counter = Number(document.body.dataset.tlaCounter ?? '0');
  const keys: string[] = [];
  for (const el of items) {
    if (el.hasAttribute('data-tla-key')) continue;
    if (((el as HTMLElement).innerText ?? '').trim().length < 15) continue; // still loading
    const key = `p${++counter}`;
    el.setAttribute('data-tla-key', key);
    keys.push(key);
  }
  document.body.dataset.tlaCounter = String(counter);
  return keys;
}

function findSortButtonInPage(arg: { re: string }): string | null {
  const re = new RegExp(arg.re, 'i');
  const btn = Array.from(document.querySelectorAll('[role="button"], [aria-haspopup]')).find((b) =>
    re.test(((b as HTMLElement).innerText ?? '').trim()),
  );
  if (!btn) return null;
  btn.setAttribute('data-tla-sort', '1');
  return ((btn as HTMLElement).innerText ?? '').trim();
}

/** Verifies the feed is sorted by new posts; if not, switches it via the sort menu. */
async function ensureChronological(page: Page, log: Logger): Promise<void> {
  const current = await evalIn(page, findSortButtonInPage, { re: SORT_CURRENT_RE_SRC });
  if (current === null) {
    log.warn('Could not find the group sort control; assuming ?sorting_setting=CHRONOLOGICAL applied.');
    return;
  }
  if (SORT_CHRONO_RE.test(current)) return;
  log.info({ current }, 'Feed not chronological; switching to "New posts".');
  try {
    await page.locator('[data-tla-sort="1"]').first().click({ timeout: 5000 });
    await sleep(randInt(600, 1200));
    const item = page.locator(SORT_MENU_ITEM).filter({ hasText: /New posts|Most recent/i }).first();
    await item.click({ timeout: 5000 });
    await sleep(randInt(2500, 4500));
  } catch (e) {
    log.warn({ err: (e as Error).message }, 'Could not switch sort order; continuing with current order.');
  }
}

export async function scrapeGroup(page: Page, group: GroupConfig, o: ScrapeOptions): Promise<GroupScrapeResult> {
  const { log } = o;
  await page.goto(`${group.url}/?sorting_setting=CHRONOLOGICAL`, { waitUntil: 'domcontentloaded' });
  await sleep(randInt(2500, 5000));
  if (/\/login/.test(page.url())) throw new NotLoggedInError();
  await assertNoCheckpoint(page);
  try {
    await page.waitForSelector(`${SEL.feed}, ${SEL.article}`, { timeout: 30_000 });
  } catch {
    throw new Error('No feed found. Are you a member of this group, and is the URL correct?');
  }
  await ensureChronological(page, log);

  const posts: RawPost[] = [];
  const seenIds = new Set<string>();
  let scrolls = 0;
  let noNewScrolls = 0;
  let stale = 0;
  let seenOld = false;

  for (;;) {
    if (o.shouldStop?.()) return { posts, scrolls, stopReason: 'stopped by user' };
    const keys = await evalIn(page, collectNewInPage, SEL);
    for (const key of keys) {
      const res = await extractPost(page, key, group, o.now, log);
      if (res.kind === 'skip') {
        log.debug({ group: group.name, reason: res.reason }, 'skipped feed item');
        continue;
      }
      const { post, pinned } = res;
      if (seenIds.has(post.id)) continue;
      seenIds.add(post.id);

      if (post.postedAt) {
        if (post.postedAt < o.cutoff) {
          if (!pinned) {
            stale++;
            seenOld = true;
          }
          if (stale >= o.staleStopThreshold) return { posts, scrolls, stopReason: 'reached lookback cutoff' };
          continue;
        }
        stale = 0;
      } else if (seenOld) {
        continue; // undated post after the cutoff boundary
      }
      posts.push(post);
      log.debug({ group: group.name, id: post.id, at: post.rawTimestamp }, 'collected post');
      if (posts.length >= o.maxPosts) return { posts, scrolls, stopReason: 'maxPostsPerGroup' };
    }

    noNewScrolls = keys.length === 0 ? noNewScrolls + 1 : 0;
    if (noNewScrolls >= NO_NEW_SCROLL_LIMIT) return { posts, scrolls, stopReason: 'no new posts after 4 scrolls' };
    if (scrolls >= o.maxScrolls) return { posts, scrolls, stopReason: 'maxScrollsPerGroup' };
    if (o.budget.remaining <= 0) return { posts, scrolls, stopReason: 'run scroll budget exhausted' };

    await humanScroll(page);
    scrolls++;
    o.budget.remaining--;
    await jitterMouse(page);
    await randomDelay(o.scrollDelayMs);
    await assertNoCheckpoint(page);
  }
}
