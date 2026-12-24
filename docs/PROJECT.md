# TeamBalance — project brief & decision log

> Read this first when you (or an AI assistant) come back to the project. Keep it up to date when something changes.
> Details of the balancing math: [OPTIMIZER.md](OPTIMIZER.md). How to run / file layout: [../README.md](../README.md).

## 1. What we are building and why

A small web app for organising a weekly **soccer game** (Hebrew-speaking group, attendance is posted as a WhatsApp list).
The organiser keeps a permanent list of players with scores, pastes the day's attendance list, and the app splits
the people who show up into **balanced teams** (3 teams × 6 by default; fewer players is fine, e.g. 16 → 6/5/5), lets
the organiser tweak the teams by hand, and produces a text to paste back to WhatsApp.

Typical flow:

1. **Players tab** – maintain permanent players (scores 1–10, key-player flag) and goalkeepers.
2. **Teams tab → Create teams** – paste the WhatsApp list ("רשימה עדכנית" …). The app parses it, shows who is recognised,
   who is a temporary guest, and lets you fix typos / give one-time scores to unknown names.
3. The **optimizer** builds teams (balanced stat averages, key players spread, equal sizes).
4. Edit: drag/click to swap or move players; **Re-balance** for another equally good split.
5. **Copy for WhatsApp** → message like `קבוצה 1 🟨 1.ארצי 2.חשאי …` (no ⭐ / labels in the copied text).

## 2. Tech & storage

- Python 3 stdlib only (`server.py`, `http.server`), static front end in vanilla HTML/CSS/JS (`static/`). No build step.
- **CSV is the database**: `data/players.csv`, `data/settings.csv`. Writes are atomic (temp file → fsync → rename), guarded by a
  cross-process file lock (`data/.lock`), and the client sends the version it saw (409 if stale) so parallel edits can't
  silently overwrite each other. The server re-reads the CSV on every request.
- Browser `localStorage` keeps UI state only: current tab, last pasted text, current teams/guests (`teambalance.*`).
- Restart is needed after changing `server.py`/`listparse.py` (the page warns and stops saving if the server is an older version); for `static/` files a page refresh is enough.

### Data model (`data/players.csv`)

`id,name,role,gk_goalkeeping,gk_foot,attack,defense,physicality,selfishness,key_player,position`

- `role` = `player` | `goalkeeper`. Goalkeeper-only stats have the `gk_` prefix. Blank = unset (never stored as 0).
- Scores 1–10. `key_player` is a boolean. `position` = `all` (default, plays everywhere) | `attack` (attack only) | `defense` (defense only);
  blank or unknown values read as `all`. All existing players were set to `all` when the column was added. **No "passing" stat** (removed on request).
- `selfishness` is a *negative* trait (shown in red).
- **There is no overall score per player.** Everything is shown and balanced per stat. (Removed on request: "it means nothing".)
- **Temporary players** (guests, and unrecognized names played one-off) have the same four stats for today. They **start at attack 6,
  defense 6, physicality 6, selfishness 1** and can be changed: in the create dialog (stat bars + "Reset to defaults"), or any time afterwards
  by **clicking the stat chips** next to the guest in the Teams tab (small dialog; the team averages update live). Never written to the CSV.
  Sessions saved by older versions are upgraded on load (an old single overall becomes attack/defense/physicality, missing values get the defaults).
  (A new name explicitly ticked "Also add to Players list" is added without scores.)
- `data/settings.csv`: `num_teams`, `team_size`.

## 3. List parsing rules (summary)

Implemented in `listparse.py`, shared by the server and the import tool; the full rules are in
`.cursor/rules/import-players.mdc` (always loaded for AI assistants).

- Only numbered lines under the header **רשימה עדכנית** (any markdown wrapping) are names; the list ends at the next headline.
- Keep the Hebrew name only; strip numbers, `?`, notes in parentheses and **גופיות**; skip free slots (`פנוי`).
- Names containing **חבר** are **temporary guests**: never stored in the CSV; they get default stats for today (6/6/6, selfishness 1) that can be edited in the UI.
- Aliases in `ALIASES` (e.g. "ניר הרגיל" = "ניר"). Unknown names can be corrected to a known player (typos).
- Importing into the permanent list: `python3 tools/import_players.py` (add-only unless `--replace`; `--dry-run` to preview).

## 4. UI behaviour worth remembering

- Teams colors in order: Yellow, Blue, Red, Black, White (3 teams → yellow/blue/red).
- Each person in the teams view is marked **in list** (permanent) or **temp** (guest); key players have ⭐ — only in the UI.
- Dragging onto a person in a **full** team replaces (swaps) them; onto a team with room, the person joins it.
- **Each person in the teams table** shows tiny chips next to the name: ⚔️ attack · 🛡️ defense · 💪 physicality · 🙋 selfishness, coloured
  by the score (selfishness in red); a missing score shows "–". Guests' chips are clickable (edit stats).
- **Position**: Players tab cards have an *All · ⚔️ Attack only · 🛡️ Defense only* picker next to the key-player star (guests get it in the
  create dialog and in their stats popup). In the teams table attack-only players show an orange **ATT** tag and defense-only a blue **DEF** tag;
  when any are playing, each team header gets an *ATT/DEF* count column and the legend shows the totals.
- Each team header shows the **averages** (ATK DEF PHY SELF) and the key-player count — never totals, so a team of 5 compares fairly with a team of 6.
- **Scoreboard** (above the teams): only the **match level** — the average of (attack + defense + physicality)/3 over everybody playing (1–10) with a
  label (<3.5 Relaxed kickabout, <5 Casual, <6.5 Competitive, <8 High-level, else Elite) and a colour meter. This rating is used *only* here, never
  for balancing. Next to it **Match level (max)** (yellow): take each player's *best* score among attack/defense/physicality, then average
  those over everybody playing (always ≥ the normal level; shows how strong the players' strengths are, `TeamOptimizer.peak`, display only). Then four tiles show the **average of each stat** (ATK DEF PHY SELF, selfishness in red) over everybody playing (only set
  scores count, so a missing player never skews them). On the right an *evenness* badge from the biggest gap between two teams' averages in any stat (<0.7 very even, <1.2 fairly even, else
  uneven). People without stats are not counted (a warning says how many). It updates live when you edit the teams.
- **Phones / web app**: under 640px wide the layout becomes one column; scoreboard levels side by side and the 4 stat tiles in one row;
  Re-balance + Copy become a bar fixed to the bottom (safe-area aware); team rows are taller and hide the "in list" pill (only "temp" shows);
  player cards put name + delete on top, then key player + position; dialogs are bottom sheets with sticky buttons; all inputs are 16px
  (no iPhone zoom). On touch screens the hint says *tap a player, then tap another* (drag & drop doesn't work on phones).
  Installable: `manifest.webmanifest`, icons (`static/icons/`, ⚽ on navy, incl. maskable + apple-touch), iOS meta tags, `sw.js`
  (network first; caches only the app files, never `/api/`). `HOST=0.0.0.0 python3 server.py` makes it reachable from a phone on the same Wi-Fi.
- **Player search** (top of the Players tab): filters the player and goalkeeper cards by name *while typing* (substring, ignores case, extra
  spaces and Hebrew vowel marks). Shows "N matches", the column counts become "shown / total", and a "No one matches" note appears in an empty
  column. `/` focuses it, Esc or ✕ clears it, Enter scrolls to the first match. Cards are only hidden, not rebuilt, so edits in progress
  are kept; adding a player clears the search so the new card is visible.
- **Names are unique** (trimmed, case-insensitive, players and goalkeepers together): typing a name that already exists on a card turns the
  field red with a message ("A player named … already exists"); the field stays editable and that name is **not saved** until it is changed
  (the last valid name is kept). The server also rejects a save with a duplicate name (HTTP 400), so the CSV can never get one.
- **Player card** (Players tab): header = initial avatar (colour from the name; gold ring for key players) + the name in large bold
  (click to rename) with a subtitle ("Player · ⭐ Key player · Attack only") + delete icon; then a grey settings band with **Key player** and
  **Position** as separate labelled groups (stacked on phones); then **Stats**: label | 10-segment bar | value in a coloured badge.
- Players tab: rating bars 1–10 per stat (selfishness is the same size as the others, only in red), key-player toggle, delete asks for confirmation. No "make goalkeeper/player" buttons
  (roles don't change).
- Settings (teams count, team size) are saved to `data/settings.csv`.
- **Layout of the Teams tab**: only *Settings* in the top bar; a big main **✨ Create teams** button right under it; the scoreboard; then
  the team cards, and to the **right of the cards, vertically centred**, a small white panel with two stacked buttons: the soft-indigo **Re-balance**
  (icon spins on hover) and the green **Copy for WhatsApp** (turns "Copied!" for 2 s, red "Couldn't copy" on failure). Re-balance always gives a *different* split than the one shown
  (almost as good; see OPTIMIZER.md).

## 5. Team balancing (summary — see OPTIMIZER.md)

`cost = stat balance of the team AVERAGES (attack, defense, physicality, selfishness) + 1000 × key-player spread + 500 × attack-only/defense-only spread + 100 × team size`,
minimised by multi-seed local search (moves + swaps) with iterated shaking. Only averages are compared (a missing player does not matter).
Defaults live in `TeamOptimizer.DEFAULTS` in `static/optimizer.js`.

## 6. Testing

- `node tests/optimizer.test.js` (or the `jsc` command in the README) — optimizer unit tests (key spread in 200+ scenarios, attack-only/defense-only spread in 96 scenarios,
  brute-force optimum on small cases, averages-only / 17-player checks, Re-balance variety, edge cases, speed).
- UI checks were done with headless Chrome against a **temporary copy** of the project (never against the real `data/`).
- Gotchas: OneDrive may modify files ("changed on disk") — re-read before editing; the real server runs on port 8000.

## 7. Decision log (newest last)

| Decision | Why |
| --- | --- |
| CSV storage, atomic + locked writes | simple, human-editable, safe with concurrent requests |
| Goalkeepers are not assigned to teams | they are kept separately; teams are outfield players only |
| Temporary guests ("חבר …") never saved | they are friends of players, not permanent |
| Typos → map to existing player; unknown → one-time scores | no CSV pollution |
| Key player ⭐ and in-list/temp labels only in UI | WhatsApp text stays clean |
| Dropped the `passing` stat | not needed |
| Optimizer instead of random split | balance every stat; key players must be spread (weight 1000 ≈ hard rule) |
| Removed the "balance summary" row under the legend | user didn't want it (per-team stats stay) |
| Create teams = big main button; Re-balance + Copy next to the results; Re-balance excludes the current split (picks another within 0.05 cost) | the main action should be obvious, result actions belong to the result, and Re-balance must visibly change something |
| Only team **averages** are compared (never totals) | a missing player (17 instead of 18) must not unbalance the teams |
| **Dropped the overall score** per player and the "uniformity" cost term; the optimizer balances only the 4 stats; stats shown as tiny icon chips next to each name | the overall "means nothing"; stats are what matters and chips are space-efficient (supersedes the earlier overall/uniformity/scoreboard-totals ideas) |
| Temporary players get default stats 6/6/6 and selfishness 1, editable (create dialog + click chips later) | the optimizer needs stats for everybody; sensible neutral defaults |
| Scoreboard shows only the **match level** (average of attack/defense/physicality) + evenness badge | to anticipate how good the game will be; the only place a combined rating is used |
| Per-player **position** (all / attack only / defense only); attack-only and defense-only players are spread evenly like key players (weight 500, below key players' 1000) | some players only attack or only defend; a team must not get all of them |
| Duplicate player names are blocked (message on the card, not saved; server check too) | permanent names must be unique (the list parser matches people by name) |
| Page ↔ server **API version check** (`API_VERSION` in `server.py` and `app.js`, now 3): if they differ the page shows "Server is out of date — restart it" and never saves; the server answers 426 to a save from another version. Bump both whenever player fields change | an old, still-running server silently dropped the new `position` field and wiped the attack/defense-only choices |
| Mobile layout + installable web app (manifest, icons, service worker, `HOST` option) | the app is used from the phone during the week / at the pitch |
| UI theme: neutral slate surfaces, one deep-teal accent (`--primary` #0f766e), navy scoreboard; team cards are white with the team colour as a 4px top bar + dot (instead of a fully coloured header); all colours are CSS variables in `:root` of `style.css` | a calmer, more professional look; team colours stay recognisable without dominating the page |
| **Docker deployment**: a single `app` container (`server.py`, non-root, data in volume `/data` via `TEAMBALANCE_DATA_DIR`, seeded once from the repo's `data/`, `/api/health`, clean SIGTERM), published on port 80; no reverse proxy, no `.env`. Guide: `docs/DEPLOY.md` | as simple as possible to run on a VM: `docker compose up -d --build` and open the IP (a Caddy/HTTPS setup was tried and dropped as too complicated) |
| **Built-in login** (one shared account, default nbz / nbz8080, env `TEAMBALANCE_USER` / `TEAMBALANCE_PASSWORD`): login page, HMAC-signed `tb_session` cookie (1 year, key derived from the credentials), everything except the login page, manifest, icons, `sw.js` and `/api/health` needs it; API answers 401, pages redirect to `/login`; Log out button in the top bar | the app is reachable from the internet and anyone could otherwise edit the players |

## 8. Backlog / ideas

- UI for optimizer weights (per-stat).
- Lock players to a team before re-balancing; "must / must not play together" pairs.
- History of past games.
- Use goalkeepers in the teams view (currently ignored on purpose).
