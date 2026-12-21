# The team optimizer — logic, formulas, tuning

Code: `static/optimizer.js` (pure JavaScript, no dependencies, runs in the browser and in `node`/`jsc` for tests).
Tests: `tests/optimizer.test.js`.

## 1. Goal

Given the people playing today (permanent players and temporary guests, each with the four stats), split them into
`num_teams` teams so that:

1. every team is equally strong in **attack, defense, physicality and selfishness** — measured by the team **average**,
2. the **key players are spread evenly** (3 keys / 3 teams → 1 each, 6 → 2 each; never 2/1/0),
2b. the **attack-only and defense-only players are spread evenly** the same way (3 attack-only / 3 teams → 1 each),
3. teams have the **same size** (or differ by one player when it doesn't divide: 17 players / 3 teams = 6/6/5, 16 = 6/5/5).

Everything is expressed as one number, the **cost** (lower = better). The optimizer searches for the split with the lowest cost.
Manual edits in the UI are just "another split"; the per-team averages in each team header update live.

**Only averages count, never totals.** A missing player must not change the balancing, so every stat term compares *team
averages*. A team of 5 is judged exactly like a team of 6 (tests: 17 identical players → the cost is only the size term; the
5-player team ends up neither weaker nor stronger than average).

**There is no "overall score" per player.** Only the four stats are balanced. (An earlier version had an overall score and a term that
equalised the spread of scores inside teams; both were dropped on request — they don't mean anything for the game.)

## 2. Notation

| Symbol | Meaning |
| --- | --- |
| $T$, $N$ | number of teams, number of players today |
| $P_t$, $n_t$ | the players of team $t$ and their count |
| $x_{p,s}$ | score of player $p$ in stat $s$ (attack, defense, physicality, selfishness). **Unset score = the average of everybody who has that stat set** |
| $\mu_s$, $\sigma_s$ | mean and (population) standard deviation of stat $s$ over **all** players today |
| $m_{t,s}$ | team average: $m_{t,s} = \frac{1}{n_t}\sum_{p\in P_t} x_{p,s}$ |
| $K$, $k_t$ | number of key players today, and in team $t$ |
| $A$, $a_t$ / $D$, $d_t$ | attack-only players today / in team $t$; defense-only players today / in team $t$ (`position` = `attack` / `defense`) |

## 3. Cost function

$$\text{cost} = C_\text{stats} + C_\text{key} + C_\text{pos} + C_\text{size}$$

**Stat balance** — "every team has the same average in every stat"

$$C_\text{stats} = \sum_{s} w_s \cdot \frac1T \sum_{t}\left(\frac{m_{t,s}-\mu_s}{\sigma_s}\right)^2$$

Differences are measured in standard deviations (so a 1-point gap means the same for every stat) and squared (so one big gap hurts more
than two small ones). $w_s = 1$ for each of the four stats. Selfishness is a negative trait, but the goal is the same: every team has
the same average amount of it.

**Key-player spread** — hard constraint in practice

$$C_\text{key} = W_k\sum_t\left(k_t-\frac KT\right)^2 \qquad W_k = 1000$$

The ideal is $K/T$ keys per team. 3/3 teams → all 1; 6 → all 2; 4 → 2/1/1. The weight is so large that any uneven key distribution
(e.g. 2/1/0 for 3 keys) costs far more than any possible gain in the stat terms, so it never wins. This is the most important rule.

**Position spread** — attack-only / defense-only players, also a hard constraint in practice

$$C_\text{pos} = W_p\sum_t\left[\left(a_t-\frac AT\right)^2+\left(d_t-\frac DT\right)^2\right] \qquad W_p = 500$$

Exactly the key-player idea, once for the attack-only players and once for the defense-only players ("All" players don't count here).
3 attack-only on 3 teams → 1 each (never 2/1/0); 4 → 2/1/1. $W_p$ is half of $W_k$, so if both can't be perfect at once the key players
win, and it is still far above anything the stat terms can gain. A player who is both key and attack-only counts in both terms.

**Team size**

$$C_\text{size} = W_n\sum_t\left(n_t-\frac NT\right)^2 \qquad W_n = 100$$

Also very large: sizes only differ by one player when $N$ doesn't divide by $T$. (This is the only place where team size appears.)

## 4. Search algorithm

For each of **8 seeds** (independent restarts, each with its own random numbers):

1. **Start**: shuffle everybody; deal the key players, then the attack-only, then the defense-only players, each group to the teams that
   have the fewest of that group (ties → smallest team, then random), so those spreads are already right; then give everybody else to a
   currently smallest team.
2. **Local search (converge)**: evaluate *every* "move one player to another team" and *every* "swap two players from different teams";
   apply the best one if it lowers the cost; repeat until no move or swap improves it. Each evaluation is O(stats) because per-team
   running sums (count, stat sums, keys, attack-only, defense-only) are updated incrementally.
3. **Iterations (escape local minima)**: **40 times** shake the result with 2 random swaps, converge again, keep the new result if it is
   not worse, otherwise go back to the best one of this seed.

Every converged split met during the search is remembered; the cheapest one wins (ties are broken randomly).
**Re-balance** passes the teams currently on screen as `exclude`: if the best split is the one already shown, it picks at random among the
other splits whose cost is within `varietyTolerance` (0.05) of the best. Measured on 60 random rosters: a different split in 59/60 cases,
on average +0.02 cost (max +0.054), key spread intact every time, and 5 consecutive re-balances changed the teams 297/300 times.
Within a team the order of players is shuffled. Typical run: 25 players / 3 teams ≈ 30 ms.

## 5. Parameters (`TeamOptimizer.DEFAULTS`)

| Option | Default | Meaning |
| --- | --- | --- |
| `statWeights` | 1 each | $w_s$ — weight of attack / defense / physicality / selfishness balance |
| `keyWeight` | 1000 | $W_k$ — key-player spread (the most important) |
| `positionWeight` | 500 | $W_p$ — attack-only / defense-only spread (below the key players) |
| `sizeWeight` | 100 | $W_n$ — team sizes |
| `seeds` | 8 | independent restarts |
| `iterations` | 40 | shake + re-converge rounds per seed |
| `perturbSwaps` | 2 | random swaps per shake |
| `exclude` | null | splits to avoid returning (the current teams, for Re-balance) |
| `varietyTolerance` | 0.05 | how much worse than the best an alternative split may be |
| `seed` | null | fixed random seed → reproducible result (used by tests) |

Measured quality (60 random rosters, 3 teams; average gap between the best and worst team per stat; key spread even in 60/60 in every row):

| Players | Team sizes | ATK | DEF | PHY | SELF |
| --- | --- | --- | --- | --- | --- |
| 18 | 6/6/6 | 0.31 | 0.30 | 0.34 | 0.31 |
| 17 | 6/6/5 | 0.32 | 0.35 | 0.36 | 0.34 |
| 16 | 6/5/5 | 0.41 | 0.34 | 0.37 | 0.39 |

Raising the weight of attack/defense (e.g. 3/3 with physicality 2) was tried: because scores are whole numbers and teams have ~6 players, the
smallest possible gap in an average is ≈ 0.17, so the gain was only ~25% on those two stats while selfishness got worse. Weights stay 1.

## 6. What the UI shows

- Per player (teams table): four tiny chips `⚔️ attack · 🛡️ defense · 💪 physicality · 🙋 selfishness`, coloured by the score
  (selfishness in red). Temporary players: click the chips to edit.
- Per team header: the four **averages** and the number of key players.
- Scoreboard: **match level** = average of (attack + defense + physicality)/3 over everybody playing (`TeamOptimizer.rating`, 1–10).
  This is used **only** for this display, never for balancing. Plus an *evenness* badge from the biggest gap between two teams'
  averages in any stat (< 0.7 very even, < 1.2 fairly even, else uneven). Four tiles beside it show the plain average of each stat
  over everybody playing (display only). **Match level (max)** = average over players of max(attack, defense, physicality) (`TeamOptimizer.peak`,
  display only, never balanced).

## 7. Temporary players

Guests have no saved scores. Each starts with **attack 6, defense 6, physicality 6, selfishness 1** (`GUEST_DEFAULTS` in `app.js`);
change them in the create dialog or later by clicking their chips in the teams table. They are balanced like everybody else.

## 8. Known limitations / ideas

- Weights are global (no settings UI for them yet; edit `DEFAULTS`).
- Goalkeepers are not part of the balancing (they are not assigned to teams).
- Ideas: lock players to a team before re-balancing, pairs that must (not) play together, per-stat weights in the UI.
