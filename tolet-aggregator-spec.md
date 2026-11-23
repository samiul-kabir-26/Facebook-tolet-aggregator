# To-Let Aggregator — Implementation Spec

## 1. Goal

A local CLI tool, run manually on demand (1–2×/day), that uses the user's logged-in Facebook session to collect posts from configured Facebook groups (last N days), filters them for to-let listings in Dhaka matching user criteria, stores them in SQLite, and generates a static HTML report plus CSV.

## 2. Non-goals

- No scheduler, daemon, or cron.
- No web server or hosted service.
- No use of the Graph API.
- No posting, commenting, reacting, or messaging on Facebook. Read-only.
- No parallel page scraping.

## 3. Stack

- Node.js 20+, TypeScript (strict), ESM
- Playwright (Chromium) with `launchPersistentContext`
- better-sqlite3
- zod (config validation)
- commander (CLI)
- vitest (unit tests)
- pino (logging)
- No frontend framework. Report is a single self-contained HTML file with inline CSS and vanilla JS.

## 4. Project Structure

```
tolet-aggregator/
├── package.json
├── tsconfig.json
├── config.json
├── config.example.json
├── .gitignore                  # profile/, data/, output/, config.json
├── src/
│   ├── cli.ts
│   ├── config.ts
│   ├── logger.ts
│   ├── browser/
│   │   ├── context.ts
│   │   ├── auth.ts
│   │   └── human.ts
│   ├── scraper/
│   │   ├── groupScraper.ts
│   │   ├── extractPost.ts
│   │   ├── postId.ts
│   │   └── timestamp.ts
│   ├── filter/
│   │   ├── normalize.ts
│   │   ├── extract.ts
│   │   ├── match.ts
│   │   └── score.ts
│   ├── db/
│   │   ├── client.ts
│   │   ├── schema.sql
│   │   └── repository.ts
│   ├── report/
│   │   ├── html.ts
│   │   └── csv.ts
│   └── types.ts
├── tests/
│   ├── normalize.test.ts
│   ├── extract.test.ts
│   ├── match.test.ts
│   ├── timestamp.test.ts
│   ├── postId.test.ts
│   └── fixtures/posts.json
├── profile/                    # Playwright user data dir (gitignored)
├── data/tolet.db               # SQLite (gitignored)
└── output/                     # reports (gitignored)
```

## 5. CLI Commands

| Command | Behavior |
|---|---|
| `npm run login` | Opens headed browser with persistent profile at `facebook.com`. User logs in manually (incl. 2FA). Waits until the user closes the browser or presses Enter in terminal. Never reads or stores credentials. |
| `npm run scrape` | Full pipeline: scrape → store → filter → report. Opens `output/latest.html` in the default browser on completion. |
| `npm run report` | Regenerates report from DB without scraping. Supports `--days <n>` and `--all`. |
| `npm test` | Runs unit tests. |

`scrape` flags: `--days <n>` (override lookback), `--group <url>` (single group), `--no-open`, `--max-posts <n>` (per-group cap override).

## 6. Config (`config.json`)

Validated with zod at startup. Fail fast with readable errors.

```json
{
  "groups": [
    { "name": "Dhaka To-Let 1", "url": "https://www.facebook.com/groups/1234567890" }
  ],
  "lookbackDays": 7,
  "scrape": {
    "maxPostsPerGroup": 150,
    "maxScrollsPerGroup": 60,
    "scrollDelayMs": [3000, 8000],
    "groupDelayMs": [20000, 60000],
    "staleStopThreshold": 3
  },
  "criteria": {
    "includeKeywords": ["to-let", "to let", "tolet", "for rent", "rent", "available", "ভাড়া", "টু-লেট", "টু লেট", "বাসা", "ফ্ল্যাট", "সাবলেট", "sublet", "flat", "apartment"],
    "excludeKeywords": ["looking for", "need a flat", "need flat", "searching for", "wanted", "বাসা খুঁজছি", "ফ্ল্যাট খুঁজছি", "প্রয়োজন"],
    "areas": {
      "Mirpur": ["mirpur", "মিরপুর"],
      "Uttara": ["uttara", "উত্তরা"],
      "Mohammadpur": ["mohammadpur", "মোহাম্মদপুর"]
    },
    "budget": { "min": 8000, "max": 25000 },
    "bedrooms": { "min": 2, "max": 3 },
    "tenantType": ["family", "bachelor"],
    "strict": false
  }
}
```

Rules:
- `areas` empty → no area filter.
- `budget`, `bedrooms`, `tenantType` optional.
- `strict: false` → listings with an unknown price, bedroom count, or area are kept with a score penalty. `strict: true` → listings with an unknown value for any configured criterion are dropped.

## 7. Browser and Auth

`browser/context.ts`:
- `chromium.launchPersistentContext('./profile', { headless: false, viewport: { width: 1366, height: 900 }, locale: 'en-US', timezoneId: 'Asia/Dhaka', args: ['--disable-blink-features=AutomationControlled'] })`.
- Facebook UI language must be English (timestamp parsing depends on it). `auth.ts` verifies and logs a warning if non-English UI is detected.

`browser/auth.ts`:
- `isLoggedIn(page)`: navigate to `https://www.facebook.com/`; logged out if the URL contains `/login` or a login form (`input[name="email"]`) is present.
- `isCheckpoint(page)`: URL contains `/checkpoint` or page contains known checkpoint indicators.
- If not logged in → exit with code 2 and message `Run "npm run login" first.`
- If checkpoint detected at any point → stop the entire run immediately, exit code 3, message instructing the user to resolve it manually in the browser. Do not retry.

`browser/human.ts`:
- `randomDelay([min, max])`
- `humanScroll(page)`: scroll by a random 60–90% of viewport height using `mouse.wheel` in steps with small pauses.
- `jitterMouse(page)`: occasional random mouse move.

## 8. Scraping

`scraper/groupScraper.ts`, per group, sequentially:

1. Navigate to `<groupUrl>?sorting_setting=CHRONOLOGICAL`. Verify against the live DOM that the sorting is applied; if not, use the in-page sort menu to select "New posts" / "Most recent".
2. Wait for `[role="feed"]` or the first `[role="article"]`.
3. Loop:
   - Collect all `[role="article"]` elements not yet processed (track by processed set of element-derived keys).
   - For each new article, call `extractPost`.
   - Stop conditions (first to hit):
     - `staleStopThreshold` consecutive posts older than the cutoff (ignores pinned or announcement posts that are old).
     - `maxPostsPerGroup` reached.
     - `maxScrollsPerGroup` reached.
     - 4 consecutive scrolls with no new articles.
   - `humanScroll`, then `randomDelay(scrollDelayMs)`.
4. After the group completes, `randomDelay(groupDelayMs)` before the next group.

Failure isolation: wrap each group in try/catch; log the error, record it in the run summary, continue to the next group. Checkpoint/login errors are the exception (abort, see §7).

`scraper/extractPost.ts` returns:

```ts
interface RawPost {
  id: string;
  groupUrl: string;
  groupName: string;
  author: string | null;
  permalink: string | null;
  text: string;
  postedAt: Date | null;
  rawTimestamp: string | null;
  imageCount: number;
}
```

Extraction rules:
- Scope all queries inside the article element.
- Selectors must rely on `role`, `aria-*`, and structural/text cues. Never rely on generated class names.
- Expand text: click descendant `[role="button"]` whose text is exactly `See more`, wait 300–800 ms.
- Text: concatenate visible text from `[data-ad-preview="message"]` if present, otherwise from the article's main text blocks excluding comments, reaction counts, and action bars. Verify against the live DOM.
- Author: first profile link in the article header; fall back to the nearest heading.
- Permalink/timestamp: the timestamp is an anchor whose href contains `/posts/` or `/permalink/`. Facebook may obfuscate the href and displayed text until hover or focus. If the href is missing or obfuscated, hover the timestamp element and re-read `href` and `aria-label`/tooltip. Strip tracking query params from the permalink.
- Skip articles that are comments (nested `[role="article"]` inside another article), ads ("Sponsored"), and suggested posts.
- Posts that fail to produce text are skipped and logged at debug level.

`scraper/postId.ts`:
- Parse from the permalink: `/groups/<gid>/posts/<pid>` or `/groups/<gid>/permalink/<pid>` → `<gid>_<pid>`.
- Fallback when no permalink: `sha1(groupUrl + author + normalizedText.slice(0, 300))`.

`scraper/timestamp.ts` — `parseFacebookTimestamp(raw: string, now: Date): Date | null`. Must handle:
- `Just now`, `1m`, `5 mins`, `3h`, `5 hrs`, `2d`, `1w`
- `Yesterday at 3:45 PM`
- `Monday at 9:10 AM`
- `March 3 at 2:10 PM`
- `March 3, 2025 at 2:10 PM`
- `3 March at 14:10`
- Timezone: Asia/Dhaka.
- Return `null` on unparseable input. Posts with a null `postedAt` are kept if they appear before the first dated post older than the cutoff, and are flagged `dateUnknown`.

## 9. Normalization

`filter/normalize.ts`:
- Unicode NFKC.
- Convert Bangla digits (০–৯) to ASCII (0–9).
- Lowercase.
- Collapse whitespace.
- Strip zero-width characters.
- Keep both original text and normalized text; the report displays the original.

## 10. Extraction

`filter/extract.ts` returns `{ price, bedrooms, area, tenantType, isSeeker }`.

**Price** (BDT/month rent):
- Operate on normalized text.
- Patterns: `15000`, `15,000`, `15k`, `15 k`, `15000/-`, `15000 tk`, `tk 15000`, `৳15000`, `15000 taka`, `rent: 15000`, `ভাড়া 15000`, `15000 টাকা`.
- Candidate numbers must be within 2,000–500,000.
- Prefer numbers within 40 characters of a rent keyword (`rent`, `ভাড়া`, `tk`, `taka`, `টাকা`, `৳`, `bdt`, `/-`).
- Ignore numbers near `advance`, `অগ্রিম`, `deposit`, `service charge`, `gas bill`, `utility`, `sqft`, `sq ft`, `floor`, `phone`, `mobile`, `call`, and Bangladeshi phone patterns (`01[3-9]\d{8}`, `+8801...`).
- If multiple candidates remain, select the one closest to a rent keyword; if still tied, the first.

**Bedrooms:** `(\d)\s*(bed|bedroom|bhk|br|রুম|বেড)`, `(\d)\s*টি?\s*(রুম|বেড)`, `(one|two|three|four)\s*bed`.

**Area:** match any alias in `criteria.areas` using word-boundary-aware matching (for Latin) and substring (for Bangla). Return the canonical area name; multiple matches → array.

**Tenant type:** keywords `family`, `ফ্যামিলি`, `bachelor`, `ব্যাচেলর`, `student`, `ছাত্র`, `ছাত্রী`, `working women`, `female`, `mess`, `মেস`.

**Seeker detection:** any `excludeKeywords` match → `isSeeker = true`.

## 11. Matching and Scoring

`filter/match.ts` pipeline per post:
1. Drop if `isSeeker`.
2. Drop if no `includeKeywords` hit.
3. Apply `strict` rules for configured criteria.
4. If a value is known and outside the configured range/set → drop (area not in the configured areas, price outside budget, bedrooms outside range, tenant type conflicts).
5. Compute score.

`filter/score.ts` (integer, higher is better):
- +40 area matched; +0 if no area configured; −15 if configured but unknown (non-strict)
- +30 price within budget; −10 if unknown (non-strict)
- +20 bedrooms within range; −5 if unknown (non-strict)
- +10 tenant type matched
- +5 per additional include-keyword hit (cap +15)
- +5 if post has ≥1 image
- Recency bonus: +10 if posted ≤24h ago, +5 if ≤72h

Store both matched and unmatched posts in DB (`matched` boolean) so criteria changes can be re-evaluated via `npm run report` without re-scraping.

## 12. Database

SQLite via better-sqlite3, WAL mode, foreign keys on. Schema applied idempotently on startup.

```sql
CREATE TABLE IF NOT EXISTS runs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at    INTEGER NOT NULL,
  finished_at   INTEGER,
  posts_seen    INTEGER NOT NULL DEFAULT 0,
  posts_new     INTEGER NOT NULL DEFAULT 0,
  posts_matched INTEGER NOT NULL DEFAULT 0,
  errors        TEXT
);

CREATE TABLE IF NOT EXISTS posts (
  id            TEXT PRIMARY KEY,
  group_url     TEXT NOT NULL,
  group_name    TEXT NOT NULL,
  author        TEXT,
  permalink     TEXT,
  text          TEXT NOT NULL,
  text_norm     TEXT NOT NULL,
  posted_at     INTEGER,
  date_unknown  INTEGER NOT NULL DEFAULT 0,
  image_count   INTEGER NOT NULL DEFAULT 0,
  price         INTEGER,
  bedrooms      INTEGER,
  areas         TEXT,
  tenant_type   TEXT,
  is_seeker     INTEGER NOT NULL DEFAULT 0,
  matched       INTEGER NOT NULL DEFAULT 0,
  score         INTEGER NOT NULL DEFAULT 0,
  first_seen_run INTEGER NOT NULL REFERENCES runs(id),
  last_seen_run  INTEGER NOT NULL REFERENCES runs(id)
);

CREATE INDEX IF NOT EXISTS idx_posts_posted_at ON posts(posted_at);
CREATE INDEX IF NOT EXISTS idx_posts_matched_score ON posts(matched, score DESC);
CREATE INDEX IF NOT EXISTS idx_posts_first_seen_run ON posts(first_seen_run);
```

Behavior:
- Upsert on `id`; on conflict update `last_seen_run`, `text`, `text_norm`, extracted fields, `matched`, `score`.
- Cross-group duplicates: also dedupe by `sha1(author + normalizedText.slice(0, 300))` — keep the earliest `posted_at`, and list the other groups in the report as "also posted in".
- Repository functions are typed, use prepared statements, and run batch writes inside transactions.

## 13. Report

`report/html.ts` generates `output/report-YYYYMMDD-HHmm.html` and copies it to `output/latest.html`.

Content:
- Header: run time, lookback window, groups scraped, posts seen/new/matched, per-group errors.
- Matches sorted by score desc, then `posted_at` desc.
- Card per post: score badge, `NEW` badge if `first_seen_run` = current run, group name, author, relative + absolute time, extracted price/bedrooms/area/tenant type, first 400 characters of text with an expand control, "Open on Facebook" link (permalink), "also posted in" list.
- Client-side controls (vanilla JS, no dependencies): sort (score / newest / price asc / price desc), filter by group, filter by area, toggle "new only", text search.
- Mobile-first responsive layout, `prefers-color-scheme` aware, semantic HTML, keyboard accessible, sufficient contrast.
- All text HTML-escaped. Permalinks rendered with `rel="noopener noreferrer"`.
- Fully self-contained (inline CSS/JS, no external requests).

`report/csv.ts` writes `output/report-YYYYMMDD-HHmm.csv` with columns: `score,group,author,posted_at,price,bedrooms,areas,tenant_type,permalink,text`. Proper CSV escaping, UTF-8 with BOM (Excel compatibility for Bangla).

## 14. Logging and Run Summary

- pino with pretty output in TTY; also append JSON logs to `data/run.log`.
- Never log post text at info level.
- Final console summary: per-group posts collected, total new, total matched, errors, report path.
- Exit codes: `0` success (including partial group failures), `2` not logged in, `3` checkpoint, `1` unexpected error.

## 15. Behavioral Safeguards

- Sequential navigation only; a single page/tab.
- Randomized delays per §8; no fixed intervals.
- Enforce a hard per-run limit: `groups.length × maxScrollsPerGroup` scroll actions.
- Refuse to start a new scrape if the last completed run finished less than 30 minutes ago, unless `--force` is passed.
- No automated interactions other than navigation, scrolling, hover, and "See more" clicks.

## 16. Testing

vitest unit tests with fixtures in `tests/fixtures/posts.json` (real-world style English, Bangla, and mixed posts):
- `normalize`: Bangla digits, whitespace, zero-width characters.
- `extract`: price variants (`15k`, `১৫,০০০ টাকা`, `ভাড়া ১২০০০/-`), phone-number rejection, advance/service-charge rejection, bedrooms, areas, tenant type, seeker detection.
- `match`/`score`: strict vs non-strict, boundary budget values, penalties.
- `timestamp`: all formats in §8 with a fixed `now`.
- `postId`: permalink variants and the fallback hash.

The scraper and DOM extraction are not unit tested; they are verified manually against the live site.

## 17. Acceptance Criteria

1. `npm run login` persists a session; the next `npm run scrape` runs without any login prompt.
2. `npm run scrape` collects posts from all configured groups for the last `lookbackDays`, stopping per the §8 rules.
3. Re-running does not create duplicate rows; only new posts are marked `NEW` in the report.
4. Seeker posts are excluded; posts matching the criteria appear sorted by score.
5. Bangla digits in prices are parsed correctly.
6. A failure in one group does not abort the run.
7. A checkpoint or logout aborts the run with the correct exit code and message.
8. The report opens automatically, works offline, and is usable on mobile.
9. All unit tests pass; `tsc --noEmit` and lint are clean.

## 18. Known Risks

- Facebook's DOM changes frequently. Keep all selectors in one module (`extractPost.ts` and `groupScraper.ts`) as named constants to ease maintenance.
- Automating a personal account violates Facebook's Terms of Service and may trigger a checkpoint or restriction. The safeguards in §7, §8, and §15 reduce, but do not eliminate, this risk.
- Selector strategy for permalink and timestamp extraction must be validated against the live DOM during implementation; do not assume the selectors listed here are final.

## 19. Amendments (v1.1)

These amendments take precedence over the sections above wherever the two conflict.

**Authentication options (§5, §7).** These replace "never reads or stores credentials":
- A. Manual login via `npm run login` (default).
- B. Optional `FB_EMAIL` / `FB_PASSWORD` in a local, gitignored `.env`. `login` types them into the form; `scrape` uses them to sign in again if the session has expired, then waits up to 3 minutes for the user to complete 2FA in the window. Credentials are never logged or written anywhere else.
- C. `npm run import-cookies -- <file>` imports a Cookie-Editor/EditThisCookie JSON export, which must contain `c_user` and `xs`, into the persistent profile.

**Group management.** `npm run groups -- list | add <url...> [--name] | remove <url|name>` edits `config.json`. Group URLs are normalized to `https://www.facebook.com/groups/<id>` (m./web. hosts and query strings are accepted).

**Criteria additions (§6).**
- `gender: "male" | "female" | null`: drop posts restricted to the other gender.
- `features: { required: FeatureName[], preferred: FeatureName[] }` with `FeatureName = attachedBath | balcony`.
- `excludeListingTypes: ("room"|"sublet"|"seat"|"flat")[]`: drop posts whose detected types all fall in this list.
- The default `config.example.json` targets a bachelor looking for 1 room with an attached bath (balcony preferred) around Farmgate / Rajabazar / Panthapath and neighbouring areas.
- `excludeKeywords` no longer contains `wanted` or `প্রয়োজন`, because "bachelor wanted" and "ব্যাচেলর প্রয়োজন" are offers, not seekers.

**Extraction additions (§10).**
- Features: attached bath (`attached bath/toilet/washroom`, `with bath`, `এটাচ/অ্যাটাচ/সংযুক্ত বাথ/টয়লেট`, …), with negatives `common/shared bath` and `কমন বাথ`. Balcony (`balcony`, `বারান্দা`, `বেলকনি`, …), with negatives `no balcony` and `বারান্দা নেই`.
- Listing type: seat (`seat`, `সিট`), sublet, room, flat.
- Tenant: negation handling (`no bachelor`, `ব্যাচেলর … দেওয়া হবে না`, `only family`) and gender markers (`female only`, `ছাত্রী`, `ছাত্র`, …).
- Rooms: `single room`, `সিঙ্গেল/একটি রুম`, `১টি রুম`. For sublet and room posts, the smallest count mentioned is used.
- Areas: a built-in list of other Dhaka areas. A post that mentions only non-configured areas is dropped rather than kept as "unknown".
- Price: Bangla `হাজার` is treated as ×1000. Bare years (2015–2035) are ignored unless a currency marker is adjacent.

**Scoring additions (§11).** +15 for each required feature that is present, −5 for each that is unknown (non-strict), and +5 for each preferred feature present. A required feature that is explicitly absent drops the post.

**Schema additions (§12).** `posts` gains `content_hash`, `raw_timestamp`, `genders`, `listing_types`, `attached_bath`, `balcony` and `drop_reason`. `runs` gains `lookback_days` and `groups_json`, which holds per-group results for the report header.

## 20. Amendment (v1.2): Local web interface

This amendment reverses the "No web server" non-goal for a **local-only** UI:
- `npm run ui [-- --port <n>] [--no-open]` starts a `node:http` server bound to `127.0.0.1` (default port 4317) and opens a step-by-step wizard: Login → Groups → Areas → Requirements → Review → Results.
- Credentials are never entered in the UI. The Login step opens the headed Playwright window (filling `.env` credentials when present) and detects completion automatically.
- Config edits are validated with the same zod schema and saved to `config.json`.
- Scrapes run through the same `runScrape()` used by the CLI, with live progress and logs over Server-Sent Events, plus a cooperative **Stop**. The finished report is embedded in the page, with a CSV download.
- Security: the Host header must be `127.0.0.1:<port>` or `localhost:<port>` (DNS-rebinding protection). POSTs require a same-origin `Origin` header and a JSON content type (CSRF protection). Only one browser job (login or scrape) runs at a time.

## 21. Amendment (v1.3): Bangla coverage and full post visibility

**Bangla and Banglish parsing (§9–§10).**
- `normalizeText` also folds Bangla spelling variation for matching: it drops chandrabindu (ঁ) and hasanta (্), and maps long vowels to short ones (ী→ি, ূ→ু, ঈ→ই, ঊ→উ). Keywords and regexes are folded the same way. The original text is always the one displayed.
- Price: Bangla number words with হাজার (`সাড়ে ছয় হাজার` = 6500, `দেড়`, `আড়াই`, 1–30), `x হাজার yyy`, the rent markers `/=`, `bhara` and `vara`, and the `hajar`/`hazar` multipliers.
- Rooms: Banglish counts (`1ta`, `ekta`, `duita` …) and counts written after the noun (`রুম ১টি`, `bedroom: 2`).
- Features, tenant and seekers: Banglish and variant spellings (`atach`, `এ্যাটাস্ট`, `লাগোয়া`, `belkoni`, `baranda nai`, `বেচেলর`, `লেডিস`, `জেন্টস`). Seeker phrases such as `রুম/বাসা/সিট প্রয়োজন`, `room lagbe` and `basa khujchi` are flagged, but `ব্যাচেলর প্রয়োজন` is still treated as an offer.

**Full visibility (§11, §13).**
- Drop reasons are stored as plain-English sentences (e.g. "Rent ৳22,000 is outside your budget (৳3,000–৳12,000)").
- The HTML report includes every collected post in the window, with **Matches / Filtered out / All collected** views. Filtered cards show their reason. Cross-group dedupe applies to all posts.
- The CSV includes all posts, with leading `status` (match / filtered out) and `reason` columns.
