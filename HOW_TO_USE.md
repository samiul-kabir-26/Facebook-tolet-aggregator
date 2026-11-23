# How to Use the To-Let Aggregator

This guide takes you from a fresh download to a report of matching rooms. The tool only reads Facebook: it never posts, comments, reacts or sends messages.

---

## Step 0: What you need

- **Node.js 20 or newer.** Check with `node -v`. Download it from https://nodejs.org if needed.
- **A Facebook account** that is a **member** of the to-let groups you want to search.
- **Facebook set to English (US).** On Facebook, go to *Settings & privacy → Language → Facebook language → English (US)*. The tool reads dates like "2h" or "Yesterday at 3:45 PM", which only works in English.

---

## Step 1: Install (one time)

Open a terminal in the project folder and run:

```bash
npm install
npx playwright install chromium
```

The second command downloads the browser the tool controls, which is about 150 MB.

---

## Step 2: Log in to Facebook (one time, or whenever the session expires)

Choose **one** option.

### Option A: Log in yourself (recommended)

```bash
npm run login
```

1. A Chromium window opens on facebook.com.
2. Log in as usual, including any 2FA code or approval on your phone.
3. When you can see your News Feed, go back to the terminal and press **Enter**. Closing the browser window also works.

You should see: `Logged in. Session saved in ./profile`.

### Option B: Let the tool type your email and password

1. Copy the example file:
   ```bash
   cp .env.example .env
   ```
2. Open `.env` and fill in:
   ```
   FB_EMAIL=your-email-or-phone
   FB_PASSWORD=your-password
   ```
3. Run `npm run login`. The tool types them in for you. Approve 2FA in the window if asked, then press Enter.

`.env` stays on your computer. It is gitignored and never logged. With this option, if your session expires later, `npm run scrape` logs in again by itself and gives you 3 minutes to approve 2FA.

### Option C: Import cookies from your normal browser

1. In Chrome or Firefox, while logged in to Facebook, install the **Cookie-Editor** extension.
2. Open facebook.com, click Cookie-Editor, then **Export → JSON**, and save the result as `cookies.json` in the project folder.
3. Run:
   ```bash
   npm run import-cookies -- cookies.json
   ```
4. **Delete `cookies.json`** afterwards, because it gives access to your account.

---

## Step 3: Add your Facebook groups

Copy the group link from your browser's address bar, for example `https://www.facebook.com/groups/123456789` or `https://www.facebook.com/groups/dhakatolet`.

```bash
# Add one or more groups at once
npm run groups -- add https://www.facebook.com/groups/123456789 https://www.facebook.com/groups/dhakatolet

# Add one group with a friendly name
npm run groups -- add https://www.facebook.com/groups/123456789 --name "Farmgate To-Let"

# See what's configured
npm run groups -- list

# Remove a group (by link or by name)
npm run groups -- remove "Farmgate To-Let"
```

Links from the mobile site (`m.facebook.com`) or with `?ref=share` at the end work too; the tool cleans them up.

> Note the `--` after `npm run groups`. It passes the rest of the command to the tool.

---

## Step 4: Set what you're looking for

Open `config.json` in any text editor. It is created automatically the first time you run a command. The `criteria` section is preset for:

> **Bachelor · 1 room · attached bath (required) · balcony (preferred) · around Farmgate / Rajabazar / Panthapath**

Things you'll most likely want to change:

### Budget (monthly rent in Taka)
```json
"budget": { "min": 3000, "max": 12000 }
```

### Areas
Each area has a name and a list of spellings (English and Bangla) to look for in posts:
```json
"areas": {
  "Farmgate":   ["farmgate", "farm gate", "ফার্মগেট"],
  "Rajabazar":  ["rajabazar", "raja bazar", "west rajabazar", "রাজাবাজার"],
  "Panthapath": ["panthapath", "panthopath", "পান্থপথ"]
}
```
- To add an area, add a new line in the same format.
- To remove one, delete its line, and make sure no comma is left after the last item.
- If a post mentions **only** an area outside your list (e.g. Mirpur), it is hidden.

### Number of rooms
```json
"bedrooms": { "min": 1, "max": 1 }
```

### Who you are
```json
"tenantType": ["bachelor"],
"gender": null
```
- Posts that say *family only* or *no bachelor* (ব্যাচেলর ভাড়া দেওয়া হবে না) are hidden.
- Set `"gender": "male"` to hide *female only* / ছাত্রী posts, or `"female"` for the opposite. Keep `null` to show both.

### Attached bath and balcony
```json
"features": {
  "required": ["attachedBath"],
  "preferred": ["balcony"]
}
```
- **required**: posts that say *common bath* (কমন বাথ) are hidden. Posts that don't mention the bath are still shown, but ranked lower.
- **preferred**: posts that mention a balcony get a higher score.
- To make the balcony required too: `"required": ["attachedBath", "balcony"]`.

### Mess seats
```json
"excludeListingTypes": ["seat"]
```
This hides posts that only offer a seat in a mess. Use `[]` to show them.

### Strict mode
```json
"strict": false
```
- `false` (default): posts missing information, such as no price, are shown lower in the list.
- `true`: posts missing **any** of your criteria are hidden. This gives fewer but more certain results.

### How far back and how much to scrape
```json
"lookbackDays": 7,
"scrape": { "maxPostsPerGroup": 150, "maxScrollsPerGroup": 60 }
```

> **Changed your criteria?** Run `npm run report`. It re-filters the posts already saved, without opening Facebook again.

---

## Step 5: Run it

```bash
npm run scrape
```

What happens:
1. A browser window opens. **Don't close it or click inside it** while it works.
2. For each group, the tool opens the group with *New posts* sorting and scrolls slowly, reading each post. It pauses 20–60 seconds between groups so the activity looks human.
3. It stops scrolling a group once it reaches posts older than `lookbackDays`.
4. The browser closes, a summary prints in the terminal, and the report opens in your default browser.

A full run takes a few minutes per group.

### Useful variations
```bash
npm run scrape -- --days 2                 # only the last 2 days
npm run scrape -- --group <group link>     # just one group
npm run scrape -- --max-posts 30           # quick test run
npm run scrape -- --no-open                # don't open the report automatically
npm run scrape -- --force                  # run again within 30 minutes (use sparingly)
```

**First time?** Try a small test first:
```bash
npm run scrape -- --group <one group link> --max-posts 20
```

---

## Step 6: Read the report

The report is `output/latest.html`. Each run also saves a timestamped copy plus a **CSV** file (`output/report-YYYYMMDD-HHmm.csv`) that opens in Excel or Google Sheets with Bangla text intact.

Each card shows:
- **Score (blue badge):** higher means a better match.
- **NEW:** first seen in the latest run.
- Rent, rooms, area, tenant type, attached bath ✓/✗, balcony, photo count.
- The post text. Click **Show full post** for long posts.
- **Open on Facebook ↗**, which goes to the original post so you can contact the poster.
- **Also posted in**: the same ad found in other groups is shown once.

At the top you can:
- **Search** any word (e.g. `balcony`, `রাজাবাজার`, `attached`).
- **Sort** by best match, newest, or price.
- **Filter** by group or area, or tick **New only**.

The report works offline and on your phone. Copy `output/latest.html` to your phone and open it there.

### Other report commands
```bash
npm run report                 # rebuild for the last `lookbackDays` days
npm run report -- --days 3     # last 3 days
npm run report -- --all        # everything ever collected
```

---

## Daily routine

```bash
npm run scrape
```
Once or twice a day is enough. Runs must be at least 30 minutes apart.

---

## Troubleshooting

| You see | What to do |
|---|---|
| `Not logged in to Facebook. Run "npm run login" first.` (exit code 2) | Your session expired. Run `npm run login` again. |
| `Facebook is showing a security checkpoint` (exit code 3) | **Stop.** Open Facebook in your normal browser or with `npm run login`, complete the check, and wait several hours before scraping again. |
| `Last run finished less than 30 minutes ago` | Wait, or add `--force`. |
| `No groups configured` | Add groups (Step 3). |
| `Invalid config.json: …` | The message names the broken field. A common cause is a missing or extra comma. Compare with `config.example.json`. |
| A group shows `No feed found. Are you a member of this group…` | Join the group on Facebook (and wait for approval), or check the link. |
| `Facebook UI language is not English` warning | Switch Facebook to English (US) (Step 0). |
| Posts show "date unknown" or have no Facebook link | Facebook may have changed its page layout. Share `data/run.log` with whoever maintains the tool. |
| Report is empty | Try `npm run report -- --all`, widen your budget or areas, or set `"strict": false`. |
| A good post was hidden | Check its wording. For example, a post that never says "attached" but says "common bath" is hidden on purpose. Adjust `config.json` and run `npm run report`. |

For more detail, run with debug logs:
```bash
LOG_LEVEL=debug npm run scrape -- --group <link> --max-posts 10
```
Full logs are always saved to `data/run.log`.

---

## Where things are stored

| Path | What | Safe to delete? |
|---|---|---|
| `profile/` | Your Facebook login session | Yes, but you'll need to log in again |
| `.env` | Your optional email and password | Yes |
| `config.json` | Your groups and criteria | Yes; it is recreated from the example |
| `data/tolet.db` | All collected posts | Yes; it starts fresh, and every post shows as NEW again |
| `data/run.log` | Logs | Yes |
| `output/` | Reports | Yes |

None of these are uploaded to git.

---

## Be careful

- Automating a personal Facebook account is against Facebook's Terms of Service and can lead to security checks or restrictions. The tool scrolls slowly, uses one tab, and stops on any checkpoint, but the risk isn't zero.
- Keep it to **1–2 runs per day**, and don't raise the scroll or post limits a lot.
- Never share your `.env`, `cookies.json` or `profile/` folder with anyone.
