(() => {
  "use strict";

  // Session expired / logged out: any API call answers 401 -> go to the login page (and come back here after).
  const rawFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const res = await rawFetch(...args);
    if (res.status === 401) {
      location.href = "/login?next=" + encodeURIComponent(location.pathname + location.search);
      return new Promise(() => {});
    }
    return res;
  };

  const PLAYER_STATS = ["attack", "defense", "physicality", "selfishness"];
  const KEEPER_STATS = ["goalkeeping", "foot"];
  const STAT_LABELS = { goalkeeping: "Goalkeeping", foot: "Foot" };
  // temporary players start with these stats (they can be changed, never saved): 6 on everything, selfishness 1
  const GUEST_DEFAULTS = { attack: 6, defense: 6, physicality: 6, selfishness: 1 };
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

  const API_VERSION = 3;   // must match API_VERSION in server.py; otherwise saving is blocked (fields could be lost)
  let version = null;      // version of players.csv this page is based on
  let saving = false;      // only one save request in flight at a time
  let dirty = false;
  let conflict = false;

  // The page and the server are different versions: never save (an old server would drop fields such as "position").
  function serverOutdated() {
    conflict = true;
    setStatus("⚠ Server is out of date — restart it", true);
    ask({
      title: "Restart the server",
      message: "The server is running an older version of TeamBalance than this page, so changes are NOT being saved " +
               "(it would lose fields like Attack only / Defense only). Stop server.py, start it again, then reload this page.",
      yes: "Reload page", danger: false,
    }).then((ok) => { if (ok) location.reload(); });
  }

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
        body: JSON.stringify({ version, api: API_VERSION, players: state.players }),
      });
      if (res.status === 426) {
        serverOutdated();
        return;
      }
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
      key_player: false, position: "all",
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
    clearSearch();                       // the new (still unnamed) card must be visible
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
      if (opts.readonly && opts.readonly()) return;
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

  // ---- tiny stat chips next to every player in the teams table: icon + value, coloured by the score ----
  const STAT_ICON = { attack: "⚔️", defense: "🛡️", physicality: "💪", selfishness: "🙋" };
  const STAT_NAME = { attack: "Attack", defense: "Defense", physicality: "Physicality", selfishness: "Selfishness (lower is better)" };
  function miniStatsEl(person) {
    const box = el("span", { className: "mini-stats" + (person.guest ? " editable" : "") });
    TeamOptimizer.STATS.forEach((st) => {
      const v = person[st];
      const chip = el("span", {
        className: "ms" + (st === "selfishness" ? " neg" : "") + (v == null ? " none" : ""),
        title: `${STAT_NAME[st]}: ${v == null ? "not set" : v}` + (person.guest ? " — click to change" : ""),
      }, [el("i", { textContent: STAT_ICON[st] }), el("b", { textContent: v == null ? "–" : v })]);
      chip.style.setProperty("--c", statColor(st, v));
      box.append(chip);
    });
    return box;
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

  // where a player plays: all-round, attack only or defense only (attack/defense-only players are spread like key players)
  const POSITIONS = [
    ["all", "All", "Plays everywhere"],
    ["attack", "⚔️ Attack only", "Plays only in attack — spread evenly over the teams"],
    ["defense", "🛡️ Defense only", "Plays only in defense — spread evenly over the teams"],
  ];
  function positionPicker(get, set) {
    const box = el("div", { className: "pos-toggle", role: "radiogroup", title: "Position" });
    const btns = POSITIONS.map(([value, label, hint]) => {
      const b = el("button", { type: "button", className: "pos-opt " + value, textContent: label, title: hint });
      b.setAttribute("role", "radio");
      b.addEventListener("click", () => { if ((get() || "all") !== value) { set(value); paint(); } });
      return b;
    });
    function paint() {
      const v = get() || "all";
      btns.forEach((b, k) => { const on = POSITIONS[k][0] === v; b.classList.toggle("on", on); b.setAttribute("aria-checked", on); });
    }
    box.append(...btns);
    paint();
    return box;
  }

  function card(player) {
    const isKeeper = player.role === "goalkeeper";
    let article = null;

    const name = el("input", {
      className: "name-input", type: "text", placeholder: "Name…", value: player.name, maxLength: 60, dir: "auto",
      title: "Click to rename",
    });
    const avatar = el("span", { className: "avatar", ariaHidden: "true" });
    const sub = el("span", { className: "card-sub" });
    function paintIdentity() {
      const n = name.value.trim();
      avatar.textContent = n ? [...n][0] : "?";
      let h = 0;
      for (const ch of n) h = (h * 31 + ch.codePointAt(0)) % 360;
      avatar.style.setProperty("--h", h);
      avatar.classList.toggle("key", !isKeeper && !!player.key_player);
      const bits = [isKeeper ? "Goalkeeper" : "Player"];
      if (!isKeeper && player.key_player) bits.push("⭐ Key player");
      if (!isKeeper && player.position === "attack") bits.push("Attack only");
      if (!isKeeper && player.position === "defense") bits.push("Defense only");
      sub.textContent = bits.join(" · ");
    }
    // names must be unique: a name that is already taken is shown with a message and NOT saved until it is changed
    const nameMsg = el("div", { className: "name-error", role: "alert", hidden: true });
    name.addEventListener("input", () => {
      const typed = name.value.trim();
      const clash = typed && state.players.find((p) => p !== player && p.name.trim().toLowerCase() === typed.toLowerCase());
      name.classList.toggle("invalid", !!clash);
      name.setAttribute("aria-invalid", clash ? "true" : "false");
      nameMsg.hidden = !clash;
      if (clash) {
        nameMsg.textContent = `A ${clash.role === "goalkeeper" ? "goalkeeper" : "player"} named “${typed}” already exists — please choose a different name.`;
        return;
      }
      player.name = name.value;
      paintIdentity();
      scheduleSave();
    });

    const del = el("button", { className: "icon-btn danger", type: "button", title: "Delete", ariaLabel: "Delete" });
    del.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>';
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

    // header: avatar | big name (+ what kind of player, under it) | delete
    const head = el("div", { className: "card-head" }, [
      avatar,
      el("div", { className: "name-col" }, [name, sub]),
      del,
    ]);

    // settings row: key player on one side, position on the other, clearly apart
    let meta = null;
    if (!isKeeper) {
      meta = el("div", { className: "card-meta" }, [
        el("div", { className: "meta-group" }, [
          el("span", { className: "meta-label", textContent: "Key player" }),
          keyButton(
            () => player.key_player,
            (v) => { player.key_player = v; article.classList.toggle("key", v); paintIdentity(); scheduleSave(); },
          ),
        ]),
        el("div", { className: "meta-group" }, [
          el("span", { className: "meta-label", textContent: "Position" }),
          positionPicker(() => player.position, (v) => { player.position = v; paintIdentity(); scheduleSave(); }),
        ]),
      ]);
    }
    paintIdentity();

    const stats = el("div", { className: "stat-rows" });
    (isKeeper ? KEEPER_STATS : PLAYER_STATS).forEach((st) =>
      stats.append(statRow(st, () => player[st], (v) => {
        player[st] = v;
        scheduleSave();
      })));

    article = el("article", {
      className: "card" + (!isKeeper && player.key_player ? " key" : ""),
      dataset: { id: player.id },
    }, [head, nameMsg, meta, el("div", { className: "stats-title", textContent: isKeeper ? "Goalkeeper stats" : "Stats" }), stats].filter(Boolean));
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
    applySearch();

    if (focusId) {
      const c = document.querySelector(`[data-id="${focusId}"]`);
      if (c) {
        c.scrollIntoView({ block: "nearest", behavior: "smooth" });
        if (focusName) c.querySelector(".name-input").focus();
      }
    }
  }

  // ---- live search by name: hides the cards that don't match (cards are not rebuilt, so edits in progress are kept) ----
  const searchInput = $("#playerSearch");
  const normName = (s) => s.normalize("NFKD").replace(/[\u0591-\u05C7\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  function applySearch() {
    const q = normName(searchInput.value);
    let shown = 0, total = 0;
    [["#playersList", "#playersCount"], ["#keepersList", "#keepersCount"]].forEach(([listSel, countSel]) => {
      const list = $(listSel);
      const cards = [...list.querySelectorAll("article.card")];
      let n = 0;
      cards.forEach((c) => {
        const p = state.players.find((x) => x.id === c.dataset.id);
        const hit = !q || (p && normName(p.name).includes(q));
        c.hidden = !hit;
        if (hit) n++;
      });
      shown += n; total += cards.length;
      $(countSel).textContent = q ? `${n} / ${cards.length}` : cards.length;
      let none = list.querySelector(".no-match");
      if (q && cards.length && !n) {
        if (!none) { none = el("div", { className: "empty no-match" }); list.append(none); }
        none.textContent = `No one matches “${searchInput.value.trim()}”`;
      } else if (none) none.remove();
    });
    const count = $("#searchCount");
    count.hidden = !q;
    count.textContent = shown === 1 ? "1 match" : `${shown} matches`;
    count.classList.toggle("zero", q && !shown);
    $("#searchClear").hidden = !searchInput.value;
    document.querySelector(".player-search").classList.toggle("active", !!q);
  }
  function clearSearch() { searchInput.value = ""; applySearch(); }
  searchInput.addEventListener("input", applySearch);
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); clearSearch(); }
    if (e.key === "Enter") {                             // jump to the first match
      const first = document.querySelector("#tab-players article.card:not([hidden]) .name-input");
      if (first) { first.closest("article").scrollIntoView({ block: "center", behavior: "smooth" }); }
    }
  });
  $("#searchClear").addEventListener("click", () => { clearSearch(); searchInput.focus(); });
  document.addEventListener("keydown", (e) => {          // "/" anywhere on the Players tab focuses the search
    if (e.key !== "/" || $("#tab-players").hidden) return;
    const t = e.target;
    if (t.closest && t.closest("input, textarea, select, [contenteditable], dialog")) return;
    e.preventDefault(); searchInput.focus(); searchInput.select();
  });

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
    return "Temporary — not in the Players list · click the stats to change them";
  }

  function personEl(id) {
    const p = personById(id);
    const node = el("li", {
      className: "person" + (id === selectedId ? " selected" : "") + (p.guest ? " guest" : ""),
      draggable: true,
      title: p.guest ? guestTitle(p) : "In the Players list",
    }, [el("span", { className: "pname", textContent: displayName(p), dir: "auto" })]);
    node.dataset.id = id;
    if (p.position === "attack" || p.position === "defense") node.append(el("span", {
      className: "pos-tag " + p.position,
      textContent: p.position === "attack" ? "ATT" : "DEF",
      title: p.position === "attack" ? "Attack only" : "Defense only",
    }));
    node.append(miniStatsEl(p));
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

  function teamStatsEl(members, showPos) {
    const d = TeamOptimizer.describe([members.map(personById).filter(Boolean)]).teams[0];
    const box = el("div", { className: "team-stats", title: "Team average of each stat (only scores that are set)" });
    TeamOptimizer.STATS.forEach((s) => box.append(el("span", {
      className: "tstat" + (s === "selfishness" ? " neg" : ""),
    }, [el("b", { textContent: STAT_LABEL[s] }), ` ${fmt(d.means[s])}`])));
    box.append(el("span", { className: "tstat key", title: "Key players in this team", textContent: `⭐ ${d.keys}` }));
    if (showPos) box.append(el("span", {
      className: "tstat pos", title: "Attack-only / defense-only players in this team",
    }, [el("b", { textContent: "ATT/DEF" }), ` ${d.attackers}/${d.defenders}`]));
    return box;
  }

  // ---- scoreboard: the level of the match, to anticipate how good the game will be ----
  // level = average rating (mean of attack, defense, physicality) of everybody playing, scale 1-10.
  // It is only shown here; it is not used anywhere else and not part of the balancing.
  const LEVELS = [
    [3.5, "Relaxed kickabout"], [5, "Casual game"], [6.5, "Competitive game"], [8, "High-level game"], [11, "Elite game"],
  ];
  // how even are the teams: the biggest gap between two teams' averages in any of the four stats
  function evenness(gap) {
    return gap < 0.7 ? ["Very even match", "great"] : gap < 1.2 ? ["Fairly even match", "good"] : ["Uneven match", "bad"];
  }
  function scoreboardEl() {
    const members = teams.map((ids) => ids.map(personById).filter(Boolean));
    const ratings = members.flat().map((p) => TeamOptimizer.rating(p)).filter((v) => v != null);
    const level = ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null;
    const missing = members.flat().length - ratings.length;
    const d = TeamOptimizer.describe(members);
    let gap = 0, gapStat = null;
    TeamOptimizer.STATS.forEach((st) => { if (d.spread[st] > gap) { gap = d.spread[st]; gapStat = st; } });
    const [evenText, evenClass] = evenness(gap);

    const board = el("div", { className: "scoreboard" });
    const meanOf = (vals) => (vals.length ? vals.reduce((x, y) => x + y, 0) / vals.length : null);
    const peaks = members.flat().map((p) => TeamOptimizer.peak(p)).filter((v) => v != null);
    const peakLevel = meanOf(peaks);
    const levelBlock = (label, value, subText, title, extra) => {
      const meter = el("div", { className: "sb-meter" }, [el("span", { className: "sb-marker" })]);
      if (value != null) meter.firstChild.style.left = `${Math.max(0, Math.min(100, ((value - 1) / 9) * 100))}%`;
      return el("div", { className: "sb-level" + (extra ? " " + extra : ""), title }, [
        el("div", { className: "sb-label", textContent: label }),
        el("div", { className: "sb-big", textContent: value == null ? "–" : value.toFixed(1) }),
        el("div", { className: "sb-sub", textContent: subText }),
        meter,
      ]);
    };
    board.append(el("div", { className: "sb-levels" }, [
      levelBlock("Match level", level, level == null ? "No scores yet" : LEVELS.find(([max]) => level < max)[1],
        "Average of attack, defense and physicality over everybody playing (1–10)"),
      levelBlock("Match level (max)", peakLevel, peakLevel == null ? "No scores yet" : "avg of each player's best stat",
        "Take each player's best score among attack, defense and physicality, then average over everybody playing (1–10)", "peak"),
    ]));

    // average of each stat over everybody playing (only the scores that are set)
    const everyone = members.flat();
    const statBox = el("div", { className: "sb-stats", title: "Average of each stat over all the players playing today" });
    TeamOptimizer.STATS.forEach((st) => {
      const known = everyone.map((p) => p[st]).filter((v) => v != null);
      const avg = known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
      const tile = el("div", { className: "sb-stat" + (st === "selfishness" ? " neg" : "") }, [
        el("div", { className: "sb-stat-label" }, [el("i", { textContent: STAT_ICON[st] }), ` ${STAT_LABEL[st]}`]),
        el("div", { className: "sb-stat-val", textContent: avg == null ? "–" : avg.toFixed(1) }),
        el("div", { className: "sb-stat-bar" }, [el("span", { style: `width:${avg == null ? 0 : Math.round((avg / 10) * 100)}%` })]),
      ]);
      tile.title = `${STAT_NAME[st]}: average ${avg == null ? "–" : avg.toFixed(2)} over ${known.length} players`;
      statBox.append(tile);
    });
    board.append(statBox);

    const side = el("div", { className: "sb-side" }, [
      el("span", { className: `sb-even ${evenClass}`, textContent: evenText }),
      el("span", {
        className: "sb-gap",
        textContent: gapStat ? `biggest gap between teams: ${gap.toFixed(1)} (${STAT_NAME[gapStat].split(" ")[0].toLowerCase()})` : "",
      }),
    ]);
    if (missing) side.append(el("span", {
      className: "sb-missing", textContent: `⚠ ${missing} player${missing > 1 ? "s" : ""} without stats not counted in the level`,
    }));
    board.append(side);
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
    const touch = matchMedia("(hover: none), (pointer: coarse)").matches;     // phones: no drag & drop, tap instead
    msg.append(el("p", {
      className: "hint" + (sel ? " active" : ""),
      textContent: touch
        ? (sel
          ? `Selected ${displayName(sel)} — tap a player to swap with them, or tap a team's header to move there.`
          : "Tap a player, then tap another player to swap them (or a team's header to move there).")
        : sel
        ? `Selected ${displayName(sel)} — click a person to replace them (full team) or join their team, or click a team to move there.`
        : "Edit teams: drag a person onto someone — in a full team they replace each other, otherwise the person just joins that team. " +
          "Drop on a team's header to move there. You can also click a person, then click the target.",
    }));

    const everyone = teams.flat().map(personById).filter(Boolean);
    const tempN = everyone.filter((p) => p.guest).length;
    const keyN = everyone.filter((p) => p.key_player).length;
    const attN = everyone.filter((p) => p.position === "attack").length;
    const defN = everyone.filter((p) => p.position === "defense").length;
    const showPos = attN + defN > 0;
    msg.append(el("div", { className: "legend" }, [
      el("span", { className: "pill saved", textContent: "in list" }),
      ` ${everyone.length - tempN} in the Players list`,
      el("span", { className: "pill temp", textContent: "temp" }),
      ` ${tempN} temporary (not saved)`,
      el("span", { className: "star", textContent: "⭐" }),
      ` ${keyN} key player${keyN === 1 ? "" : "s"}`,
      ...(showPos ? [
        el("span", { className: "pos-tag attack", textContent: "ATT" }), ` ${attN} attack only`,
        el("span", { className: "pos-tag defense", textContent: "DEF" }), ` ${defN} defense only`,
      ] : []),
    ]));

    msg.append(scoreboardEl());

    teams.forEach((members, t) => {
      const c = teamStyle(t);
      const team = el("div", { className: "team zone", style: `--team:${c.bg}` }, [
        el("h4", { className: c.name === "White" ? "light" : "" }, [
          el("span", { className: "tname", textContent: `Team ${t + 1} · ${c.name}` }),
          el("span", { className: "tcount", textContent: members.length }),
        ]),
        teamStatsEl(members, showPos),
        el("ul", {}, members.map((id) => personEl(id))),
      ]);
      if (!members.length) team.querySelector("ul").append(el("li", { className: "drop-hint", textContent: "Drop a player here" }));
      team.dataset.dest = t;
      grid.append(team);
    });
  }

  // A temporary player always has stats: sessions saved by older versions are upgraded (an old single "overall" becomes the
  // attack / defense / physicality value; anything missing gets the default).
  function normalizeGuests() {
    Object.values(guests).forEach((g) => {
      const had = g.overall;
      PLAYER_STATS.forEach((st) => {
        if (g[st] == null) g[st] = st !== "selfishness" && had != null ? had : GUEST_DEFAULTS[st];
      });
      delete g.overall;
      if (!g.position) g.position = "all";
    });
  }

  const guestDialog = $("#guestDialog");
  function openGuestScore(id) {
    const g = guests[id];
    if (!g) return;
    normalizeGuests();
    $("#guestTitle").textContent = `Stats for ${displayName(g)}`;
    const changed = () => { saveSession(); renderTeams(); };
    $("#guestBody").replaceChildren(scoreEditor(
      g, changed,
      keyButton(() => g.key_player, (v) => { g.key_player = v; changed(); }),
      positionPicker(() => g.position, (v) => { g.position = v; changed(); }),
    ));
    guestDialog.showModal();
  }
  $("#guestDone").addEventListener("click", () => guestDialog.close());

  // click-to-select / click-to-target
  const teamsView = $("#teamsView");
  teamsView.addEventListener("click", (e) => {
    const badge = e.target.closest(".mini-stats.editable");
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
    const btn = $("#copyBtn"), lbl = btn.querySelector(".lbl");
    try {
      await copyText(teamsText());
      lbl.textContent = "Copied!";
      btn.classList.add("done");
    } catch {
      lbl.textContent = "Couldn't copy";
      btn.classList.add("failed");
    }
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      lbl.textContent = "Copy for WhatsApp";
      btn.classList.remove("done", "failed");
    }, 2000);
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
    if (!overrides[name]) overrides[name] = { matchId: null, save: false, open: false, key: false, position: "all", scores: Object.assign({}, GUEST_DEFAULTS) };
    return overrides[name];
  }
  // ---- temporary players: their stats for today (defaults 6 / 6 / 6 and selfishness 1), never saved ----
  const isDefaultStats = (scores) => PLAYER_STATS.every((st) => scores[st] === GUEST_DEFAULTS[st]);
  const statsSummary = (scores) => TeamOptimizer.STATS.map((st) => `${STAT_ICON[st]}${scores[st]}`).join("  ");

  // `scores` = object with attack / defense / physicality / selfishness (the override's scores, or the guest itself)
  function scoreEditor(scores, onChange, ...controls) {
    const reset = el("button", { type: "button", className: "link", textContent: "Reset to defaults" });
    const rows = PLAYER_STATS.map((st) => statRow(st, () => scores[st], (v) => {
      scores[st] = v == null ? GUEST_DEFAULTS[st] : v;      // clicking the same segment again = back to the default
      sync();
    }));
    function sync() {
      rows.forEach((r) => r.repaint());
      reset.hidden = isDefaultStats(scores);
      onChange();
    }
    reset.addEventListener("click", () => { Object.assign(scores, GUEST_DEFAULTS); sync(); });
    reset.hidden = isDefaultStats(scores);

    return el("div", { className: "score-editor" }, [
      el("p", { className: "muted small", textContent: "Today only, never saved. Starts at 6 for attack, defense and physicality and 1 for selfishness — change what you know." }),
      el("div", { className: "stat-rows" }, rows),
      el("div", { className: "score-actions" }, [...controls, reset]),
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
    if (needsEditor) {   // today-only stats: always set (defaults 6/6/6/1), never written to the CSV
      const badge = el("span", { className: "badge ok" });
      const paintBadge = () => {
        badge.textContent = statsSummary(ov.scores) + (isDefaultStats(ov.scores) ? " · defaults" : "");
      };
      head.append(badge);
      row.append(scoreEditor(ov.scores, paintBadge, keyButton(() => ov.key, (v) => { ov.key = v; }),
        positionPicker(() => ov.position, (v) => { ov.position = v; })));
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
          textContent: "Names that need a look — fix a typo, or adjust a temporary player's stats for today (never saved):",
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
      const g = { id: "g" + newId(), name: i.name, role: "player", key_player: !!ov.key, position: ov.position || "all", guest: true };
      PLAYER_STATS.forEach((s) => { g[s] = ov.scores[s] == null ? null : ov.scores[s]; });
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
  // installable web app: a service worker that keeps a copy of the page for when the network is slow / offline
  document.getElementById("logoutBtn").addEventListener("click", async () => {
    await rawFetch("/api/logout", { method: "POST" }).catch(() => {});
    location.href = "/login";
  });

  if ("serviceWorker" in navigator && window.isSecureContext) {
    window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
  }

  (async function init() {
    try {
      const res = await fetch("/api/state");
      const data = await res.json();
      state.players = data.players;
      version = data.version;
      state.settings = data.settings;
      setStatus("✓ All changes saved");
      if (data.api !== API_VERSION) serverOutdated();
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
