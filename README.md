# To-Let Aggregator

> New here? Run `npm run ui` for the step-by-step web interface, and read [HOW_TO_USE.md](HOW_TO_USE.md).

Collects to-let posts from your Facebook groups, filters them by your criteria, and opens a report.
It is read-only and runs only on your machine, in a real Chromium window that uses your own Facebook session.

## 1. Install (once)

```bash
npm install
npx playwright install chromium
```

## Web interface

```bash
npm run ui    # opens http://127.0.0.1:4317 — login → groups → areas → requirements → search → results
```

The rest of this README covers the same features as terminal commands.

## 2. Log in to Facebook (pick one)

| Option | How | Notes |
|---|---|---|
| **A. Manual (recommended)** | `npm run login` | A browser opens. Log in yourself (including 2FA), then press Enter in the terminal. |
| **B. Email/password in `.env`** | `cp .env.example .env`, fill in `FB_EMAIL` / `FB_PASSWORD`, then `npm run login` | The tool types them into the login form; you still approve 2FA in the window. If the session expires later, `scrape` signs in again with them and waits up to 3 minutes for your 2FA. |
| **C. Import cookies** | Export facebook.com cookies as JSON with a browser extension such as Cookie-Editor, then `npm run import-cookies -- ./cookies.json` | The file must contain `c_user` and `xs`. Delete it afterwards. |

The session is saved in `./profile/` and reused by every run. `.env`, `profile/` and `cookies*.json` are gitignored.
Set Facebook's language to **English (US)**, because timestamp parsing depends on it.

## 3. Add your groups

You must be a member of each group.

```bash
npm run groups -- add https://www.facebook.com/groups/XXXX https://www.facebook.com/groups/YYYY
npm run groups -- add https://www.facebook.com/groups/ZZZZ --name "Farmgate To-Let"
npm run groups -- list
npm run groups -- remove https://www.facebook.com/groups/XXXX
```

You can also edit the `groups` array in `config.json` directly. The file is created from `config.example.json` the first time you run a command.

## 4. Set your criteria (`config.json` → `criteria`)

| Key | Meaning | Default in example |
|---|---|---|
| `areas` | Canonical area name → aliases (English and Bangla spellings). A post whose only area is outside this list (e.g. Mirpur) is dropped. | Farmgate, Rajabazar, Panthapath and the areas around them |
| `budget` | Monthly rent range (BDT) | 3,000–12,000 |
| `bedrooms` | Rooms on offer | exactly 1 |
| `tenantType` | `bachelor` / `family`. Family-only and "no bachelor" posts are dropped. | `["bachelor"]` |
| `gender` | `"male"` / `"female"` / `null`. Set it to drop posts restricted to the other gender. | `null` |
| `features.required` | Must not be explicitly absent ("common bath" drops the post). Unknown means a score penalty. | `["attachedBath"]` |
| `features.preferred` | Score bonus when mentioned | `["balcony"]` |
| `excludeListingTypes` | Drop posts that are only this type | `["seat"]` (mess seats) |
| `strict` | `true` drops posts that don't state any configured value | `false` |

After you change criteria, run `npm run report` to re-filter stored posts without scraping again.

## 5. Run

```bash
npm run scrape                       # scrape all groups → filter → open report
npm run scrape -- --days 3           # shorter lookback window
npm run scrape -- --group <url>      # a single group
npm run scrape -- --no-open --max-posts 50
npm run report -- --all              # rebuild the report from the DB
npm test && npm run typecheck && npm run lint
```

Reports are written to `output/` (`latest.html` plus timestamped HTML and CSV files). Runs at least 30 minutes apart; use `--force` to override.

Exit codes: `0` ok, `1` error, `2` not logged in, `3` Facebook checkpoint. On a checkpoint, stop and resolve it by hand.

> Automating a personal account is against Facebook's Terms and can trigger checkpoints. Keep it to 1–2 runs a day.
