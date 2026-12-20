# TeamBalance

A simple web app to manage soccer players and split them into balanced teams. Data is stored in CSV files.

## Run

```bash
python3 server.py        # or: PORT=9000 python3 server.py
```

Open http://127.0.0.1:8000. No dependencies needed (Python 3.8+ standard library only).

## Data (CSV "database")

Created automatically in `data/` on first save:

- `data/players.csv` – one row per person (`role` is `player` or `goalkeeper`; goalkeeper-only stats are the `gk_` columns; player stats are `attack`, `defense`, `physicality`, `selfishness` + `key_player`; blank = unset)
- `data/settings.csv` – number of teams and players per team

## Team balancing (`static/optimizer.js`)

> Full explanation, notation, worked example and tuning table: [docs/OPTIMIZER.md](docs/OPTIMIZER.md).
> Project brief, data model, decisions and backlog: [docs/PROJECT.md](docs/PROJECT.md).

"Create balanced teams" / "Re-balance" run an optimizer that minimizes one **cost** (lower = better):

```
cost = C_stats + C_uniform + C_key + C_size
```

with $m_{t,s}$ = average of stat $s$ in team $t$, $\mu_s,\sigma_s$ = mean / SD of that stat over everybody playing,
$T$ teams, $N$ players, $K$ key players, $k_t$ / $n_t$ = key players / players in team $t$.
A player's **overall** is $o = (\text{attack}+\text{defense}+\text{physicality})/3$ (shown next to every name). A temporary player has a single overall score (default = average of the players, editable; click it in the Teams tab to change).

| Part | Formula | Weight | Logic |
| --- | --- | --- | --- |
| $C_\text{stats}$ | $\sum_s w_s \cdot \frac1T\sum_t \big(\frac{m_{t,s}-\mu_s}{\sigma_s}\big)^2$ for attack, defense, physicality, selfishness | $w_s=1$ | every team gets the same average in every stat (gaps in standard deviations, squared) |
| $C_\text{uniform}$ | $W_u\cdot\frac1T\sum_t \big(\frac{s_t-\bar s}{\sigma_o}\big)^2$, where $s_t$ = SD of the overall scores inside team $t$, $\bar s$ = mean of the $s_t$, $\sigma_o$ = SD of overall of everybody | $W_u=0.2$ | same total is not enough: `4,4,4,4,4` and `2,2,6,6,4` have the same average but different spread; this wants all teams equally even |
| $C_\text{key}$ | $W_k\sum_t (k_t-K/T)^2$ | $W_k=1000$ | key players spread evenly (3 keys/3 teams = 1 each, 6 = 2 each, 4 = 2/1/1) — practically a hard rule |
| $C_\text{size}$ | $W_n\sum_t (n_t-N/T)^2$ | $W_n=100$ | teams differ by at most one player (16 / 3 teams = 6/5/5) |

Unset scores count as the average of everybody who has one. Worked example of the uniformity term: spreads are
0 and 1.79, mean 0.894, $\sigma_o=1.265$ → each team $(0.894/1.265)^2=0.5$ → penalty $0.2\times0.5=0.1$ (a split with equal spreads costs 0).

Search: 8 seeds; each starts from a random deal that already spreads the key players, then repeatedly applies the best
"move a player" or "swap two players" until nothing improves, shakes the result with 2 random swaps and converges again
(40 iterations); the best seed wins. All weights/seeds/iterations are in `TeamOptimizer.DEFAULTS`
(`statWeights`, `uniformWeight`, `keyWeight`, `sizeWeight`, `seeds`, `iterations`).
Re-balance gives a different but equally good split. Under each team's name the UI shows the averages (ATK DEF PHY SELF),
⭐ key players, overall (OVR) and spread (±).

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
