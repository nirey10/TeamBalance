/*
 * Team balancing.
 *
 *   TeamOptimizer.optimize(people, numTeams, options) -> { teams: [[id, ...], ...], cost, ... }
 *   TeamOptimizer.describe(teamsOfPeople)             -> per-team averages / key counts / spread (for the UI)
 *
 * `people` are objects { id, attack, defense, physicality, selfishness, key_player } (missing score = unset).
 *
 * COST FUNCTION (lower is better) = sum of
 *   - STATS     for every stat (attack, defense, physicality, selfishness): how far each team's AVERAGE is
 *               from the overall average, measured in standard deviations, squared, averaged over teams.
 *               -> every team gets the same attack, defense, physicality and selfishness level.
 *   - KEY SPREAD  keyWeight * sum over teams of (key players in team - key players / teams)^2.
 *               Huge weight, so it behaves like a hard constraint: 3 key players on 3 teams = 1 each,
 *               6 = 2 each, 4 = 2/1/1 (never 2/1/0 style gaps).
 *   - UNIFORMITY  uniformWeight * average over teams of ((SD of the team's overall scores - mean of those SDs)
 *               / SD of everybody's overall)^2.  "overall" = mean(attack, defense, physicality).
 *               Two teams with the same average can still differ in HOW the scores are spread
 *               (4,4,4,4,4 vs 2,2,6,6,4); this term wants every team to be equally even/uneven.
 *   - SIZE      sizeWeight * sum over teams of (team size - average size)^2.  Keeps teams as even as possible
 *               (16 players on 3 teams -> 6/5/5).
 * Unset scores count as the average of everybody who has one (neutral).
 *
 * SEARCH: several SEEDS; each seed starts from a random but key-spread-feasible deal, then
 *   1. LOCAL SEARCH: repeatedly take the best of all "move one player to another team" and "swap two players
 *      between teams" until no single change lowers the cost any more (converged);
 *   2. ITERATED: shake the result with a few random swaps and converge again; keep it only if it is not worse.
 * The best result over all seeds wins (ties are broken randomly, so "reshuffle" gives variety).
 */
(function (root) {
  "use strict";

  const STATS = ["attack", "defense", "physicality", "selfishness"];
  const OVERALL_STATS = ["attack", "defense", "physicality"];   // overall = mean of these (selfishness not included)
  const DEFAULTS = {
    stats: STATS,
    statWeights: { attack: 1, defense: 1, physicality: 1, selfishness: 1 },
    keyWeight: 1000,      // key players spread: effectively a hard constraint
    uniformWeight: 0.2,   // equal spread of the overall scores inside every team (0 = ignore)
    sizeWeight: 100,      // even team sizes
    seeds: 8,             // independent restarts
    iterations: 40,       // shake + re-converge rounds per seed
    perturbSwaps: 2,      // random swaps per shake
    seed: null,           // base random seed (null = random each run)
    exclude: null,        // splits (arrays of teams of ids) NOT to return again, e.g. the current teams ("Re-balance")
    varietyTolerance: 0.05, // an alternative split is accepted when its cost is at most this much above the best
  };
  const EPS = 1e-9;

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // numeric view of the people: scores (unset -> average), overall mean and spread per stat
  function prepare(rawPeople, o) {
    const people = rawPeople.map(effective);
    const S = o.stats, n = people.length;
    const fill = S.map((s) => {
      const known = people.map((p) => p[s]).filter((v) => v != null);
      return known.length ? known.reduce((a, b) => a + b, 0) / known.length : 5.5;
    });
    const vals = people.map((p) => S.map((s, k) => (p[s] != null ? p[s] : fill[k])));
    // overall score per player (unset component -> average of that stat among everybody who has it)
    const ofill = OVERALL_STATS.map((s) => {
      const known = people.map((p) => p[s]).filter((v) => v != null);
      return known.length ? known.reduce((a, b) => a + b, 0) / known.length : 5.5;
    });
    const over = people.map((p) => {
      const known = overall(p);                       // mean of what is set (explicit overall already spread by effective())
      return known != null ? known : OVERALL_STATS.reduce((a, s, k) => a + ofill[k], 0) / OVERALL_STATS.length;
    });
    const overMean = over.reduce((a, b) => a + b, 0) / n;
    const overSd = Math.sqrt(over.reduce((a, v) => a + (v - overMean) ** 2, 0) / n) || 1;
    const mean = S.map((_, k) => vals.reduce((a, v) => a + v[k], 0) / n);
    const sd = S.map((_, k) => Math.sqrt(vals.reduce((a, v) => a + (v[k] - mean[k]) ** 2, 0) / n) || 1);
    return {
      vals, mean, sd, over, overSd,
      key: people.map((p) => !!p.key_player),
      w: S.map((s) => (o.statWeights[s] != null ? o.statWeights[s] : 1)),
    };
  }

  // assignment + running per-team totals, so one change is evaluated in O(stats)
  function makeState(data, T, assign) {
    const S = data.mean.length;
    const st = {
      assign, T,
      tot: Array.from({ length: T }, () => new Float64Array(S)),
      cnt: new Array(T).fill(0),
      keys: new Array(T).fill(0),
      so: new Float64Array(T),      // per team: sum of overall scores
      so2: new Float64Array(T),     // per team: sum of squared overall scores
      totalKeys: data.key.reduce((a, k) => a + (k ? 1 : 0), 0),
    };
    assign.forEach((t, p) => put(st, data, p, t, 1));
    return st;
  }

  function put(st, data, p, t, sign) {
    const v = data.vals[p];
    for (let k = 0; k < v.length; k++) st.tot[t][k] += sign * v[k];
    st.cnt[t] += sign;
    st.so[t] += sign * data.over[p];
    st.so2[t] += sign * data.over[p] * data.over[p];
    if (data.key[p]) st.keys[t] += sign;
  }

  function movePlayer(st, data, p, to) {
    put(st, data, p, st.assign[p], -1);
    put(st, data, p, to, 1);
    st.assign[p] = to;
  }

  function swapPlayers(st, data, p, q) {
    const a = st.assign[p], b = st.assign[q];
    movePlayer(st, data, p, b);
    movePlayer(st, data, q, a);
  }

  function costOf(st, data, o) {
    const T = st.T, N = st.assign.length, S = data.mean.length;
    const nBar = N / T, kBar = st.totalKeys / T;
    let total = 0;
    for (let t = 0; t < T; t++) {
      const dn = st.cnt[t] - nBar, dk = st.keys[t] - kBar;
      total += o.sizeWeight * dn * dn + o.keyWeight * dk * dk;
      if (st.cnt[t] > 0) {
        for (let k = 0; k < S; k++) {
          const d = (st.tot[t][k] / st.cnt[t] - data.mean[k]) / data.sd[k];
          total += (data.w[k] * d * d) / T;
        }
      }
    }
    if (o.uniformWeight > 0 && T > 1) {
      const sds = new Array(T);
      let sum = 0;
      for (let t = 0; t < T; t++) {
        const c = st.cnt[t];
        const m = c ? st.so[t] / c : 0;
        sds[t] = c ? Math.sqrt(Math.max(0, st.so2[t] / c - m * m)) : 0;
        sum += sds[t];
      }
      const bar = sum / T;
      for (let t = 0; t < T; t++) {
        const d = (sds[t] - bar) / data.overSd;
        total += (o.uniformWeight * d * d) / T;
      }
    }
    return total;
  }

  // random deal that already spreads the key players, with even team sizes
  function initialAssign(data, T, rng) {
    const N = data.key.length;
    const order = shuffle(Array.from({ length: N }, (_, i) => i), rng);
    const assign = new Array(N).fill(0);
    const cnt = new Array(T).fill(0);
    const offset = Math.floor(rng() * T);
    order.filter((p) => data.key[p]).forEach((p, i) => { const t = (offset + i) % T; assign[p] = t; cnt[t]++; });
    order.filter((p) => !data.key[p]).forEach((p) => {
      const min = Math.min(...cnt);
      const smallest = cnt.map((c, t) => (c === min ? t : -1)).filter((t) => t >= 0);
      const t = smallest[Math.floor(rng() * smallest.length)];
      assign[p] = t; cnt[t]++;
    });
    return assign;
  }

  function shuffle(arr, rng) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  // Steepest descent over all single moves and pair swaps, until nothing improves (converged).
  function localSearch(st, data, o) {
    const N = st.assign.length, T = st.T;
    let cur = costOf(st, data, o);
    for (let step = 0; step < 2000; step++) {
      let best = null, bestCost = cur - EPS;
      for (let p = 0; p < N; p++) {
        const a = st.assign[p];
        for (let t = 0; t < T; t++) {
          if (t === a) continue;
          movePlayer(st, data, p, t);
          const c = costOf(st, data, o);
          movePlayer(st, data, p, a);
          if (c < bestCost) { bestCost = c; best = { p, to: t }; }
        }
        for (let q = p + 1; q < N; q++) {
          if (st.assign[q] === a) continue;
          swapPlayers(st, data, p, q);
          const c = costOf(st, data, o);
          swapPlayers(st, data, p, q);
          if (c < bestCost) { bestCost = c; best = { p, q }; }
        }
      }
      if (!best) break;
      if (best.q === undefined) movePlayer(st, data, best.p, best.to);
      else swapPlayers(st, data, best.p, best.q);
      cur = bestCost;
    }
    return cur;
  }

  function perturb(st, data, rng, swaps) {
    const N = st.assign.length;
    for (let i = 0; i < swaps; i++) {
      for (let tries = 0; tries < 20; tries++) {
        const p = Math.floor(rng() * N), q = Math.floor(rng() * N);
        if (st.assign[p] !== st.assign[q]) { swapPlayers(st, data, p, q); break; }
      }
    }
  }

  function optimize(people, numTeams, options) {
    const o = Object.assign({}, DEFAULTS, options || {});
    o.statWeights = Object.assign({}, DEFAULTS.statWeights, (options && options.statWeights) || {});
    const T = Math.max(1, numTeams | 0), N = people.length;
    if (N === 0) return { teams: Array.from({ length: T }, () => []), cost: 0, seeds: 0, iterations: 0 };

    const data = prepare(people, o);
    const baseSeed = o.seed != null ? o.seed >>> 0 : (Math.random() * 4294967296) >>> 0;

    // every converged split we meet, once (teams are interchangeable, so the key ignores their order)
    const keyOf = (teamsOfIds) => teamsOfIds.map((t) => t.slice().sort().join(",")).sort().join("|");
    const seen = new Map();
    const record = (cost, assign) => {
      const t = Array.from({ length: T }, () => []);
      assign.forEach((team, p) => t[team].push(people[p].id));
      const key = keyOf(t);
      if (!seen.has(key) || cost < seen.get(key).cost) seen.set(key, { key, cost, assign: assign.slice() });
    };

    for (let s = 0; s < o.seeds; s++) {
      const rng = mulberry32(baseSeed + Math.imul(s + 1, 2654435761));
      let st = makeState(data, T, initialAssign(data, T, rng));
      let local = { cost: localSearch(st, data, o), assign: st.assign.slice() };
      record(local.cost, local.assign);

      for (let it = 0; it < o.iterations; it++) {
        perturb(st, data, rng, o.perturbSwaps);
        const c = localSearch(st, data, o);
        record(c, st.assign);
        if (c <= local.cost + 1e-12) local = { cost: c, assign: st.assign.slice() };
        else st = makeState(data, T, local.assign.slice());    // worse: go back to the best of this seed
      }
    }

    const rng = mulberry32(baseSeed ^ 0x9E3779B9);
    const ranked = [...seen.values()].sort((a, b) => a.cost - b.cost);
    let best = ranked[0];
    const banned = new Set((o.exclude || []).map(keyOf));
    if (banned.size && banned.has(best.key)) {
      // "Re-balance": the best split is the one already shown -> offer another one that is almost as good
      const pool = ranked.filter((c) => !banned.has(c.key) && c.cost <= ranked[0].cost + o.varietyTolerance);
      if (pool.length) best = pool[Math.floor(rng() * pool.length)];
    } else {
      const ties = ranked.filter((c) => c.cost <= ranked[0].cost + EPS);       // equally good: pick one at random
      best = ties[Math.floor(rng() * ties.length)];
    }

    const teams = Array.from({ length: T }, () => []);
    best.assign.forEach((t, p) => teams[t].push(people[p].id));
    teams.forEach((t) => shuffle(t, rng));               // don't list people in the order the search found them
    return { teams, cost: best.cost, seeds: o.seeds, iterations: o.iterations, alternatives: ranked.length };
  }

  // A player's overall score:
  //   - the mean of the attack / defense / physicality scores that are set; otherwise
  //   - the explicit `overall` (a temporary player who was only given one number); otherwise null ("no score").
  function overall(p) {
    const v = OVERALL_STATS.map((s) => p[s]).filter((x) => x != null);
    if (v.length) return v.reduce((a, b) => a + b, 0) / v.length;
    return p.overall != null ? p.overall : null;
  }

  // For balancing: someone with only an explicit overall counts as that number in attack, defense and physicality.
  function effective(p) {
    if (p.overall == null || OVERALL_STATS.some((s) => p[s] != null)) return p;
    const e = Object.assign({}, p);
    OVERALL_STATS.forEach((s) => { e[s] = p.overall; });
    return e;
  }

  // Per-team figures for display: average of the scores that are set, key players, and the spread between teams.
  function describe(teamsOfPeople, stats) {
    const S = stats || STATS;
    const teams = teamsOfPeople.map((raw) => {
      const members = raw.map(effective);
      const means = {};
      S.forEach((s) => {
        const known = members.map((p) => p[s]).filter((v) => v != null);
        means[s] = known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
      });
      const ov = members.map(overall).filter((v) => v != null);
      const ovMean = ov.length ? ov.reduce((a, b) => a + b, 0) / ov.length : null;
      const ovSd = ov.length ? Math.sqrt(ov.reduce((a, v) => a + (v - ovMean) ** 2, 0) / ov.length) : null;
      return { size: members.length, keys: members.filter((p) => p.key_player).length, means, overall: ovMean, overallSd: ovSd };
    });
    const spread = {};
    S.forEach((s) => {
      const m = teams.map((t) => t.means[s]).filter((v) => v != null);
      spread[s] = m.length > 1 ? Math.max(...m) - Math.min(...m) : 0;
    });
    return { teams, spread, keys: teams.map((t) => t.keys) };
  }

  // Cost of a given split (teams = arrays of ids). Handy for tests and for comparing arrangements.
  function evaluate(people, teams, options) {
    const o = Object.assign({}, DEFAULTS, options || {});
    o.statWeights = Object.assign({}, DEFAULTS.statWeights, (options && options.statWeights) || {});
    const data = prepare(people, o);
    const index = new Map(people.map((p, i) => [p.id, i]));
    const assign = new Array(people.length).fill(0);
    teams.forEach((ids, t) => ids.forEach((id) => { assign[index.get(id)] = t; }));
    return costOf(makeState(data, teams.length, assign), data, o);
  }

  const api = { optimize, describe, evaluate, overall, effective, STATS, OVERALL_STATS, DEFAULTS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.TeamOptimizer = api;
})(typeof window !== "undefined" ? window : this);
