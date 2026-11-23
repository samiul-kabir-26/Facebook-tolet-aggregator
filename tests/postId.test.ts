import { describe, expect, it } from 'vitest';
import { cleanPermalink, contentHash, derivePostId, fallbackPostId, parsePermalink } from '../src/scraper/postId.js';

describe('postId', () => {
  it('parses /posts/ and /permalink/ links', () => {
    expect(derivePostId('https://www.facebook.com/groups/123/posts/456/?__cft__[0]=abc&__tn__=R', 'g', null, 't')).toBe('123_456');
    expect(derivePostId('https://web.facebook.com/groups/dhakatolet/permalink/789/', 'g', null, 't')).toBe('dhakatolet_789');
    expect(parsePermalink('/groups/123/posts/456')).toEqual({ gid: '123', pid: '456' });
  });
  it('parses multi_permalinks and permalink.php', () => {
    expect(parsePermalink('https://www.facebook.com/groups/123/?multi_permalinks=999&ref=share')).toEqual({ gid: '123', pid: '999' });
    expect(parsePermalink('https://m.facebook.com/permalink.php?story_fbid=55&id=77')).toEqual({ gid: '77', pid: '55' });
  });
  it('cleans tracking params', () => {
    expect(cleanPermalink('https://www.facebook.com/groups/123/posts/456/?__cft__[0]=x')).toBe(
      'https://www.facebook.com/groups/123/posts/456/',
    );
    expect(cleanPermalink('https://www.facebook.com/profile.php?id=1')).toBeNull();
    expect(cleanPermalink('#')).toBeNull();
  });
  it('falls back to a stable hash', () => {
    const a = derivePostId(null, 'https://www.facebook.com/groups/1', 'Rahim', 'room available');
    expect(a).toBe(fallbackPostId('https://www.facebook.com/groups/1', 'Rahim', 'room available'));
    expect(a).toMatch(/^[0-9a-f]{40}$/);
    expect(a).not.toBe(derivePostId(null, 'https://www.facebook.com/groups/2', 'Rahim', 'room available'));
  });
  it('content hash ignores group', () => {
    expect(contentHash('A', 'x'.repeat(400))).toBe(contentHash('A', 'x'.repeat(300) + 'y'));
  });
});
