// Tests for static/optimizer.js. Run from the project folder with either:
//   node tests/optimizer.test.js
//   /System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc tests/optimizer.test.js
const TO = (typeof require !== "undefined" && typeof module !== "undefined")
  ? require("../static/optimizer.js")
  : (load("static/optimizer.js"), this.TeamOptimizer);
const out = typeof print !== "undefined" ? print : console.log;

let failed = 0, passed = 0;
const ok = (cond, msg) => { cond ? passed++ : failed++; out((cond ? "PASS " : "FAIL ") + msg); };

// small deterministic RNG for the test data
function rngFor(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function makePeople(n, keys, seed, unsetChance = 0) {
  const r = rngFor(seed), score = () => (r() < unsetChance ? null : 1 + Math.floor(r() * 10));
  const people = Array.from({ length: n }, (_, i) => ({ id: "p" + i, attack: score(), defense: score(), physicality: score(), selfishness: score(), key_player: false }));
  const idx = people.map((_, i) => i).sort(() => r() - 0.5);
  idx.slice(0, keys).forEach((i) => { people[i].key_player = true; });
  return people;
}
const byId = (people) => new Map(people.map((p) => [p.id, p]));
const keyCounts = (res, people) => { const m = byId(people); return res.teams.map((t) => t.filter((id) => m.get(id).key_player).length); };
const sizes = (res) => res.teams.map((t) => t.length);
const idealKeys = (K, T) => { const lo = Math.floor(K / T), hi = Math.ceil(K / T); return (c) => c >= lo && c <= hi; };

// ---- 1. key players are always spread evenly ----
let keyOk = true, sizeOk = true, trials = 0, firstBad = "";
for (const T of [2, 3, 4, 5]) {
  for (let K = 0; K <= 12; K++) {
    for (let trial = 0; trial < 4; trial++) {
      const n = T * 6 - (trial % 3);                         // full teams and teams a little short
      const people = makePeople(n, Math.min(K, n), 1000 * T + 17 * K + trial);
      const res = TO.optimize(people, T, { seeds: 3, iterations: 10 });
      const kc = keyCounts(res, people), ideal = idealKeys(Math.min(K, n), T);
      trials++;
      if (!kc.every(ideal)) { keyOk = false; firstBad = firstBad || `T=${T} K=${K} n=${n} -> ${kc}`; }
      const sz = sizes(res);
      if (Math.max(...sz) - Math.min(...sz) > 1 || sz.reduce((a, b) => a + b) !== n) sizeOk = false;
    }
  }
}
ok(keyOk, `key players spread evenly in ${trials} scenarios (2-5 teams, 0-12 key players)` + (firstBad ? " BAD: " + firstBad : ""));
ok(sizeOk, "team sizes differ by at most 1 and nobody is lost or duplicated");

// the cases from the brief
for (const [T, K, expected] of [[3, 3, "1,1,1"], [3, 6, "2,2,2"], [3, 4, "1,1,2"], [3, 5, "1,2,2"], [2, 5, "2,3"]]) {
  const people = makePeople(18, K, 5000 + K * 31 + T);
  const kc = keyCounts(TO.optimize(people, T), people).sort().join(",");
  ok(kc === expected, `${K} key players on ${T} teams -> ${kc} (never a 2/1/0 style gap)`);
}

// ---- 2. stats are balanced ----
const people18 = makePeople(18, 3, 42);
const res18 = TO.optimize(people18, 3);
const d = TO.describe(res18.teams.map((t) => t.map((id) => byId(people18).get(id))));
// baseline: random splits
const r = rngFor(9); let baseline = 0, base = 0;
for (let i = 0; i < 200; i++) {
  const ids = people18.map((p) => p.id).sort(() => r() - 0.5);
  const teams = [ids.slice(0, 6), ids.slice(6, 12), ids.slice(12)];
  const dd = TO.describe(teams.map((t) => t.map((id) => byId(people18).get(id))));
  baseline += Object.values(dd.spread).reduce((a, b) => a + b, 0); base++;
}
baseline /= base;
const optSpread = Object.values(d.spread).reduce((a, b) => a + b, 0);
out(`   spread of team averages: optimized ${optSpread.toFixed(2)} vs random ${baseline.toFixed(2)}  (${Object.entries(d.spread).map(([k, v]) => k + " " + v.toFixed(2)).join(", ")})`);
ok(optSpread < baseline * 0.25, "optimized teams are far more balanced than random ones");
ok(Math.max(...Object.values(d.spread)) < 0.8, "every stat's team averages are within 0.8 points of each other");

// ---- 3. converged: finds the true optimum on small cases (brute force over every split) ----
let bruteOk = true, bruteInfo = "";
for (let c = 0; c < 6; c++) {
  const T = 2, n = 8, people = makePeople(n, 2 + (c % 3), 777 + c);
  let best = Infinity;
  for (let mask = 0; mask < (1 << n); mask++) {
    const teams = [[], []];
    people.forEach((p, i) => teams[(mask >> i) & 1].push(p.id));
    best = Math.min(best, TO.evaluate(people, teams));
  }
  const got = TO.evaluate(people, TO.optimize(people, T).teams);
  if (got > best + 1e-6) { bruteOk = false; bruteInfo += ` case${c}: got ${got.toFixed(4)} best ${best.toFixed(4)}`; }
}
ok(bruteOk, "matches the brute-force optimum on small cases (8 players, 2 teams)" + bruteInfo);

// ---- 3b. averages only: total points, team size and score spread are not part of the cost ----
ok(TO.rating({ attack: 3, defense: 6, physicality: 9, selfishness: 10 }) === 6 && TO.rating({ attack: 4, defense: null, physicality: 8 }) === 6 && TO.rating({}) === null,
   "rating (used only for the UI's match level) = mean of attack/defense/physicality that are set; selfishness not included");
ok(TO.peak({ attack: 3, defense: 6, physicality: 9, selfishness: 10 }) === 9 && TO.peak({ attack: 4, defense: null, physicality: 2 }) === 4 && TO.peak({ selfishness: 9 }) === null,
   "peak (UI's 'match level (max)') = best of attack/defense/physicality that are set; selfishness not included");
{
  // same team averages, very different distribution inside the teams: the cost is identical (no "uniformity" term)
  const scores = [4, 4, 4, 4, 4, 2, 2, 6, 6, 4];
  const ps = scores.map((v, i) => ({ id: "u" + i, attack: v, defense: v, physicality: v, selfishness: 5, key_player: false }));
  const flat = [["u0", "u1", "u2", "u3", "u4"], ["u5", "u6", "u7", "u8", "u9"]];      // 4,4,4,4,4 | 2,2,6,6,4
  const mixed = [["u0", "u1", "u5", "u7", "u9"], ["u2", "u3", "u4", "u6", "u8"]];     // 4,4,2,6,4 | 4,4,4,2,6
  ok(Math.abs(TO.evaluate(ps, flat) - TO.evaluate(ps, mixed)) < 1e-9, "equal team averages cost the same whatever the spread inside the teams (only the 4 stats are balanced)");
}
{
  // a short team is judged by its AVERAGE, not its total: 17 identical players on 3 teams -> only the size term remains
  const ps = Array.from({ length: 17 }, (_, i) => ({ id: "s" + i, attack: 6, defense: 6, physicality: 6, selfishness: 1, key_player: false }));
  const res = TO.optimize(ps, 3, { seed: 3 });
  ok(sizes(res).slice().sort().join() === "5,6,6" && Math.abs(res.cost - 100 * (2 * (1 / 3) ** 2 + (2 / 3) ** 2)) < 1e-6,
     "17 equal players -> teams 6/6/5 and the cost is just the size term (" + res.cost.toFixed(3) + "): a missing player does not unbalance anything");
}
{
  // same with real differences: sizes 6/6/5 and the averages of all stats stay close (the 5-player team is not weaker or stronger)
  let bias = 0, n = 0;
  for (let c = 0; c < 20; c++) {
    const ps = makePeople(17, 4, 900 + c), by = byId(ps);
    const res = TO.optimize(ps, 3, { seed: c });
    const d = TO.describe(res.teams.map((t) => t.map((id) => by.get(id))));
    const all = ps.reduce((a, p) => a + TO.rating(p), 0) / ps.length;
    const short = d.teams.find((t) => t.size === 5);
    const sr = res.teams.find((t) => t.length === 5).reduce((a, id) => a + TO.rating(by.get(id)), 0) / 5;
    bias += sr - all; n++;
  }
  ok(Math.abs(bias / n) < 0.15, `the 5-player team is neither weaker nor stronger on average (bias ${(bias / n).toFixed(3)})`);
}

// ---- 4. robustness ----
const unset = makePeople(17, 3, 11, 0.4);
const resU = TO.optimize(unset, 3);
ok(Number.isFinite(resU.cost) && sizes(resU).join() === "6,6,5".split(",").sort().reverse().join() || sizes(resU).slice().sort().join() === "5,6,6", "unset scores are handled (sizes " + sizes(resU) + ", cost " + resU.cost.toFixed(3) + ")");
ok(keyCounts(resU, unset).every(idealKeys(3, 3)), "key spread holds with unset scores too");
const few = TO.optimize(makePeople(2, 1, 3), 3);
ok(few.teams.flat().length === 2, "fewer players than teams does not crash");
ok(TO.optimize([], 3).teams.length === 3, "no players -> empty teams");
const same1 = TO.optimize(people18, 3, { seed: 123 }), same2 = TO.optimize(people18, 3, { seed: 123 });
ok(JSON.stringify(same1.teams) === JSON.stringify(same2.teams), "same seed -> same result (reproducible)");
const variety = new Set(Array.from({ length: 12 }, () => JSON.stringify(TO.optimize(people18, 3).teams.map((t) => t.slice().sort())))).size;
ok(variety > 1, `different runs give different (equally good) splits: ${variety} different in 12 runs`);

// ---- 4b. Re-balance: a different split, almost as good, key spread intact ----
{
  const keyOf = (teams) => teams.map((x) => x.slice().sort().join(",")).sort().join("|");
  let changed = 0, near = true, keysKept = true, N = 15;
  for (let c = 0; c < N; c++) {
    const ps = makePeople(18, 3 + (c % 4), 300 + c), by = byId(ps);
    const best = TO.optimize(ps, 3, { seed: c });
    const alt = TO.optimize(ps, 3, { seed: c + 500, exclude: [best.teams] });
    if (keyOf(alt.teams) !== keyOf(best.teams)) changed++;
    if (alt.cost > best.cost + TO.DEFAULTS.varietyTolerance + 1e-9) near = false;
    const kc = alt.teams.map((x) => x.filter((id) => by.get(id).key_player).length);
    if (!kc.every(idealKeys(kc.reduce((a, b) => a + b, 0), 3))) keysKept = false;
  }
  ok(changed >= N - 1, `re-balance (exclude the current teams) returns a different split in ${changed}/${N} cases`);
  ok(near, "the different split costs at most varietyTolerance more than the best");
  ok(keysKept, "and the key players are still spread evenly");
  const two = makePeople(2, 0, 1);
  ok(TO.optimize(two, 2, { exclude: [[[two[0].id], [two[1].id]]] }).teams.flat().length === 2, "re-balance still works when no alternative exists");
}

// ---- 4b. attack-only / defense-only players are spread like the key players ----
{
  let posOk = true, keysStill = true, sizesStill = true, firstBad = "", runs = 0;
  const even = (c) => Math.max(...c) - Math.min(...c) <= 1;
  for (const T of [2, 3, 4]) {
    for (let A = 0; A <= 7; A++) {
      for (let D = 0; D <= 7; D += 2) {
        const n = T * 6 - ((A + D) % 2), r = rngFor(5000 + 100 * T + 10 * A + D);
        const ps = makePeople(n, Math.min(T + (A % 3), n), 7000 + 97 * T + 13 * A + D);
        const order = ps.map((_, i) => i).sort(() => r() - 0.5);
        order.slice(0, A).forEach((i) => { ps[i].position = "attack"; });
        order.slice(A, A + D).forEach((i) => { ps[i].position = "defense"; });
        const by = byId(ps), res = TO.optimize(ps, T, { seeds: 3, iterations: 10, seed: runs });
        const count = (pos) => res.teams.map((t) => t.filter((id) => by.get(id).position === pos).length);
        const ac = count("attack"), dc = count("defense"), kc = keyCounts(res, ps);
        runs++;
        if (!even(ac) || !even(dc)) { posOk = false; firstBad = firstBad || `T=${T} A=${A} D=${D} -> att ${ac} def ${dc}`; }
        if (!even(kc)) keysStill = false;
        if (!even(sizes(res))) sizesStill = false;
      }
    }
  }
  ok(posOk, `attack-only and defense-only players are spread evenly in all ${runs} scenarios` + (firstBad ? ` (first bad: ${firstBad})` : ""));
  ok(keysStill, "with positions set, the key players are still spread evenly");
  ok(sizesStill, "with positions set, team sizes stay even");
  const three = makePeople(18, 3, 4242);
  ["p0", "p1", "p2"].forEach((id) => { three.find((p) => p.id === id).position = "attack"; });
  const d = TO.describe([three.slice(0, 9), three.slice(9)]);
  ok(d.teams[0].attackers === 3 && d.teams[1].attackers === 0 && d.teams[0].defenders === 0, "describe() counts attack-only / defense-only players per team");
  ok(TO.evaluate(three, [three.slice(0, 9).map((p) => p.id), three.slice(9).map((p) => p.id)]) > 500,
     "3 attack-only players on one team out of two costs at least positionWeight");
}

// ---- 5. speed ----
const big = makePeople(25, 5, 99);
const t0 = Date.now(); TO.optimize(big, 3); const ms = Date.now() - t0;
ok(ms < 2000, `25 players / 3 teams / 8 seeds x 40 iterations took ${ms} ms`);

out(`\n${passed} passed, ${failed} failed`);
if (failed && typeof process !== "undefined") process.exit(1);
