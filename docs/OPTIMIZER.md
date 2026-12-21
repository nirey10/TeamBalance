# The team optimizer — logic, formulas, tuning

Code: `static/optimizer.js` (pure JavaScript, no dependencies, runs in the browser and in `node`/`jsc` for tests).
Tests: `tests/optimizer.test.js`.

## 1. Goal

Given the people playing today (permanent players and temporary guests, each with scores), split them into
`num_teams` teams so that:

1. every team is equally strong in **attack, defense, physicality and selfishness** (on average),
2. the **key players are spread evenly** (3 keys / 3 teams → 1 each, 6 → 2 each; never 2/1/0),
3. inside every team the players' strength is **equally spread** (no team of all-average players against a team
   of stars + weak players when the totals are the same),
4. teams have the **same size** (or differ by one player when it doesn't divide: 16 players / 3 teams = 6/5/5).

Everything is expressed as one number, the **cost** (lower = better). The optimizer searches for the split with the
lowest cost. Manual edits in the UI are just "another split"; the per-team numbers under each team header update live.

## 2. Notation

| Symbol | Meaning |
| --- | --- |
| $T$, $N$ | number of teams, number of players today |
| $P_t$, $n_t$ | the players of team $t$ and their count |
| $x_{p,s}$ | score of player $p$ in stat $s$ (attack, defense, physicality, selfishness). **Unset score = the average of everybody who has that stat set** |
| $\mu_s$, $\sigma_s$ | mean and (population) standard deviation of stat $s$ over **all** players today |
| $m_{t,s}$ | team average: $m_{t,s} = \frac{1}{n_t}\sum_{p\in P_t} x_{p,s}$ |
| $K$, $k_t$ | number of key players today, and in team $t$ |
| $o_p$ | **overall** score of a player: $o_p = \frac{\text{attack}_p + \text{defense}_p + \text{physicality}_p}{3}$ over the scores that are set (selfishness is *not* part of it). A temporary player is given just one overall number (see below) |
| $\bar o_t$, $s_t$ | team average of overall, and the **spread** of overall inside the team: $s_t = \sqrt{\frac{1}{n_t}\sum_{p\in P_t}(o_p-\bar o_t)^2}$ |
| $\bar s$ | mean of the spreads over teams: $\bar s = \frac1T\sum_t s_t$ |
| $\sigma_o$ | standard deviation of overall over **all** players today (only used to make the term scale-free) |

## 3. Cost function

$$\text{cost} = C_\text{stats} + C_\text{uniform} + C_\text{key} + C_\text{size}$$

**Stat balance** — "every team has the same average in every stat"

$$C_\text{stats} = \sum_{s} w_s \cdot \frac1T \sum_{t}\left(\frac{m_{t,s}-\mu_s}{\sigma_s}\right)^2$$

Differences are measured in standard deviations (so a 1-point gap means the same for every stat) and squared (so one big
gap hurts more than two small ones). $w_s = 1$ for each of the four stats.

**Uniformity** — "every team has the same *shape*, not only the same total" (new)

$$C_\text{uniform} = W_u \cdot \frac1T \sum_{t}\left(\frac{s_t-\bar s}{\sigma_o}\right)^2 \qquad W_u = 0.2$$

Why it exists: two teams can have exactly the same average and still be very different. With overall scores

| | scores | average | spread $s_t$ |
| --- | --- | --- | --- |
| Team A | 4, 4, 4, 4, 4 | 4 | 0 |
| Team B | 2, 2, 6, 6, 4 | 4 | 1.79 |

$C_\text{stats}$ cannot see the difference. $C_\text{uniform}$ can: $\bar s = 0.894$, $\sigma_o = 1.265$ (SD of all ten
scores), so each team contributes $((\pm0.894)/1.265)^2 = 0.5$, the average is $0.5$ and the penalty is
$0.2 \times 0.5 = 0.1$. The split `{4,4,2,6,4} | {4,4,4,2,6}` has equal spreads and costs $0$ (both cases are unit tests).

Design choices:

- **Standard deviation** is the measure of "how uniformly are the scores distributed". It is 0 when everybody in the
  team is equal and grows when the team mixes stars and weak players.
- It compares teams **with each other** (distance to the average spread $\bar s$), not with a fixed target. The goal is
  fairness between the teams: *all teams equally even* (or equally "star + weak" mixed, if that is what the roster forces).
- It is divided by $\sigma_o$ so it is scale-free and comparable to $C_\text{stats}$.
- The mean of the overall score is **not** a separate term: it is the average of the attack/defense/physicality
  team means, which $C_\text{stats}$ already balances (measured gap between teams' overall averages: ≈ 0.15–0.2 points).
- Selfishness is a negative trait, so it is excluded from "overall" but still balanced between teams as its own stat.

**Key-player spread** — hard constraint in practice

$$C_\text{key} = W_k\sum_t\left(k_t-\frac KT\right)^2 \qquad W_k = 1000$$

The ideal is $K/T$ keys per team. 3/3 teams → all 1; 6 → all 2; 4 → 2/1/1. The weight is so large that any uneven
key distribution (e.g. 2/1/0 for 3 keys) costs far more than any possible gain in the stat terms, so it never wins.

**Team size**

$$C_\text{size} = W_n\sum_t\left(n_t-\frac NT\right)^2 \qquad W_n = 100$$

Also very large: sizes only differ by one player when $N$ doesn't divide by $T$.

### Temporary players: a single overall score

Guests have no saved scores, so each gets **one overall score $O$ for today**. It is never empty: by default it is the average
overall of the players in the list, and the user can change it (also after the teams were made). For the balancing a guest counts
as $O$ in attack, defense and physicality (selfishness unset = average), and their overall is $O$. If categories are present on a
person they take precedence (permanent players), see `overall()` / `effective()` in `optimizer.js`.

## 4. Search algorithm

For each of **8 seeds** (independent restarts, each with its own random numbers):

1. **Start**: shuffle everybody; deal the key players round-robin from a random team (so the key spread is already
   right); then give each non-key player to a currently smallest team.
2. **Local search (converge)**: evaluate *every* "move one player to another team" and *every* "swap two players from
   different teams"; apply the best one if it lowers the cost; repeat until no move or swap improves it.
   Each evaluation is O(stats) because per-team running sums (count, stat sums, overall sum and sum of squares, keys) are
   updated incrementally.
3. **Iterations (escape local minima)**: **40 times** shake the result with 2 random swaps, converge again, keep the
   new result if it is not worse, otherwise go back to the best one of this seed.

Every converged split met during the search is remembered; the cheapest one wins (ties are broken randomly).
**Re-balance** passes the teams currently on screen as `exclude`: if the best split is the one already shown, it picks at random
among the other splits whose cost is within `varietyTolerance` (0.05) of the best. Measured on 60 random rosters: a different split
in 59/60 cases, on average +0.02 cost (max +0.054), key spread intact every time, and 5 consecutive re-balances changed the teams
297/300 times. Within a team the order of players is shuffled.
Typical run: 25 players / 3 teams ≈ 30 ms.

## 5. Parameters (`TeamOptimizer.DEFAULTS`)

| Option | Default | Meaning |
| --- | --- | --- |
| `statWeights` | 1 each | $w_s$ — weight of attack / defense / physicality / selfishness balance |
| `uniformWeight` | **0.2** | $W_u$ — weight of the uniformity term. `0` turns it off |
| `keyWeight` | 1000 | $W_k$ — key-player spread |
| `sizeWeight` | 100 | $W_n$ — team sizes |
| `seeds` | 8 | independent restarts |
| `iterations` | 40 | shake + re-converge rounds per seed |
| `perturbSwaps` | 2 | random swaps per shake |
| `exclude` | null | splits to avoid returning (the current teams, for Re-balance) |
| `varietyTolerance` | 0.05 | how much worse than the best an alternative split may be |
| `seed` | null | fixed random seed → reproducible result (used by tests) |

### How `uniformWeight` was chosen

It competes with the stat balance (a split that is perfectly uniform may need slightly different averages), so it was
measured on 60 random rosters (18 players, 3 teams, 4–7 key players; averages):

| `uniformWeight` | gap of team averages per stat | gap of overall averages | gap between team spreads |
| --- | --- | --- | --- |
| 0 (off) | 0.26 | 0.15 | 0.80 |
| 0.05 | 0.27 | 0.15 | 0.61 |
| 0.1 | 0.27 | 0.17 | 0.54 |
| **0.2 (default)** | **0.29** | **0.18** | **0.44** |
| 0.3 | 0.30 | 0.19 | 0.40 |
| 0.5 | 0.32 | 0.20 | 0.35 |
| 1 | 0.36 | 0.23 | 0.26 |

0.2 almost halves the difference in spread for a tiny loss in average balance. Raise it if shape matters more to you
than exact averages; lower it (or 0) for the previous behaviour. Larger values like 0.5 on a small roster visibly
worsen the stat balance (team averages ≈ 2 points apart in one test) — check before raising.

## 6. What the UI shows per team

`ATK DEF PHY SELF` = team averages of the stats that are set (selfishness in red), `⭐ n` = key players,
`OVR` = team average of overall, `spread ±` = $s_t$ (SD of overall inside the team). Goal: similar numbers across teams.

## 7. Known limitations / ideas

- With 5–6 players per team the SD is a noisy measure; it is a hint towards "similar shape", not an exact guarantee.
- Weights are global (settings UI for them doesn't exist yet; edit `DEFAULTS`).
- Goalkeepers are not part of the balancing (they are not assigned to teams).
- Ideas: balance the number of players above/below a rating, per-stat weights in the UI, "lock" players in a team
  before re-balancing, pairs that must (not) play together.
