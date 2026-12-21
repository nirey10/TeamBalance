(() => {
  "use strict";

  const PLAYER_STATS = ["attack", "defense", "physicality", "selfishness"];
  const KEEPER_STATS = ["goalkeeping", "foot"];
  const STAT_LABELS = { goalkeeping: "Goalkeeping", foot: "Foot", overall: "Overall" };
  // team colors, in order: 3 teams -> yellow, blue, red
  const TEAM_STYLES = [
    { name: "Yellow", bg: "#facc15", fg: "#1c2233", emoji: "🟨" },
    { name: "Blue",   bg: "#2563eb", fg: "#ffffff", emoji: "🟦" },
    { name: "Red",    bg: "#dc2626", fg: "#ffffff", emoji: "🟥" },
    { name: "Black",  bg: "#111827", fg: "#ffffff", emoji: "⬛" },
    { name: "White",  bg: "#ffffff", fg: "#1c2233", emoji: "⬜" },
  ];
  const teamStyle = (t) => TEAM_STYLES[t % TEAM_STYLES.length];

  const state = { players: [], settings: { num_teams: 2, team_size: 5 } };

  const $ = (sel) => document.querySelector(sel);
  const el = (tag, props = {}, children = []) => {
    const { dataset, ...rest } = props;          // `dataset` is read-only, so copy its keys one by one
    const node = Object.assign(document.createElement(tag), rest);
    if (dataset) Object.assign(node.dataset, dataset);
    for (const c of [].concat(children)) node.append(c);
    return node;
  };

  // small localStorage helper (UI-only state: current tab, last pasted text, current teams)
  const LS = {
    get(key, fallback) {
      try { const v = localStorage.getItem("teambalance." + key); return v == null ? fallback : JSON.parse(v); }
      catch { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem("teambalance." + key, JSON.stringify(value)); } catch { /* ignore */ }
    },
  };

  // ---------- "are you sure?" dialog ----------
  function ask({ title, message, yes = "Delete", danger = true }) {
    return new Promise((resolve) => {
      const dlg = $("#confirmDialog");
      $("#confirmTitle").textContent = title;
      $("#confirmText").textContent = message;
      const yesBtn = $("#confirmYes");
      yesBtn.textContent = yes;
      yesBtn.className = "btn " + (danger ? "btn-danger" : "btn-primary");
      const form = dlg.querySelector("form");
      let settled = false;
      const done = (answer) => {
        if (settled) return;
        settled = true;
        form.removeEventListener("submit", onSubmit);
        dlg.removeEventListener("close", onClose);
        resolve(answer);
      };
      const onSubmit = (e) => done(!!e.submitter && e.submitter.value === "yes");  // clicked a button
      const onClose = () => done(false);                                            // Esc / closed otherwise = "no"
      form.addEventListener("submit", onSubmit);
      dlg.addEventListener("close", onClose);
      dlg.showModal();
    });
  }

  // ---------- persistence (players.csv via the API) ----------
  const saveStatus = $("#saveStatus");
  let saveTimer = null;

  function setStatus(text, isError = false) {
    saveStatus.textContent = text;
    saveStatus.classList.toggle("error", isError);
  }

  let version = null;      // version of players.csv this page is based on
  let saving = false;      // only one save request in flight at a time
  let dirty = false;
  let conflict = false;

  function scheduleSave() {
    if (conflict) return;
    setStatus("Saving…");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 350);
  }

  async function flushSave() {
    if (saving) { dirty = true; return; }   // a save is running: re-save right after it finishes
    saving = true; dirty = false;
    try {
      const res = await fetch("/api/players", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version, players: state.players }),
      });
      if (res.status === 409) {
        conflict = true;
        setStatus("⚠ List changed elsewhere — reload the page", true);
        const reload = await ask({
          title: "The list changed elsewhere",
          message: "The player list was changed in another tab or by an import. Reload to get the latest list? " +
                   "Your last edit on this page will be lost.",
          yes: "Reload", danger: false,
        });
        if (reload) location.reload();
        return;
      }
      if (!res.ok) throw new Error();
      version = (await res.json()).version;
      setStatus(dirty ? "Saving…" : "✓ All changes saved");
    } catch {
      setStatus("⚠ Could not save", true);
    } finally {
      saving = false;
      if (dirty && !conflict) flushSave();
    }
  }

  // ---------- helpers ----------
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const displayName = (p) => p.name.trim() || "Unnamed";
  const outfield = () => state.players.filter((p) => p.role !== "goalkeeper");
  let guests = {};   // temporary people ("חבר עידו") for today's teams only: id -> {id, name, guest: true}
  const personById = (id) => state.players.find((p) => p.id === id) || guests[id];
  const findByName = (name) => state.players.find((p) => p.name.trim() === name);

  function newPerson(role, name = "") {
    return {
      id: newId(), name, role,
      goalkeeping: null, foot: null, attack: null, defense: null, physicality: null, selfishness: null,
      key_player: false,
    };
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // ---------- tabs ----------
  function showTab(name) {
    document.querySelectorAll(".tab").forEach((t) => {
      const active = t.dataset.tab === name;
      t.classList.toggle("active", active);
      t.setAttribute("aria-selected", active);
    });
    $("#tab-teams").hidden = name !== "teams";
    $("#tab-players").hidden = name !== "players";
    LS.set("tab", name);
    if (name === "teams") { pruneTeams(); renderTeams(); }
  }
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab)));

  // =====================================================================
  //  PLAYERS TAB
  // =====================================================================
  function addPerson(role) {
    const p = newPerson(role);
    state.players.push(p);
    render(p.id);
    scheduleSave();
  }

  // ---- stat widgets -------------------------------------------------------------
  const NEGATIVE_STATS = new Set(["selfishness"]);              // higher = worse
  const STAT_HINTS = { selfishness: "lower is better" };

  // good stats: light blue -> green. selfishness (bad): soft rose -> deep red.
  function statColor(stat, v) {
    if (v == null) return "#94a3b8";
    const t = (v - 1) / 9;
    return NEGATIVE_STATS.has(stat)
      ? `hsl(352, ${60 + t * 15}%, ${74 - t * 28}%)`
      : `hsl(${Math.round(205 - t * 60)}, 62%, ${60 - t * 20}%)`;
  }

  // One row: label | 10 clickable segments | value.  Click a segment to set it, click it again to clear.
  // Keyboard: focus the bar, then ← → to change, Backspace/Delete to clear.
  function statRow(stat, get, set, opts = {}) {
    const neg = NEGATIVE_STATS.has(stat);
    const label = el("span", { className: "stat-label", textContent: STAT_LABELS[stat] || stat });
    if (STAT_HINTS[stat]) label.append(el("small", { textContent: STAT_HINTS[stat] }));

    const bar = el("div", { className: "rating", tabIndex: 0, role: "radiogroup" });
    bar.setAttribute("aria-label", stat);
    const num = el("span", { className: "num" });
    const row = el("div", { className: "stat-row" + (neg ? " neg" : "") }, [label, bar, num]);

    const segs = [];
    for (let i = 1; i <= 10; i++) {
      const seg = el("button", { type: "button", className: "seg", title: String(i), tabIndex: -1 });
      seg.setAttribute("role", "radio");
      seg.addEventListener("click", () => update(get() === i ? null : i));
      segs.push(seg);
      bar.append(seg);
    }

    function paint() {
      const v = get() == null ? null : get();
      row.style.setProperty("--c", statColor(stat, v));
      segs.forEach((seg, k) => {
        seg.classList.toggle("on", v !== null && k < Math.round(v));
        seg.setAttribute("aria-checked", v === k + 1);
      });
      num.textContent = v === null ? "–" : opts.format ? opts.format(v) : v;
      num.classList.toggle("unset", v === null);
      row.classList.toggle("readonly", !!(opts.readonly && opts.readonly()));
    }
    function update(v) {
      if (opts.readonly && opts.readonly()) return;       // e.g. overall is calculated from the categories
      set(v); paint();
    }

    bar.addEventListener("keydown", (e) => {
      const v = get() == null ? null : get();
      if (e.key === "ArrowRight" || e.key === "ArrowUp") update(v === null ? 1 : Math.min(10, v + 1));
      else if (e.key === "ArrowLeft" || e.key === "ArrowDown") update(v === null ? null : Math.max(1, v - 1));
      else if (e.key === "Backspace" || e.key === "Delete") update(null);
      else if (/^[0-9]$/.test(e.key)) update(e.key === "0" ? 10 : Number(e.key));
      else return;
      e.preventDefault();
    });

    paint();
    row.repaint = paint;
    return row;
  }

  // ---- overall score badge (shown next to every player) ----
  const fmtOvr = (v) => (v == null ? "–" : v.toFixed(1));
  function paintOvr(node, person) {
    const v = TeamOptimizer.overall(person);
    const fromCats = TeamOptimizer.OVERALL_STATS.some((s) => person[s] != null);
    node.textContent = fmtOvr(v);
    node.classList.toggle("none", v == null);
    node.style.setProperty("--c", statColor("overall", v));
    node.title = v == null ? "No overall score yet"
      : fromCats ? "Overall = mean of the attack, defense and physicality scores that are set"
      : "Overall score entered for today";
  }
  function ovrEl(person) {
    const node = el("span", { className: "ovr" + (person.guest ? " editable" : "") });
    paintOvr(node, person);
    if (person.guest) node.title += " — click to change";
    return node;
  }

  // star button for "key player"
  function keyButton(get, set) {
    const btn = el("button", { type: "button", className: "key-btn", title: "Mark as a key player" });
    function paint() {
      const on = !!get();
      btn.classList.toggle("on", on);
      btn.setAttribute("aria-pressed", on);
      btn.textContent = on ? "⭐ Key player" : "☆ Key player";
    }
    btn.addEventListener("click", () => { set(!get()); paint(); });
    paint();
    return btn;
  }

  function card(player) {
    const isKeeper = player.role === "goalkeeper";
    let article = null, ovrNode = null;

    const name = el("input", {
      className: "name-input", type: "text", placeholder: "Name…", value: player.name, maxLength: 60, dir: "auto",
    });
    name.addEventListener("input", () => {
      player.name = name.value;
      scheduleSave();
    });

    const del = el("button", { className: "icon-btn danger", type: "button", textContent: "🗑", title: "Remove" });
    del.addEventListener("click", async () => {
      const who = player.name.trim() || "this " + (isKeeper ? "goalkeeper" : "player");
      const sure = await ask({
        title: `Delete ${isKeeper ? "goalkeeper" : "player"}?`,
        message: `Are you sure you want to delete ${who}? This permanently removes them and their scores.`,
        yes: "Yes, delete",
      });
      if (!sure) return;
      state.players = state.players.filter((p) => p.id !== player.id);
      render();
      scheduleSave();
    });

    const head = el("div", { className: "card-head" }, [name]);
    if (!isKeeper) {
      ovrNode = ovrEl(player);
      head.append(ovrNode, keyButton(
        () => player.key_player,
        (v) => { player.key_player = v; article.classList.toggle("key", v); scheduleSave(); },
      ));
    }
    head.append(del);

    const stats = el("div", { className: "stat-rows" });
    (isKeeper ? KEEPER_STATS : PLAYER_STATS).forEach((st) =>
      stats.append(statRow(st, () => player[st], (v) => {
        player[st] = v;
        if (ovrNode) paintOvr(ovrNode, player);
        scheduleSave();
      })));

    article = el("article", {
      className: "card" + (!isKeeper && player.key_player ? " key" : ""),
      dataset: { id: player.id },
    }, [head, stats]);
    return article;
  }

  function fillList(container, people, emptyText) {
    container.replaceChildren();
    if (!people.length) container.append(el("div", { className: "empty", textContent: emptyText }));
    people.forEach((p) => container.append(card(p)));
  }

  function render(focusId = null, focusName = true) {
    const players = outfield();
    const keepers = state.players.filter((p) => p.role === "goalkeeper");
    fillList($("#playersList"), players, "No players yet — click “Add player”.");
    fillList($("#keepersList"), keepers, "No goalkeepers yet — click “Add goalkeeper”.");
    $("#playersCount").textContent = players.length;
    $("#keepersCount").textContent = keepers.length;
    $("#totalCount").textContent = state.players.length;
    renderSummary();

    if (focusId) {
      const c = document.querySelector(`[data-id="${focusId}"]`);
      if (c) {
        c.scrollIntoView({ block: "nearest", behavior: "smooth" });
        if (focusName) c.querySelector(".name-input").focus();
      }
    }
  }

  document.querySelectorAll("[data-add]").forEach((btn) =>
    btn.addEventListener("click", () => addPerson(btn.dataset.add))
  );

  // =====================================================================
  //  SETTINGS
  // =====================================================================
  const settingsDialog = $("#settingsDialog");

  function renderSummary() {
    const { num_teams: n, team_size: size } = state.settings;
    $("#summary").textContent =
      `${n} teams × ${size} players` + (teams ? ` · ${teams.flat().length} playing today` : "");
  }

  $("#settingsBtn").addEventListener("click", () => {
    $("#numTeams").value = state.settings.num_teams;
    $("#teamSize").value = state.settings.team_size;
    settingsDialog.showModal();
  });

  $("#settingsForm").addEventListener("submit", async (e) => {
    if (e.submitter && e.submitter.value !== "save") return;
    state.settings = {
      num_teams: Math.max(1, Math.min(50, parseInt($("#numTeams").value, 10) || 1)),
      team_size: Math.max(1, Math.min(50, parseInt($("#teamSize").value, 10) || 1)),
    };
    renderSummary();
    if (createDialog.open) renderParsePreview();
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state.settings),
      });
      if (!res.ok) throw new Error();
      setStatus("✓ Settings saved");
    } catch {
      setStatus("⚠ Could not save settings", true);
    }
  });

  // =====================================================================
  //  TEAMS TAB: current teams (editable)
  // =====================================================================
  let teams = null;      // array of arrays of player ids; everyone playing today is in exactly one team
  let edited = false;    // true once the user changed the random result by hand
  let selectedId = null; // currently click-selected person

  (function restoreSession() {
    const s = LS.get("session", null);
    if (s && Array.isArray(s.teams)) { teams = s.teams; edited = !!s.edited; guests = s.guests || {}; }
  })();

  function saveSession() {
    LS.set("session", teams ? { teams, guests, edited } : null);
  }

  // drop people that were deleted / turned into goalkeepers since the teams were made
  function pruneTeams() {
    if (!teams) return;
    const valid = new Set([...outfield().map((p) => p.id), ...Object.keys(guests)]);
    teams = teams.map((t) => t.filter((id) => valid.has(id)));
  }

  function locate(id) {
    for (let t = 0; t < teams.length; t++) {
      const pos = teams[t].indexOf(id);
      if (pos !== -1) return { team: t, pos };
    }
    return null;
  }

  function swapPeople(a, b) {
    const la = locate(a), lb = locate(b);
    if (!la || !lb) return;
    teams[la.team][la.pos] = b;
    teams[lb.team][lb.pos] = a;
    markEdited();
  }

  function moveTo(id, dest, pos = null) { // dest: team index, pos: insert position (default: end)
    const loc = locate(id);
    if (!loc || dest === loc.team) return;
    teams[loc.team].splice(loc.pos, 1);
    if (pos === null) teams[dest].push(id);
    else teams[dest].splice(pos, 0, id);
    markEdited();
  }

  // Dropping / clicking a person on another person:
  //  - same team            -> swap places (reorder)
  //  - their team is FULL   -> replace them: the two swap teams
  //  - their team has room  -> the person simply joins that team (no one is displaced)
  function dropOnPerson(id, targetId) {
    const from = locate(id), to = locate(targetId);
    if (!from || !to || id === targetId) return renderTeams();
    const full = teams[to.team].length >= state.settings.team_size;
    if (from.team === to.team || full) swapPeople(id, targetId);
    else moveTo(id, to.team, to.pos);
  }

  function markEdited() { edited = true; selectedId = null; saveSession(); renderTeams(); }

  // Split everyone into the configured number of teams with the optimizer (static/optimizer.js):
  // balances attack / defense / physicality / selfishness across teams and spreads the key players.
  // Short on players? No problem: e.g. 16 players in 3 teams -> 6 / 5 / 5.
  function buildTeams(ids, options = {}) {
    const people = ids.map(personById).filter(Boolean);
    teams = TeamOptimizer.optimize(people, state.settings.num_teams, options).teams;
    edited = false;
    selectedId = null;
    saveSession();
    renderTeams();
    renderSummary();
  }

  async function reshuffle() {
    pruneTeams();
    const ids = teams.flat();
    if (!ids.length) return;
    if (edited && !(await ask({
      title: "Re-balance the teams?",
      message: "Your manual changes to the current teams will be lost.",
      yes: "Re-balance", danger: false,
    }))) return;
    buildTeams(ids, { exclude: [teams] });      // always a different split than the one on screen, almost as good
  }

  function guestTitle(p) {
    const given = PLAYER_STATS.filter((st) => p[st] != null).map((st) => `${st} ${p[st]}`);
    const o = TeamOptimizer.overall(p);
    return "Temporary — not in the Players list" +
      (given.length ? ` · one-time scores: ${given.join(", ")}` : "") +
      (o != null ? ` · overall ${fmtOvr(o)}` : " · no score") + " · click the score to change it";
  }

  function personEl(id) {
    const p = personById(id);
    const node = el("li", {
      className: "person" + (id === selectedId ? " selected" : "") + (p.guest ? " guest" : ""),
      draggable: true,
      title: p.guest ? guestTitle(p) : "In the Players list",
    }, [el("span", { className: "pname", textContent: displayName(p), dir: "auto" })]);
    node.dataset.id = id;
    node.append(ovrEl(p));
    if (p.key_player) node.append(el("span", { className: "star", title: "Key player", textContent: "⭐" }));
    node.append(el("span", {
      className: "pill " + (p.guest ? "temp" : "saved"),
      textContent: p.guest ? "temp" : "in list",
    }));
    return node;
  }

  // ---- balance display ----
  const STAT_LABEL = { attack: "ATK", defense: "DEF", physicality: "PHY", selfishness: "SELF" };
  const fmt = (v) => (v == null ? "–" : v.toFixed(1));

  function teamStatsEl(members) {
    const d = TeamOptimizer.describe([members.map(personById).filter(Boolean)]).teams[0];
    const box = el("div", { className: "team-stats", title: "Team average of each stat (only scores that are set)" });
    TeamOptimizer.STATS.forEach((s) => box.append(el("span", {
      className: "tstat" + (s === "selfishness" ? " neg" : ""),
    }, [el("b", { textContent: STAT_LABEL[s] }), ` ${fmt(d.means[s])}`])));
    box.append(el("span", { className: "tstat key", title: "Key players in this team", textContent: `⭐ ${d.keys}` }));
    box.append(el("div", {
      className: "team-ovr",
      title: "Overall = mean of attack, defense, physicality. ± is how spread out the players' overall scores are inside the team (standard deviation) — the optimizer wants it similar in every team.",
    }, [el("b", { textContent: "OVR" }), ` ${fmt(d.overall)}`, el("span", { className: "sep", textContent: "·" }), el("b", { textContent: "spread ±" }), `${fmt(d.overallSd)}`]));
    return box;
  }

  // ---- scoreboard: big total per team + the level of the match, to anticipate how good the game will be ----
  // Team total = sum of the players' overall scores; level = average overall of everybody playing (scale 1-10).
  const LEVELS = [
    [3.5, "Relaxed kickabout"], [5, "Casual game"], [6.5, "Competitive game"], [8, "High-level game"], [11, "Elite game"],
  ];
  function evenness(gap) {
    return gap < 0.3 ? ["Very even match", "great"] : gap < 0.7 ? ["Fairly even match", "good"] : ["Uneven match", "bad"];
  }
  function scoreboardEl() {
    const rows = teams.map((ids) => ids.map(personById).filter(Boolean).map((p) => TeamOptimizer.overall(p)));
    const scored = rows.map((r) => r.filter((v) => v != null));
    const all = scored.flat();
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    const level = all.length ? sum(all) / all.length : null;
    const missing = rows.flat().length - all.length;
    const avgs = scored.map((r) => (r.length ? sum(r) / r.length : null));
    const known = avgs.filter((v) => v != null);
    const gap = known.length > 1 ? Math.max(...known) - Math.min(...known) : 0;
    const [evenText, evenClass] = evenness(gap);

    const board = el("div", { className: "scoreboard" });
    const levelName = level == null ? "No scores yet" : LEVELS.find(([max]) => level < max)[1];
    const meter = el("div", { className: "sb-meter" }, [el("span", { className: "sb-marker" })]);
    if (level != null) meter.firstChild.style.left = `${Math.max(0, Math.min(100, ((level - 1) / 9) * 100))}%`;
    board.append(el("div", { className: "sb-level", title: "Average overall score of everybody playing (1–10)" }, [
      el("div", { className: "sb-label", textContent: "Match level" }),
      el("div", { className: "sb-big", textContent: level == null ? "–" : level.toFixed(1) }),
      el("div", { className: "sb-sub", textContent: levelName }),
      meter,
    ]));

    const row = el("div", { className: "sb-teams" });
    teams.forEach((_, t) => {
      const c = teamStyle(t), total = sum(scored[t]);
      if (t > 0) row.append(el("span", { className: "sb-vs", textContent: "vs" }));
      const box = el("div", {
        className: "sb-team", title: `Sum of the overall scores of the ${scored[t].length} players with a score`,
      }, [
        el("div", { className: "sb-name", style: `background:${c.bg};color:${c.fg}`, textContent: `${c.emoji} ${c.name}` }),
        el("div", { className: "sb-total", textContent: total.toFixed(1) }),
        el("div", { className: "sb-avg", textContent: `avg ${fmtOvr(avgs[t])} · ${rows[t].length} players` }),
      ]);
      row.append(box);
    });
    board.append(row);

    const foot = el("div", { className: "sb-foot" }, [
      el("span", { className: `sb-even ${evenClass}`, textContent: `${evenText} · gap ${gap.toFixed(1)} avg points` }),
    ]);
    if (missing) foot.append(el("span", {
      className: "sb-missing", textContent: `⚠ ${missing} player${missing > 1 ? "s" : ""} without a score not counted`,
    }));
    board.append(foot);
    return board;
  }

  function renderTeams() {
    const grid = $("#teamsGrid");
    const msg = $("#teamsMessage");
    grid.replaceChildren(); msg.replaceChildren();

    $("#teamsEmpty").hidden = !!teams;
    $("#teamsView").hidden = !teams;
    renderSummary();
    if (!teams) return;

    const sel = selectedId && personById(selectedId);
    msg.append(el("p", {
      className: "hint" + (sel ? " active" : ""),
      textContent: sel
        ? `Selected ${displayName(sel)} — click a person to replace them (full team) or join their team, or click a team to move there.`
        : "Edit teams: drag a person onto someone — in a full team they replace each other, otherwise the person just joins that team. " +
          "Drop on a team's header to move there. You can also click a person, then click the target.",
    }));

    const everyone = teams.flat().map(personById).filter(Boolean);
    const tempN = everyone.filter((p) => p.guest).length;
    const keyN = everyone.filter((p) => p.key_player).length;
    msg.append(el("div", { className: "legend" }, [
      el("span", { className: "pill saved", textContent: "in list" }),
      ` ${everyone.length - tempN} in the Players list`,
      el("span", { className: "pill temp", textContent: "temp" }),
      ` ${tempN} temporary (not saved)`,
      el("span", { className: "star", textContent: "⭐" }),
      ` ${keyN} key player${keyN === 1 ? "" : "s"}`,
    ]));

    msg.append(scoreboardEl());

    teams.forEach((members, t) => {
      const c = teamStyle(t);
      const team = el("div", { className: "team zone" }, [
        el("h4", { style: `background:${c.bg};color:${c.fg}`, className: c.name === "White" ? "light" : "" }, [
          el("span", { textContent: `Team ${t + 1} · ${c.name}` }),
          el("span", { textContent: members.length }),
        ]),
        teamStatsEl(members),
        el("ul", {}, members.map((id) => personEl(id))),
      ]);
      if (!members.length) team.querySelector("ul").append(el("li", { className: "drop-hint", textContent: "Drop a player here" }));
      team.dataset.dest = t;
      grid.append(team);
    });
  }

  // A temporary player always has a score: old sessions without one get the average (or what their categories give)
  function normalizeGuests() {
    Object.values(guests).forEach((g) => {
      if (g.overall == null) { const cur = TeamOptimizer.overall(g); g.overall = cur != null ? cur : defaultOverall(); }
    });
  }

  const guestDialog = $("#guestDialog");
  function openGuestScore(id) {
    const g = guests[id];
    if (!g) return;
    normalizeGuests();
    $("#guestTitle").textContent = `Score for ${displayName(g)}`;
    const changed = () => { saveSession(); renderTeams(); };
    $("#guestBody").replaceChildren(scoreEditor(
      g, g, defaultOverall(), changed,
      keyButton(() => g.key_player, (v) => { g.key_player = v; changed(); }),
    ));
    guestDialog.showModal();
  }
  $("#guestDone").addEventListener("click", () => guestDialog.close());

  // click-to-select / click-to-target
  const teamsView = $("#teamsView");
  teamsView.addEventListener("click", (e) => {
    const badge = e.target.closest(".ovr.editable");
    if (badge) { openGuestScore(badge.closest(".person").dataset.id); return; }
    const person = e.target.closest(".person");
    const zone = e.target.closest(".zone");
    if (person) {
      const id = person.dataset.id;
      if (selectedId === null) selectedId = id;
      else if (selectedId === id) selectedId = null;
      else return dropOnPerson(selectedId, id);
      return renderTeams();
    }
    if (zone && selectedId !== null) return moveTo(selectedId, Number(zone.dataset.dest));
    if (selectedId !== null) { selectedId = null; renderTeams(); }
  });

  // drag & drop
  let dragId = null;
  teamsView.addEventListener("dragstart", (e) => {
    const person = e.target.closest(".person");
    if (!person) return;
    dragId = person.dataset.id;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", dragId);
    person.classList.add("dragging");
  });
  teamsView.addEventListener("dragend", () => {
    dragId = null;
    teamsView.querySelectorAll(".dragging, .over").forEach((n) => n.classList.remove("dragging", "over"));
  });
  teamsView.addEventListener("dragover", (e) => {
    if (!dragId) return;
    const target = e.target.closest(".person, .zone");
    if (!target) return;
    e.preventDefault();
    teamsView.querySelectorAll(".over").forEach((n) => n.classList.remove("over"));
    target.classList.add("over");
  });
  teamsView.addEventListener("drop", (e) => {
    if (!dragId) return;
    const person = e.target.closest(".person");
    const zone = e.target.closest(".zone");
    if (!person && !zone) return;
    e.preventDefault();
    const id = dragId;
    dragId = null;
    if (person) dropOnPerson(id, person.dataset.id);
    else moveTo(id, Number(zone.dataset.dest));
  });

  $("#reshuffleBtn").addEventListener("click", reshuffle);

  // WhatsApp-ready text, e.g.
  //   קבוצה 1 🟨
  //   1.ארצי
  //   2.חשאי
  function teamsText() {
    return teams.map((members, t) => {
      const lines = members.map((id, i) => `${i + 1}.${displayName(personById(id))}`);
      return [`קבוצה ${t + 1} ${teamStyle(t).emoji}`, ...lines].join("\n");
    }).join("\n\n");
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {                                   // fallback for browsers without the async clipboard API
      const ta = el("textarea", { value: text });
      ta.style.cssText = "position:fixed;opacity:0;top:0;left:0";
      document.body.append(ta);
      ta.select();
      const done = document.execCommand("copy");
      ta.remove();
      if (!done) throw new Error("copy failed");
    }
  }

  let copyTimer = null;
  $("#copyBtn").addEventListener("click", async () => {
    pruneTeams();
    if (!teams) return;
    const btn = $("#copyBtn");
    try {
      await copyText(teamsText());
      btn.textContent = "✓ Copied!";
    } catch {
      btn.textContent = "⚠ Couldn't copy";
    }
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { btn.textContent = "📋 Copy for WhatsApp"; }, 2000);
  });

  // =====================================================================
  //  CREATE TEAMS: paste the list -> parse -> split
  // =====================================================================
  const createDialog = $("#createDialog");
  let parsed = [];            // entries found under "רשימה עדכנית": {name, temporary}
  let foundMarker = true;
  let excluded = new Set();   // names the user clicked away
  let overrides = {};         // per pasted name: { matchId, save, open, key, scores } -- today only, never in the CSV
  let parseSeq = 0;
  let parseTimer = null;

  function override(name) {
    if (!overrides[name]) overrides[name] = { matchId: null, save: false, open: false, key: false, overall: defaultOverall(), scores: {} };
    return overrides[name];
  }
  // ---- temporary players: ONE overall score, never empty ----
  // The default is the average overall of the players in the list; it can be changed (bar, or type a number such as 6.5).
  function defaultOverall() {
    const v = outfield().map((p) => TeamOptimizer.overall(p)).filter((x) => x != null);
    return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : 5.5;
  }
  const fmtNum = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

  // bar + number box + "reset to average", shared by the create dialog and the Teams tab.
  // opts.readonly(): true while the overall is calculated from category scores (then it can't be edited directly).
  function overallEditor(get, set, def, onChange, opts = {}) {
    const readonly = opts.readonly || (() => false);
    const box = el("div", { className: "overall-editor" });
    const num = el("input", { type: "number", className: "ovr-input", min: 1, max: 10, step: 0.1, title: "Overall score, 1–10 (decimals allowed)" });
    const hint = el("span", { className: "muted small" });
    const reset = el("button", { type: "button", className: "link", textContent: "Reset to average" });

    const row = statRow("overall", get, (v) => { set(v == null ? def : v); sync(); }, { format: fmtNum, readonly });   // same segment again = back to the default
    function sync() {
      row.repaint();
      const ro = readonly();
      num.disabled = ro;
      if (document.activeElement !== num) num.value = fmtNum(get());
      const isDef = Math.abs(get() - def) < 1e-9;
      reset.hidden = ro || isDef;
      hint.textContent = ro ? "calculated from the categories"
        : isDef ? `default: average of the players (${def.toFixed(1)})` : `average of the players is ${def.toFixed(1)}`;
      onChange();
    }
    num.addEventListener("input", () => {
      const v = parseFloat(num.value);
      if (Number.isFinite(v)) { set(Math.max(1, Math.min(10, Math.round(v * 10) / 10))); sync(); }
    });
    num.addEventListener("change", () => { num.blur(); sync(); });
    reset.addEventListener("click", () => { set(def); sync(); });

    box.append(row, num, reset, hint);
    box.sync = sync;
    num.value = fmtNum(get());
    sync();
    return box;
  }

  // Score of a temporary player: an overall number (always there, default = average) and, optionally, categories.
  // holder: has `.overall`; scores: object with attack/defense/physicality/selfishness (null = unset).
  // Set any of attack/defense/physicality and the overall is calculated from them (and the optimizer uses them).
  function scoreEditor(holder, scores, def, onChange, keyBtn) {
    const hasCats = () => TeamOptimizer.OVERALL_STATS.some((k) => scores[k] != null);
    const shown = () => (hasCats() ? TeamOptimizer.overall(scores) : holder.overall);
    let open = hasCats();
    const toggle = el("button", { type: "button", className: "btn btn-small" });
    const catBox = el("div", { className: "stat-rows" });
    const paintToggle = () => {
      toggle.textContent = (open ? "▾ " : "▸ ") + "Set categories" + (hasCats() ? " ✓" : " (optional, balances better)");
    };
    const ed = overallEditor(shown, (v) => { holder.overall = v; }, def, () => { paintToggle(); onChange(); }, { readonly: hasCats });
    PLAYER_STATS.forEach((st) => catBox.append(statRow(
      st, () => (scores[st] == null ? null : scores[st]), (v) => { scores[st] = v; ed.sync(); },
    )));
    catBox.hidden = !open;
    toggle.addEventListener("click", () => { open = !open; catBox.hidden = !open; paintToggle(); });
    paintToggle();

    return el("div", { className: "score-editor" }, [
      el("p", { className: "muted small", textContent: "Today only, never saved. An overall score is enough — starts at the average of the players. For better balancing you can also set the categories; the overall is then calculated from them." }),
      ed,
      el("div", { className: "score-actions" }, [toggle, keyBtn]),
      catBox,
    ]);
  }

  // ---- typo helper: closest known player name ----
  function editDistance(a, b) {
    const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
    }
    return dp[a.length][b.length];
  }

  function suggestFor(name, takenIds) {
    const clean = (s) => s.replace(/\s+/g, "");
    const a = clean(name);
    let best = null;
    state.players.forEach((p) => {
      if (takenIds.has(p.id)) return;
      const b = clean(p.name.trim());
      if (!b) return;
      const d = editDistance(a, b);
      const limit = Math.max(a.length, b.length) <= 4 ? 1 : 2;
      if (d <= limit && (!best || d < best.d)) best = { p, d };
    });
    return best ? best.p : null;
  }

  // Each pasted entry becomes: existing (known player), goalkeeper, guest ("חבר ..."), or new (unrecognized).
  // An unrecognized name can be corrected to a known player ("matched").
  function previewItems() {
    return parsed.map(({ name, temporary }) => {
      const off = excluded.has(name);
      if (temporary) return { name, label: name, status: "guest", player: null, matched: false, off };
      let player = findByName(name);
      let matched = false;
      const ov = overrides[name];
      if (!player && ov && ov.matchId) {
        player = state.players.find((p) => p.id === ov.matchId) || null;
        matched = !!player;
      }
      const status = !player ? "new" : player.role === "goalkeeper" ? "goalkeeper" : "existing";
      return { name, label: player ? displayName(player) : name, status, player, matched, off };
    });
  }
  const playingItems = () => previewItems().filter((i) => i.status !== "goalkeeper" && !i.off);

  function detailRow(i, taken) {
    const ov = override(i.name);
    const head = el("div", { className: "detail-head" });
    head.append(el("strong", { textContent: i.name, dir: "auto" }));

    if (i.matched) {
      head.append(el("span", { className: "badge ok", textContent: `→ corrected to ${i.label}` }));
      const undo = el("button", { type: "button", className: "link", textContent: "Undo" });
      undo.addEventListener("click", () => { ov.matchId = null; renderParsePreview(); });
      head.append(undo);
    } else {
      head.append(el("span", {
        className: "badge " + (i.status === "guest" ? "guest" : "warn"),
        textContent: i.status === "guest" ? "guest (temporary)" : "not recognized",
      }));
    }

    if (i.status === "new") {
      const guess = suggestFor(i.name, taken);
      if (guess) {
        const b = el("button", { type: "button", className: "btn btn-small", textContent: `Did you mean “${displayName(guess)}”?` });
        b.addEventListener("click", () => { ov.matchId = guess.id; renderParsePreview(); });
        head.append(b);
      }
      const pick = el("select", { className: "match", dir: "auto", title: "Correct a typo: use an existing player instead" });
      pick.append(el("option", { value: "", textContent: "Correct to an existing player…" }));
      state.players.slice().sort((a, b) => a.name.localeCompare(b.name, "he")).forEach((p) => {
        pick.append(el("option", {
          value: p.id, disabled: taken.has(p.id),
          textContent: displayName(p) + (p.role === "goalkeeper" ? " 🧤" : "") + (taken.has(p.id) ? " (already in the list)" : ""),
        }));
      });
      pick.addEventListener("change", () => { ov.matchId = pick.value || null; renderParsePreview(); });
      head.append(pick);

      const save = el("input", { type: "checkbox", checked: ov.save });
      save.addEventListener("change", () => { ov.save = save.checked; renderParsePreview(); });
      head.append(el("label", { className: "inline", title: "Adds the name to the Players tab (scores are never saved)" }, [save, " Also add to Players list"]));
    }

    const row = el("div", { className: "detail" + (i.off ? " off" : "") }, [head]);

    const needsEditor = !i.matched && (i.status === "guest" || (i.status === "new" && !ov.save));
    if (needsEditor) {   // today-only overall score: always has a value (default = average), never written to the CSV
      const def = defaultOverall();
      const badge = el("span", { className: "badge ok" });
      const cats = () => TeamOptimizer.OVERALL_STATS.some((k) => ov.scores[k] != null);
      const paintBadge = () => {
        const o = cats() ? TeamOptimizer.overall(ov.scores) : ov.overall;
        badge.textContent = `overall ${fmtNum(o)}` + (cats() ? " (from categories)" : Math.abs(o - def) < 1e-9 ? " · average" : "");
      };
      head.append(badge);
      row.append(scoreEditor(ov, ov.scores, def, paintBadge, keyButton(() => ov.key, (v) => { ov.key = v; })));
      paintBadge();
    } else if (i.status === "new") {
      row.append(el("p", { className: "muted small", textContent: "Will be added to the Players list without scores — set them later in the Players tab." }));
    }
    return row;
  }

  function renderParsePreview() {
    const text = $("#listText").value.trim();
    const items = previewItems();
    const chips = $("#parseChips");
    const warn = $("#parseWarning");
    const summary = $("#parseSummary");
    const details = $("#parseDetails");
    chips.replaceChildren(); warn.replaceChildren(); details.replaceChildren();
    let canCreate = false;

    if (!text) {
      summary.textContent = "";
    } else if (!foundMarker) {
      summary.textContent = "";
      warn.append(el("div", { className: "message", textContent: "Couldn't find “רשימה עדכנית” in the text, so no names were read." }));
    } else if (!items.length) {
      summary.textContent = "No names found under “רשימה עדכנית”.";
    } else {
      const play = playingItems();
      const unknown = play.filter((i) => i.status === "new" && !override(i.name).save).length;
      const saved = play.filter((i) => i.status === "new" && override(i.name).save).length;
      const guestsN = play.filter((i) => i.status === "guest").length;
      const gk = items.filter((i) => i.status === "goalkeeper").length;
      summary.textContent = `${play.length} playing` +
        (unknown ? ` · ${unknown} not recognized (one-time)` : "") +
        (saved ? ` · ${saved} will be added to Players` : "") +
        (guestsN ? ` · ${guestsN} guest${guestsN > 1 ? "s" : ""} (temporary)` : "") +
        (gk ? ` · ${gk} goalkeeper${gk > 1 ? "s" : ""} (not in teams)` : "") +
        " — click a name to leave them out";

      items.forEach((i) => {
        const tag = i.status === "new" ? " ?" : i.status === "guest" ? " guest" : i.status === "goalkeeper" ? " 🧤" : i.matched ? " ✎" : "";
        const chip = el("button", {
          type: "button",
          className: `chip ${i.status}${i.off ? " off" : ""}`,
          dir: "auto",
          title: i.status === "goalkeeper" ? "Goalkeeper — not placed in teams" : i.off ? "Click to include" : "Click to leave out",
        }, [i.label, tag ? el("small", { textContent: tag }) : ""]);
        chip.dataset.name = i.name;
        chips.append(chip);
      });

      // unrecognized names / guests / corrected names: fix typos, add one-time scores
      const taken = new Set(items.filter((i) => i.player).map((i) => i.player.id));
      const attention = items.filter((i) => i.status === "new" || i.status === "guest" || i.matched);
      if (attention.length) {
        details.append(el("p", {
          className: "muted small",
          textContent: "Names that need a look — fix a typo, or adjust a temporary player's score for today (never saved):",
        }));
        attention.forEach((i) => details.append(detailRow(i, taken)));
      }

      const n = state.settings.num_teams;
      if (play.length < n) {
        warn.append(el("div", {
          className: "message",
          textContent: `At least ${n} players are needed for ${n} teams (only ${play.length} playing). Change it in Settings.`,
        }));
      } else {
        canCreate = true;
        const base = Math.floor(play.length / n), extra = play.length % n;
        const sizes = Array.from({ length: n }, (_, t) => base + (t < extra ? 1 : 0));
        const need = n * state.settings.team_size;
        const note = play.length < need ? ` — ${need - play.length} short of ${n} × ${state.settings.team_size}, that's fine`
                   : play.length > need ? ` — ${play.length - need} more than ${n} × ${state.settings.team_size}, everyone plays` : "";
        warn.append(el("div", { className: "hint", textContent: `Teams of ${sizes.join(" / ")}${note}` }));
      }
    }
    $("#createConfirm").disabled = !canCreate;
  }

  async function runParse() {
    const text = $("#listText").value;
    const seq = ++parseSeq;
    if (!text.trim()) { parsed = []; foundMarker = true; return renderParsePreview(); }
    try {
      const res = await fetch("/api/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const data = await res.json();
      if (seq !== parseSeq) return;           // a newer request is already running
      parsed = data.players || [];
      foundMarker = !!data.found_marker;
    } catch {
      if (seq !== parseSeq) return;
      parsed = []; foundMarker = true;
      $("#parseSummary").textContent = "Could not read the list (is the server running?)";
      return;
    }
    renderParsePreview();
  }

  $("#listText").addEventListener("input", () => {
    clearTimeout(parseTimer);
    parseTimer = setTimeout(runParse, 150);
  });

  $("#parseChips").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip || chip.classList.contains("goalkeeper")) return;
    const n = chip.dataset.name;
    excluded.has(n) ? excluded.delete(n) : excluded.add(n);
    renderParsePreview();
  });

  $("#createTeamsBtn").addEventListener("click", () => {
    excluded = new Set();
    overrides = {};
    $("#listText").value = LS.get("lastText", "");
    createDialog.showModal();
    $("#listText").focus();
    runParse();
  });
  $("#createClose").addEventListener("click", () => createDialog.close());
  $("#createCancel").addEventListener("click", () => createDialog.close());

  $("#createConfirm").addEventListener("click", async () => {
    const items = playingItems();
    if (!items.length) return;
    if (teams && edited && !(await ask({
      title: "Replace the current teams?",
      message: "Your manual changes to the current teams will be lost.",
      yes: "Create new teams", danger: false,
    }))) return;

    let added = false;
    const seen = new Set();
    const ids = [];
    guests = {};
    for (const i of items) {
      if (i.player) {                          // a known player (or a typo corrected to one)
        if (seen.has(i.player.id)) continue;
        seen.add(i.player.id);
        ids.push(i.player.id);
        continue;
      }
      const ov = override(i.name);
      if (i.status === "new" && ov.save) {     // explicitly added to the Players list (no scores stored)
        const p = newPerson("player", i.name);
        state.players.push(p);
        added = true;
        ids.push(p.id);
        continue;
      }
      // guest or unrecognized: plays today only; one-time scores live in memory/browser session, never in the CSV
      const g = { id: "g" + newId(), name: i.name, role: "player", key_player: !!ov.key, guest: true };
      PLAYER_STATS.forEach((s) => { g[s] = ov.scores[s] == null ? null : ov.scores[s]; });
      g.overall = ov.overall;                    // always present; the categories (if set) take precedence
      guests[g.id] = g;
      ids.push(g.id);
    }
    if (added) { render(); scheduleSave(); }

    LS.set("lastText", $("#listText").value);
    buildTeams(ids);
    createDialog.close();
    showTab("teams");
  });

  // =====================================================================
  //  INIT
  // =====================================================================
  (async function init() {
    try {
      const res = await fetch("/api/state");
      const data = await res.json();
      state.players = data.players;
      version = data.version;
      state.settings = data.settings;
      setStatus("✓ All changes saved");
    } catch {
      setStatus("⚠ Could not load data", true);
    }
    render();
    pruneTeams();
    normalizeGuests();
    saveSession();
    showTab(LS.get("tab", "teams") === "players" ? "players" : "teams");
  })();
})();
