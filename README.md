# TeamBalance

A simple web app to manage soccer players and split them into balanced teams. Data is stored in CSV files.

## Run

```bash
python3 server.py        # or: PORT=9000 python3 server.py
```

Open http://127.0.0.1:8000. No dependencies needed (Python 3.8+ standard library only).

## Data (CSV "database")

Created automatically in `data/` on first save:

- `data/players.csv` – one row per person (`role` is `player` or `goalkeeper`; goalkeeper-only stats are the `gk_` columns; player stats are `attack`, `defense`, `physicality`, `selfishness` + `key_player` + `position` (`all` / `attack` = attack only / `defense` = defense only); blank = unset)
- `data/settings.csv` – number of teams and players per team

## On your phone (installable web app)

The UI adapts to phones (one column, scoreboard tiles in a row, Re-balance / Copy in a bar fixed to the bottom, dialogs as bottom
sheets, tap a player then tap another to swap). It is also an installable web app (`static/manifest.webmanifest`, icons in
`static/icons/`, service worker `static/sw.js`).

1. Start the server so the phone can reach it (same Wi-Fi): `HOST=0.0.0.0 python3 server.py` — it prints the address to open,
   e.g. `http://192.168.1.20:8000`. (No login: anyone on that network can edit. macOS may ask to allow Python through the firewall.)
2. Open that address on the phone, then **iPhone (Safari)**: Share → *Add to Home Screen*; **Android (Chrome)**: ⋮ → *Add to Home screen* / *Install app*.
3. It opens full screen with its own icon. The computer must be on and the server running.

Offline caching (service worker) only works over HTTPS or on `localhost`; on plain `http://<lan-ip>` the app still installs and runs,
it just needs the server. To use it from anywhere, host it with HTTPS (see below).

## Deploy on a server (Docker)

```bash
git clone https://github.com/nirey10/TeamBalance.git && cd TeamBalance
sudo docker compose up -d --build
```

Then open `http://<server-ip>` (port 80) and log in with **nbz / nbz8080** (change it with `TEAMBALANCE_USER` /
`TEAMBALANCE_PASSWORD` in `docker-compose.yml`). Data lives in the Docker volume `teambalance-data`. Updates, backups and
importing lists on the server: [`docs/DEPLOY.md`](docs/DEPLOY.md).

## Login

Every page and API call needs a login (`static/login.html`, checked in `server.py`), locally too. Default **nbz / nbz8080**,
override with the `TEAMBALANCE_USER` / `TEAMBALANCE_PASSWORD` environment variables. A successful login sets a signed
`tb_session` cookie for one year; *Log out* is in the top bar.

## Team balancing (`static/optimizer.js`)

> Full explanation, notation, worked example and tuning table: [docs/OPTIMIZER.md](docs/OPTIMIZER.md).
> Project brief, data model, decisions and backlog: [docs/PROJECT.md](docs/PROJECT.md).

"Create balanced teams" / "Re-balance" run an optimizer that minimizes one **cost** (lower = better):

```
cost = C_stats + C_key + C_pos + C_size
```

with $m_{t,s}$ = **average** of stat $s$ in team $t$, $\mu_s,\sigma_s$ = mean / SD of that stat over everybody playing,
$T$ teams, $N$ players, $K$ key players, $k_t$ / $n_t$ = key players / players in team $t$. There is no overall score per player,
and only **averages** are compared (never totals), so a missing player (e.g. 17 instead of 18) doesn't unbalance anything.

| Part | Formula | Weight | Logic |
| --- | --- | --- | --- |
| $C_\text{stats}$ | $\sum_s w_s \cdot \frac1T\sum_t \big(\frac{m_{t,s}-\mu_s}{\sigma_s}\big)^2$ for attack, defense, physicality, selfishness | $w_s=1$ | every team gets the same average in every stat (gaps in standard deviations, squared) |
| $C_\text{key}$ | $W_k\sum_t (k_t-K/T)^2$ | $W_k=1000$ | key players spread evenly (3 keys/3 teams = 1 each, 6 = 2 each, 4 = 2/1/1) — the most important rule, practically a hard constraint |
| $C_\text{pos}$ | $W_p\sum_t \big[(a_t-A/T)^2+(d_t-D/T)^2\big]$ | $W_p=500$ | attack-only ($a_t$ of $A$) and defense-only ($d_t$ of $D$) players spread evenly like the key players; half the key weight, so key spread wins a conflict |
| $C_\text{size}$ | $W_n\sum_t (n_t-N/T)^2$ | $W_n=100$ | teams differ by at most one player (17 / 3 teams = 6/6/5) |

Unset scores count as the average of everybody who has one. Temporary players start with attack/defense/physicality 6 and selfishness 1 (editable).

Search: 8 seeds; each starts from a random deal that already spreads the key players, then repeatedly applies the best
"move a player" or "swap two players" until nothing improves, shakes the result with 2 random swaps and converges again
(40 iterations); the best seed wins. All weights/seeds/iterations are in `TeamOptimizer.DEFAULTS`
(`statWeights`, `keyWeight`, `positionWeight`, `sizeWeight`, `seeds`, `iterations`).
Re-balance gives a different but equally good split. Each player shows tiny stat chips (⚔️🛡️💪🙋) next to the name; each team header shows the four averages and the key-player count; the
scoreboard shows the match level (average of attack/defense/physicality, display only) plus **match level (max)** (average of every player's best stat among attack/defense/physicality) and the average of each stat over all players.

## Tests

```bash
node tests/optimizer.test.js
# or, without node:
/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc tests/optimizer.test.js
```

## Layout

- `server.py` – static file server + tiny JSON API (`/api/state`, `/api/players`, `/api/settings`, `/api/parse`)
- `static/` – the UI (`index.html`, `style.css`, `app.js`, `optimizer.js`)
- `docs/` – `PROJECT.md` (brief, decisions, backlog), `OPTIMIZER.md` (math)
- `listparse.py` – parser for the pasted WhatsApp list
- `tools/` – `import_players.py`, `randomize_stats.py`
