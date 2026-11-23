import crypto from 'node:crypto';

const sha1 = (s: string) => crypto.createHash('sha1').update(s).digest('hex');

function toUrl(href: string): URL | null {
  try {
    return new URL(href, 'https://www.facebook.com');
  } catch {
    return null;
  }
}

/** Returns { gid, pid } for the post a permalink points to, or null. */
export function parsePermalink(href: string): { gid: string; pid: string } | null {
  const u = toUrl(href);
  if (!u || !/(^|\.)facebook\.com$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/groups\/([^/]+)\/(?:posts|permalink)\/(\d+)/);
  if (m) return { gid: m[1]!, pid: m[2]! };
  const g = u.pathname.match(/^\/groups\/([^/]+)\/?$/);
  const multi = u.searchParams.get('multi_permalinks')?.split(',')[0];
  if (g && multi && /^\d+$/.test(multi)) return { gid: g[1]!, pid: multi };
  if (u.pathname === '/permalink.php') {
    const pid = u.searchParams.get('story_fbid');
    const gid = u.searchParams.get('id');
    if (pid && gid && /^\d+$/.test(pid)) return { gid, pid };
  }
  return null;
}

/** Canonical permalink without tracking params, or null when the href is not a post link. */
export function cleanPermalink(href: string | null): string | null {
  if (!href) return null;
  const p = parsePermalink(href);
  return p ? `https://www.facebook.com/groups/${p.gid}/posts/${p.pid}/` : null;
}

export function fallbackPostId(groupUrl: string, author: string | null, textNorm: string): string {
  return sha1(groupUrl + (author ?? '') + textNorm.slice(0, 300));
}

/** Cross-group duplicate key. */
export function contentHash(author: string | null, textNorm: string): string {
  return sha1((author ?? '') + textNorm.slice(0, 300));
}

export function derivePostId(permalink: string | null, groupUrl: string, author: string | null, textNorm: string): string {
  const p = permalink ? parsePermalink(permalink) : null;
  return p ? `${p.gid}_${p.pid}` : fallbackPostId(groupUrl, author, textNorm);
}
