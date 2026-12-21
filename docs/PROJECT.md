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
3. The **optimizer** builds teams (balanced stats, key players spread, equal shape, equal sizes).
4. Edit: drag/click to swap or move players; **Re-balance** for another equally good split.
5. **Copy for WhatsApp** → message like `קבוצה 1 🟨 1.ארצי 2.חשאי …` (no ⭐ / labels in the copied text).

## 2. Tech & storage

- Python 3 stdlib only (`server.py`, `http.server`), static front end in vanilla HTML/CSS/JS (`static/`). No build step.
- **CSV is the database**: `data/players.csv`, `data/settings.csv`. Writes are atomic (temp file → fsync → rename), guarded by a
  cross-process file lock (`data/.lock`), and the client sends the version it saw (409 if stale) so parallel edits can't
  silently overwrite each other. The server re-reads the CSV on every request.
- Browser `localStorage` keeps UI state only: current tab, last pasted text, current teams/guests (`teambalance.*`).
- Restart is needed after changing `server.py`/`listparse.py`; for `static/` files a page refresh is enough.

### Data model (`data/players.csv`)

`id,name,role,gk_goalkeeping,gk_foot,attack,defense,physicality,selfishness,key_player`

- `role` = `player` | `goalkeeper`. Goalkeeper-only stats have the `gk_` prefix. Blank = unset (never stored as 0).
- Scores 1–10. `key_player` is a boolean. **No "passing" stat** (removed on request).
- `selfishness` is a *negative* trait (shown in red).
- **overall** (computed, not stored) = mean of the attack / defense / physicality scores that are set.
  Shown as a coloured badge next to every person (teams view and Players tab; "–" = no score yet).
- **Temporary players** (guests, and unrecognized names played one-off) have **one overall score** for today — no categories.
  It is **never empty**: the default is the **average overall of the players in the list**, and it can be changed
  (click the bar, or type a number such as 6.5 — decimals allowed; "Reset to average" restores the default; clicking the same
  bar segment again also resets). Edit it in the create dialog, or **any time afterwards by clicking the score badge** next to the
  guest in the Teams tab (opens a small dialog; teams, totals and the scoreboard update live). Never written to the CSV.
  Sessions saved by older versions are normalised on load (categories -> their overall; nothing -> the average).
  (A new name explicitly ticked "Also add to Players list" is added without scores.)
- For balancing, a guest counts as their overall in attack, defense and physicality; selfishness stays unset (= average).
- `data/settings.csv`: `num_teams`, `team_size`.

## 3. List parsing rules (summary)

Implemented in `listparse.py`, shared by the server and the import tool; the full rules are in
`.cursor/rules/import-players.mdc` (always loaded for AI assistants).

- Only numbered lines under the header **רשימה עדכנית** (any markdown wrapping) are names; the list ends at the next headline.
- Keep the Hebrew name only; strip numbers, `?`, notes in parentheses and **גופיות**; skip free slots (`פנוי`).
- Names containing **חבר** are **temporary guests**: never stored in the CSV; they can get one-time scores in the UI.
- Aliases in `ALIASES` (e.g. "ניר הרגיל" = "ניר"). Unknown names can be corrected to a known player (typos).
- Importing into the permanent list: `python3 tools/import_players.py` (add-only unless `--replace`; `--dry-run` to preview).

## 4. UI behaviour worth remembering

- Teams colors in order: Yellow, Blue, Red, Black, White (3 teams → yellow/blue/red).
- Each person in the teams view is marked **in list** (permanent) or **temp** (guest); key players have ⭐ — only in the UI.
- Dragging onto a person in a **full** team replaces (swaps) them; onto a team with room, the person joins it.
- **Scoreboard** (big, above the teams): *team total* = sum of the players' overall scores, shown per team in the team colour;
  *match level* = average overall of everybody playing (1–10) with a label — <3.5 Relaxed kickabout, <5 Casual, <6.5 Competitive,
  <8 High-level, else Elite — and a colour meter; plus an *evenness* badge from the gap between the best and worst team average
  (<0.3 Very even, <0.7 Fairly even, else Uneven). People without a score are not counted (a warning says how many).
  It updates live when you edit the teams.
- Each team header shows averages (ATK DEF PHY SELF), key count, overall and spread; each person shows their own overall badge.
- Players tab: rating bars 1–10 per stat, key-player toggle, delete asks for confirmation. No "make goalkeeper/player" buttons
  (roles don't change).
- Settings (teams count, team size) are saved to `data/settings.csv`.
- **Layout of the Teams tab**: only *Settings* in the top bar; a big main **✨ Create teams** button right under it; the scoreboard; then
  **🔀 Re-balance** and **📋 Copy for WhatsApp** in a row directly above the teams. Re-balance always gives a *different* split than the one shown
  (almost as good; see OPTIMIZER.md).

## 5. Team balancing (summary — see OPTIMIZER.md)

`cost = stat balance (attack, defense, physicality, selfishness) + 0.2 × uniformity of overall within teams
+ 1000 × key-player spread + 100 × team size`, minimised by multi-seed local search (moves + swaps) with iterated shaking.
Defaults live in `TeamOptimizer.DEFAULTS` in `static/optimizer.js`.

## 6. Testing

- `node tests/optimizer.test.js` (or the `jsc` command in the README) — optimizer unit tests (key spread in 200+ scenarios,
  brute-force optimum on small cases, uniformity example from the brief, edge cases, speed).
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
| Added **overall** = mean(attack, defense, physicality) and a **uniformity** cost (SD of overall inside each team, compared between teams, weight 0.2) | equal totals can hide different distributions, e.g. 4,4,4,4,4 vs 2,2,6,6,4 |
| Overall badge next to every player; temporary players have ONE overall score that is never empty: default = average overall of the players, editable (bar / number / reset) in the create dialog and later by clicking the badge in the Teams tab | the optimizer needs a strength for everybody; guests are friends, so a single number is enough, and a sensible default avoids blocking the flow (supersedes the earlier "categories or overall, block if missing" idea) |
| Big scoreboard: team totals + match level + evenness | to anticipate the level of the football and whether the match is fair at a glance |
| Create teams = big main button; Re-balance + Copy next to the results; Re-balance excludes the current split (picks another within 0.05 cost) | the main action should be obvious, result actions belong to the result, and Re-balance must visibly change something |

## 8. Backlog / ideas

- UI for optimizer weights (uniformity, per-stat).
- Lock players to a team before re-balancing; "must / must not play together" pairs.
- History of past games.
- Use goalkeepers in the teams view (currently ignored on purpose).
