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

export class GroupAccessError extends Error {
  constructor(
    message: string,
    public readonly kind: 'private' | 'not-member' | 'unavailable' | 'unknown',
  ) {
    super(message);
  }
}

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
  /** Called with each feed batch as it is collected, so callers can persist
   *  incrementally instead of losing a whole group on crash/checkpoint. */
  onBatch?: (posts: RawPost[]) => void;
  /** Cap on undated posts collected per group (date-unknown bucket). */
  maxUndated?: number;
}

export interface GroupScrapeResult {
  posts: RawPost[];
  scrolls: number;
  stopReason: string;
  /** False when chronological sort could not be confirmed; stale-stop was disabled. */
  sortVerified: boolean;
  undated: number;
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

/** Verifies the feed is sorted by new posts; if not, switches it via the sort menu.
 *  Returns true only when chronological order is confirmed — callers must not
 *  stale-stop on an unverified ("Most relevant") feed. */
async function ensureChronological(page: Page, log: Logger): Promise<boolean> {
  const current = await evalIn(page, findSortButtonInPage, { re: SORT_CURRENT_RE_SRC });
  if (current === null) {
    log.warn('Could not find the group sort control; sort unverified, stale-stop disabled for this group.');
    return false;
  }
  if (SORT_CHRONO_RE.test(current)) return true;
  log.info({ current }, 'Feed not chronological; switching to "New posts".');
  try {
    await page.locator('[data-tla-sort="1"]').first().click({ timeout: 5000 });
    await sleep(randInt(600, 1200));
    const item = page.locator(SORT_MENU_ITEM).filter({ hasText: /New posts|Most recent/i }).first();
    await item.click({ timeout: 5000 });
    await sleep(randInt(2500, 4500));
    const after = await evalIn(page, findSortButtonInPage, { re: SORT_CURRENT_RE_SRC });
    if (after && SORT_CHRONO_RE.test(after)) return true;
    log.warn({ after }, 'Sort switch not confirmed; stale-stop disabled for this group.');
    return false;
  } catch (e) {
    log.warn({ err: (e as Error).message }, 'Could not switch sort order; stale-stop disabled for this group.');
    return false;
  }
}

async function groupAccessError(page: Page, group: GroupConfig): Promise<GroupAccessError> {
  const head = await page
    .evaluate(() => (document.body?.innerText ?? '').slice(0, 4000))
    .catch(() => '');
  if (/private group|only members can see/i.test(head)) {
    return new GroupAccessError(`Group is private and the account cannot see its feed: ${group.url}`, 'private');
  }
  if (/join group|join this group/i.test(head)) {
    return new GroupAccessError(`Account is not a member of this group: ${group.url}`, 'not-member');
  }
  if (/content (isn't|is not) available|page (isn't|is not) available|group (isn't|is not) available/i.test(head)) {
    return new GroupAccessError(`Group unavailable (wrong URL or removed): ${group.url}`, 'unavailable');
  }
  return new GroupAccessError(
    'No feed found. Private group, not a member, wrong URL, layout change, or rate limit.',
    'unknown',
  );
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
    throw await groupAccessError(page, group);
  }
  const sortVerified = await ensureChronological(page, log);

  const posts: RawPost[] = [];
  const seenIds = new Set<string>();
  let scrolls = 0;
  let noNewScrolls = 0;
  let stale = 0;
  let undated = 0;
  const maxUndated = o.maxUndated ?? 20;
  const done = (stopReason: string): GroupScrapeResult => ({ posts, scrolls, stopReason, sortVerified, undated });

  for (;;) {
    if (o.shouldStop?.()) return done('stopped by user');
    const keys = await evalIn(page, collectNewInPage, SEL);
    const batch: RawPost[] = [];
    for (const key of keys) {
      let res;
      try {
        res = await extractPost(page, key, group, o.now, log);
      } catch (e) {
        // One bad post must not kill the whole group.
        log.warn({ group: group.name, key, err: (e as Error).message }, 'post extraction failed; skipping');
        continue;
      }
      if (res.kind === 'skip') {
        log.debug({ group: group.name, reason: res.reason }, 'skipped feed item');
        continue;
      }
      const { post, pinned } = res;
      if (seenIds.has(post.id)) continue;
      seenIds.add(post.id);

      if (post.postedAt) {
        if (post.postedAt < o.cutoff) {
          if (!pinned) stale++;
          // Only stale-stop on a verified chronological feed; on "Most
          // relevant" old posts prove nothing about what is below.
          if (sortVerified && stale >= o.staleStopThreshold) {
            if (batch.length) o.onBatch?.(batch);
            return done('reached lookback cutoff');
          }
          continue;
        }
        stale = 0;
      } else {
        // Date-unknown bucket: collect (flagged) wherever it appears, capped.
        // State/notified tracking downstream guarantees it is sent at most once.
        if (undated >= maxUndated) continue;
        undated++;
      }
      posts.push(post);
      batch.push(post);
      log.debug({ group: group.name, id: post.id, at: post.rawTimestamp }, 'collected post');
      if (posts.length >= o.maxPosts) {
        if (batch.length) o.onBatch?.(batch);
        return done('maxPostsPerGroup');
      }
    }

    if (batch.length) o.onBatch?.(batch);
    noNewScrolls = keys.length === 0 ? noNewScrolls + 1 : 0;
    if (noNewScrolls >= NO_NEW_SCROLL_LIMIT) return done('no new posts after 4 scrolls');
    if (scrolls >= o.maxScrolls) return done('maxScrollsPerGroup');
    if (o.budget.remaining <= 0) return done('run scroll budget exhausted');

    await humanScroll(page);
    scrolls++;
    o.budget.remaining--;
    await jitterMouse(page);
    await randomDelay(o.scrollDelayMs);
    await assertNoCheckpoint(page);
  }
}
