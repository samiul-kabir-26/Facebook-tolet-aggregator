import type { Page } from 'playwright';
import type { GroupConfig } from '../config.js';
import type { Logger } from '../logger.js';
import type { RawPost } from '../types.js';
import { normalizeText } from '../filter/normalize.js';
import { randInt, sleep } from '../browser/human.js';
import { evalIn } from '../browser/evalIn.js';
import { cleanPermalink, derivePostId } from './postId.js';
import { parseFacebookTimestamp } from './timestamp.js';

/**
 * All DOM selectors live here (and in groupScraper.ts). They rely only on roles,
 * aria/data attributes and text cues — never on generated class names.
 * Facebook changes its DOM often; validate these against the live site.
 */
export const SEL = {
  feed: '[role="feed"]',
  article: '[role="article"]',
  message: '[data-ad-preview="message"], [data-ad-comet-preview="message"]',
  profileName: '[data-ad-rendering-role="profile_name"]',
  headings: 'h2, h3, h4',
  button: '[role="button"]',
  tooltip: '[role="tooltip"]',
} as const;
export type Selectors = typeof SEL;

export const SEE_MORE_TEXT = 'See more';
export const SKIP_HEADER_RE_SRC = '\\b(Sponsored|Suggested for you|Suggested post|People you may know)\\b';
export const PINNED_HEADER_RE_SRC = '\\b(Featured|Pinned post|Announcement)\\b';
export const POST_HREF_RE_SRC = '/(?:posts|permalink)/\\d+|multi_permalinks=\\d+|story_fbid=\\d+';

export type ExtractResult =
  | { kind: 'post'; post: RawPost; pinned: boolean }
  | { kind: 'skip'; reason: string };

interface AnalyzeOut {
  ok: boolean;
  reason?: string;
  pinned?: boolean;
  hasSeeMore?: boolean;
}

interface ReadOut {
  text: string;
  author: string | null;
  permalinkHref: string | null;
  permalinkLabel: string | null;
  tsCandidates: number;
  imageCount: number;
}

/** Picks the post root inside a feed item, flags ads/pinned posts, and marks the "See more" button. */
function analyzeInPage(arg: { key: string; sel: Selectors; seeMore: string; skipRe: string; pinnedRe: string }): AnalyzeOut {
  const { key, sel } = arg;
  const wrapper = document.querySelector(`[data-tla-key="${key}"]`);
  if (!wrapper) return { ok: false, reason: 'element detached' };
  let root: Element = wrapper;
  const outer = wrapper.matches(sel.article) ? wrapper : wrapper.querySelector(sel.article);
  if (outer && outer !== wrapper && outer.querySelector(`${sel.headings}, ${sel.message}, ${sel.profileName}`)) {
    root = outer;
  }
  if (root.parentElement?.closest(sel.article)) return { ok: false, reason: 'nested article (comment)' };
  root.setAttribute('data-tla-root', key);

  const inComment = (n: Element) => {
    const a = n.closest(sel.article);
    return a !== null && a !== root && root.contains(a);
  };
  const head = ((root as HTMLElement).innerText || '').slice(0, 400);
  if (new RegExp(arg.skipRe).test(head)) return { ok: false, reason: 'sponsored/suggested' };
  const pinned = new RegExp(arg.pinnedRe).test(head);

  const seeMore = Array.from(root.querySelectorAll(sel.button)).find(
    (b) => !inComment(b) && (b as HTMLElement).innerText?.trim() === arg.seeMore,
  );
  if (seeMore) seeMore.setAttribute('data-tla-seemore', key);
  return { ok: true, pinned, hasSeeMore: Boolean(seeMore) };
}

/** Reads text, author, permalink, timestamp candidates and image count from the marked post root. */
function readInPage(arg: { key: string; sel: Selectors; postHrefRe: string }): ReadOut | null {
  const { key, sel } = arg;
  const root = document.querySelector(`[data-tla-root="${key}"]`);
  if (!root) return null;
  const inComment = (n: Element) => {
    const a = n.closest(sel.article);
    return a !== null && a !== root && root.contains(a);
  };
  const own = (n: Element) => !inComment(n);
  const txt = (n: Element | null | undefined) => ((n as HTMLElement | null)?.innerText ?? '').trim();

  // --- text
  const UI_RE =
    /^(Like|Comment|Share|Reply|Send|Follow|Join|Join group|All reactions:?|\d+\s*(comments?|shares?|reactions?)|Write a (public )?(comment|answer).*|Most relevant|Top contributor|Admin|Moderator|Author|·|See more|See less|See translation|See original|Rate this translation)$/i;
  let text: string;
  let messageEl: Element | null = Array.from(root.querySelectorAll(sel.message)).find(own) ?? null;
  if (messageEl) {
    text = txt(messageEl);
  } else {
    const blocks = Array.from(root.querySelectorAll('[dir="auto"]')).filter(
      (n) => own(n) && !n.closest(`${sel.headings}, a, ${sel.button}, [role="toolbar"], ${sel.tooltip}`),
    );
    const outermost = blocks.filter((n) => !blocks.some((o) => o !== n && o.contains(n)));
    const parts = outermost.map(txt).filter((t) => t && !UI_RE.test(t));
    text = parts.join('\n');
    messageEl = outermost[0] ?? null;
  }
  text = text.replace(/\s*…?\s*See (more|less)\s*$/i, '').trim();

  // --- author
  let author: string | null = null;
  const pn = Array.from(root.querySelectorAll(sel.profileName)).find(own);
  if (pn) author = txt(pn).split('\n')[0] ?? null;
  if (!author) {
    const h = Array.from(root.querySelectorAll(sel.headings)).find(own);
    if (h) author = txt(h.querySelector('a') ?? h).split('\n')[0] ?? null;
  }
  if (!author) {
    const a = Array.from(root.querySelectorAll('a[href*="/user/"], a[href*="profile.php"]')).find((x) => own(x) && txt(x));
    if (a) author = txt(a).split('\n')[0] ?? null;
  }
  author = author?.trim() || null;

  // --- permalink / timestamp
  const postRe = new RegExp(arg.postHrefRe);
  const anchors = Array.from(root.querySelectorAll('a')).filter(own) as HTMLAnchorElement[];
  const perma = anchors.find((a) => postRe.test(a.getAttribute('href') ?? ''));
  // Timestamp candidates: header links before the message that are not profile/hashtag/group links.
  const isBeforeMessage = (a: Element) =>
    !messageEl || Boolean(a.compareDocumentPosition(messageEl) & Node.DOCUMENT_POSITION_FOLLOWING);
  const tsCands = anchors.filter((a) => {
    const href = a.getAttribute('href') ?? '';
    if (/\/user\/|profile\.php|\/hashtag\/|\/members\/?$/.test(href)) return false;
    if (author && txt(a) === author) return false;
    return isBeforeMessage(a) && !a.closest(sel.headings);
  });
  tsCands.slice(0, 4).forEach((a, i) => a.setAttribute('data-tla-ts', `${key}-${i}`));

  // --- images (skip avatars / emoji)
  const imageCount = Array.from(root.querySelectorAll('img')).filter((img) => {
    if (!own(img)) return false;
    const r = img.getBoundingClientRect();
    return Math.max(r.width, img.width) >= 120 && Math.max(r.height, img.height) >= 120;
  }).length;

  return {
    text,
    author,
    permalinkHref: perma?.href ?? null,
    permalinkLabel: perma ? perma.getAttribute('aria-label') || txt(perma) || null : null,
    tsCandidates: Math.min(tsCands.length, 4),
    imageCount,
  };
}

function hoverReadInPage(arg: { id: string; tooltip: string }) {
  const a = document.querySelector(`[data-tla-ts="${arg.id}"]`) as HTMLAnchorElement | null;
  if (!a) return null;
  const tips = Array.from(document.querySelectorAll(arg.tooltip)).map((t) => (t as HTMLElement).innerText.trim());
  return {
    href: a.href || null,
    label: a.getAttribute('aria-label'),
    text: (a.innerText || '').trim() || null,
    tooltip: tips.filter(Boolean).pop() ?? null,
  };
}

function firstParsed(values: (string | null | undefined)[], now: Date): { date: Date; raw: string } | null {
  for (const v of values) {
    if (!v) continue;
    const d = parseFacebookTimestamp(v, now);
    if (d) return { date: d, raw: v };
  }
  return null;
}

export async function extractPost(
  page: Page,
  key: string,
  group: GroupConfig,
  now: Date,
  log: Logger,
): Promise<ExtractResult> {
  const a = await evalIn(page, analyzeInPage, {
    key,
    sel: SEL,
    seeMore: SEE_MORE_TEXT,
    skipRe: SKIP_HEADER_RE_SRC,
    pinnedRe: PINNED_HEADER_RE_SRC,
  });
  if (!a.ok) return { kind: 'skip', reason: a.reason ?? 'unknown' };

  if (a.hasSeeMore) {
    try {
      await page.locator(`[data-tla-seemore="${key}"]`).first().click({ timeout: 3000 });
      await sleep(randInt(300, 800));
    } catch (e) {
      log.debug({ key, err: (e as Error).message }, 'See more click failed');
    }
  }

  const r = await evalIn(page, readInPage, { key, sel: SEL, postHrefRe: POST_HREF_RE_SRC });
  if (!r) return { kind: 'skip', reason: 'element detached' };
  if (!r.text) return { kind: 'skip', reason: 'no text' };

  let permalink = cleanPermalink(r.permalinkHref);
  let ts = firstParsed([r.permalinkLabel], now);

  // Facebook obfuscates the timestamp link until hover/focus; hover to reveal href + tooltip.
  for (let i = 0; i < r.tsCandidates && (!permalink || !ts); i++) {
    const id = `${key}-${i}`;
    try {
      await page.locator(`[data-tla-ts="${id}"]`).first().hover({ timeout: 3000 });
      await sleep(randInt(500, 1000));
      const h = await evalIn(page, hoverReadInPage, { id, tooltip: SEL.tooltip });
      if (!h) continue;
      const cleaned = cleanPermalink(h.href);
      if (!permalink && cleaned) permalink = cleaned;
      if (!ts && (cleaned || i === 0)) ts = firstParsed([h.tooltip, h.label, h.text], now);
    } catch (e) {
      log.debug({ key, err: (e as Error).message }, 'timestamp hover failed');
    }
  }
  if (r.tsCandidates > 0) {
    await page.mouse.move(randInt(20, 80), randInt(300, 600)).catch(() => undefined);
  }

  const textNorm = normalizeText(r.text);
  const post: RawPost = {
    id: derivePostId(permalink, group.url, r.author, textNorm),
    groupUrl: group.url,
    groupName: group.name,
    author: r.author,
    permalink,
    text: r.text,
    postedAt: ts?.date ?? null,
    rawTimestamp: ts?.raw ?? null,
    imageCount: r.imageCount,
    dateUnknown: !ts,
  };
  return { kind: 'post', post, pinned: Boolean(a.pinned) };
}
