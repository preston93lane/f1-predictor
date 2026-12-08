// Front end for the fantasy F1 predictor. Talks directly to Supabase (auth, tables and RPC).
// Plain ES modules, no build step, so it runs on GitHub Pages.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const { SUPABASE_URL, SUPABASE_KEY } = window.F1_CONFIG;
const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true } });

const app = document.getElementById("app");
const accountEl = document.getElementById("account");
let ctx = null; // { year, user: { id, username } | null, lastSync }

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "TBA");
const round0 = (n) => Math.round(Number(n) || 0);

// Usernames are the public handle. Supabase Auth needs an email, so each username maps to a
// placeholder address on a reserved domain that is never mailed.
const emailFor = (username) => `${username.toLowerCase()}@f1predictor.test`;

function fail(err) {
  const box = document.getElementById("error");
  const msg = err && err.message ? err.message : String(err);
  if (box) { box.textContent = msg; box.hidden = false; }
  else alert(msg);
}

function must(res) {
  if (res.error) throw new Error(res.error.message);
  return res.data;
}

async function loadContext() {
  const cfg = must(await sb.from("f1_config").select("active_year, last_sync").eq("id", 1).single());
  const { data: { session } } = await sb.auth.getSession();
  let user = null;
  if (session) {
    const profile = must(await sb.from("f1_profiles").select("username").eq("id", session.user.id).maybeSingle());
    if (profile) user = { id: session.user.id, username: profile.username };
  }
  ctx = { year: cfg.active_year, lastSync: cfg.last_sync, user };
  accountEl.innerHTML = user
    ? `<span>${esc(user.username)}</span> <button id="logout">Sign out</button>`
    : `<a href="#/login">Sign in</a>`;
  const logout = document.getElementById("logout");
  if (logout) logout.onclick = async () => {
    await sb.auth.signOut();
    await loadContext();
    location.hash = "#/login";
  };
}

// Up/down ordering editor. `items` = [{id, name}]; calls onChange(ids) after each move.
function orderEditor(items, disabled, onChange) {
  const list = document.createElement("ol");
  list.className = "order";
  const draw = () => {
    list.innerHTML = items.map((it, i) => `
      <li>
        <span class="pos">${i + 1}</span>
        <span class="name">${esc(it.name)}</span>
        <span class="move">
          <button data-i="${i}" data-dir="-1" ${disabled || i === 0 ? "disabled" : ""} aria-label="Move ${esc(it.name)} up">▲</button>
          <button data-i="${i}" data-dir="1" ${disabled || i === items.length - 1 ? "disabled" : ""} aria-label="Move ${esc(it.name)} down">▼</button>
        </span>
      </li>`).join("");
  };
  list.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-dir]");
    if (!btn || btn.disabled) return;
    const i = Number(btn.dataset.i);
    const j = i + Number(btn.dataset.dir);
    [items[i], items[j]] = [items[j], items[i]];
    draw();
    onChange(items.map((x) => x.id));
  });
  draw();
  return list;
}

const orderFrom = (ids, names) => ids.map((id) => ({ id, name: names[id] ?? id }));

// ---------- views ----------

function viewLogin(mode = "login") {
  const isRegister = mode === "register";
  app.innerHTML = `
    <section class="card narrow">
      <h1>${isRegister ? "Create account" : "Sign in"}</h1>
      <form id="auth">
        <label>Username <input name="username" required minlength="3" maxlength="20" pattern="[A-Za-z0-9_]+" autocomplete="username"></label>
        <label>Password <input name="password" type="password" required minlength="${isRegister ? 8 : 1}" autocomplete="${isRegister ? "new-password" : "current-password"}"></label>
        <button type="submit" class="wide">${isRegister ? "Create account" : "Sign in"}</button>
      </form>
      <p class="error" id="error" hidden></p>
      <p><a href="#/${isRegister ? "login" : "register"}">${isRegister ? "Already have an account? Sign in" : "New here? Create an account"}</a></p>
    </section>`;
  document.getElementById("auth").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const username = String(f.get("username")).trim();
    const password = String(f.get("password"));
    try {
      if (isRegister) {
        const { error } = await sb.auth.signUp({
          email: emailFor(username),
          password,
          options: { data: { username } },
        });
        if (error) throw error;
      } else {
        const { error } = await sb.auth.signInWithPassword({ email: emailFor(username), password });
        if (error) throw new Error("Wrong username or password");
      }
      await loadContext();
      location.hash = "#/weekends";
    } catch (err) {
      fail(err);
    }
  };
}

async function viewWeekends() {
  const [schedule, results] = await Promise.all([
    sb.from("f1_schedule").select("*").eq("year", ctx.year).order("round").then(must),
    sb.from("f1_session_results").select("round, session").eq("year", ctx.year).eq("session", "race").then(must),
  ]);
  const scored = new Set(results.map((r) => r.round));
  const now = Date.now();
  const rows = schedule.map((r) => {
    const lockAt = r.qualifying_start || r.race_start;
    const open = lockAt && now < new Date(lockAt).getTime();
    const status = scored.has(r.round) ? `<span class="tag done">Scored</span>`
      : open ? `<span class="tag open">Open</span>` : `<span class="tag locked">Locked</span>`;
    return `
      <tr class="weekend-row">
        <td class="rd">${r.round}</td>
        <td class="grand-prix"><a href="#/weekend/${r.round}">${esc(r.name)}</a></td>
        <td class="lock">Picks lock ${fmtDate(lockAt)}</td>
        <td class="status">${status}</td>
      </tr>`;
  }).join("");
  app.innerHTML = `
    <h1>${ctx.year} weekends</h1>
    <p class="muted">Picks lock when qualifying starts. Cancelled rounds score nothing.</p>
    <table class="responsive">
      <thead><tr><th>Rd</th><th>Grand Prix</th><th>Picks lock</th><th>Status</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="4">No schedule yet.</td></tr>`}</tbody>
    </table>`;
}

async function viewWeekend(round) {
  if (!ctx.user) return (location.hash = "#/login");
  const r = Number(round);
  const [sched, entries, resultRows, picks, score] = await Promise.all([
    sb.from("f1_schedule").select("*").eq("year", ctx.year).eq("round", r).single().then(must),
    sb.from("f1_entries").select("names").eq("year", ctx.year).eq("kind", "drivers").single().then(must),
    sb.from("f1_session_results").select("session, order_ids").eq("year", ctx.year).eq("round", r).then(must),
    sb.from("f1_weekend_picks").select("qualifying, race").eq("user_id", ctx.user.id).eq("year", ctx.year).eq("round", r).maybeSingle().then(must),
    sb.from("f1_weekend_scores").select("*").eq("user_id", ctx.user.id).eq("year", ctx.year).eq("round", r).maybeSingle().then(must),
  ]);
  const names = entries.names;
  const grid = await sb.rpc("f1_grid", { p_year: ctx.year }).then(must);
  const lockAt = sched.qualifying_start || sched.race_start;
  const open = lockAt && Date.now() < new Date(lockAt).getTime();
  const results = { qualifying: [], race: [] };
  for (const row of resultRows) results[row.session] = row.order_ids;

  let qualiIds = picks ? picks.qualifying : grid.slice();
  let raceIds = picks ? picks.race : grid.slice();
  const scoreLine = (key, value) => (score ? `<p class="muted">${key}: ${round0(value)} pts</p>` : "");
  const resultList = (ids) => ids.length
    ? `<ol class="plain">${ids.map((id) => `<li>${esc(names[id] ?? id)}</li>`).join("")}</ol>`
    : `<p class="muted">No result yet.</p>`;

  app.innerHTML = `
    <h1>Round ${sched.round}: ${esc(sched.name)}</h1>
    <p class="muted">${open ? `Picks open. Lock at ${fmtDate(lockAt)}.` : `Picks locked at ${fmtDate(lockAt)}.`}</p>
    <p class="error" id="error" hidden></p>
    <div class="columns">
      <section class="card"><h2>Qualifying</h2>${scoreLine("Qualifying", score && score.qualifying)}<div id="quali"></div></section>
      <section class="card"><h2>Race</h2>${scoreLine("Race", score && score.race)}<div id="race"></div></section>
    </div>
    ${open ? `<div class="sticky-save"><button id="save" class="wide">Save picks</button> <p id="saved" class="muted" aria-live="polite"></p></div>` : ""}
    <section class="card"><h2>Official results</h2>
      <div class="columns">
        <div><h3>Qualifying</h3>${resultList(results.qualifying)}</div>
        <div><h3>Race</h3>${resultList(results.race)}</div>
      </div>
    </section>`;

  document.getElementById("quali").replaceWith(orderEditor(orderFrom(qualiIds, names), !open, (ids) => { qualiIds = ids; }));
  document.getElementById("race").replaceWith(orderEditor(orderFrom(raceIds, names), !open, (ids) => { raceIds = ids; }));

  const save = document.getElementById("save");
  if (save) save.onclick = async () => {
    try {
      must(await sb.from("f1_weekend_picks").upsert(
        { user_id: ctx.user.id, year: ctx.year, round: r, qualifying: qualiIds, race: raceIds },
        { onConflict: "user_id,year,round" },
      ));
      document.getElementById("saved").textContent = "Saved";
    } catch (err) { fail(err); }
  };
}

async function viewSeason() {
  if (!ctx.user) return (location.hash = "#/login");
  const [drivers, constructors, sched, picks, actual, score] = await Promise.all([
    sb.from("f1_entries").select("names").eq("year", ctx.year).eq("kind", "drivers").single().then(must),
    sb.from("f1_entries").select("names").eq("year", ctx.year).eq("kind", "constructors").single().then(must),
    sb.from("f1_schedule").select("qualifying_start, race_start").eq("year", ctx.year).order("round").limit(1).single().then(must),
    sb.from("f1_season_picks").select("drivers, constructors").eq("user_id", ctx.user.id).eq("year", ctx.year).maybeSingle().then(must),
    sb.from("f1_season_results").select("kind, order_ids").eq("year", ctx.year).then(must),
    sb.from("f1_season_scores").select("*").eq("user_id", ctx.user.id).eq("year", ctx.year).maybeSingle().then(must),
  ]);
  const lockAt = sched.qualifying_start || sched.race_start;
  const open = lockAt && Date.now() < new Date(lockAt).getTime();
  const dNames = drivers.names;
  const cNames = constructors.names;
  let dIds = picks ? picks.drivers : Object.keys(dNames);
  let cIds = picks ? picks.constructors : Object.keys(cNames);

  app.innerHTML = `
    <h1>${ctx.year} season predictions</h1>
    <p class="muted">Final championship orders, worth far more than a single weekend.
      ${open ? `Locks at ${fmtDate(lockAt)}.` : `Locked at ${fmtDate(lockAt)}.`}</p>
    <p class="error" id="error" hidden></p>
    ${score ? `<p class="muted">Season points: ${round0(score.total)} (drivers ${round0(score.drivers)}, constructors ${round0(score.constructors)})</p>` : ""}
    <div class="columns">
      <section class="card"><h2>Drivers' championship</h2><div id="drivers"></div></section>
      <section class="card"><h2>Constructors' championship</h2><div id="cons"></div></section>
    </div>
    ${open ? `<div class="sticky-save"><button id="save" class="wide">Save season picks</button> <p id="saved" class="muted" aria-live="polite"></p></div>` : ""}`;

  document.getElementById("drivers").replaceWith(orderEditor(orderFrom(dIds, dNames), !open, (ids) => { dIds = ids; }));
  document.getElementById("cons").replaceWith(orderEditor(orderFrom(cIds, cNames), !open, (ids) => { cIds = ids; }));

  const save = document.getElementById("save");
  if (save) save.onclick = async () => {
    try {
      must(await sb.from("f1_season_picks").upsert(
        { user_id: ctx.user.id, year: ctx.year, drivers: dIds, constructors: cIds },
        { onConflict: "user_id,year" },
      ));
      document.getElementById("saved").textContent = "Saved";
    } catch (err) { fail(err); }
  };
}

function leaderboardTable(rows) {
  if (!rows.length) return `<p class="muted">Nobody here yet.</p>`;
  return `<table class="responsive leaderboard">
    <thead><tr><th>#</th><th>Player</th><th>Weekends</th><th>Season</th><th>Total</th></tr></thead>
    <tbody>${rows.map((r, i) => `
      <tr class="${ctx.user && r.user_id === ctx.user.id ? "me" : ""}">
        <td class="rd">${i + 1}</td>
        <td class="grand-prix">${esc(r.username)}</td>
        <td class="num"><span class="label">Weekends</span> ${round0(r.weekend)}</td>
        <td class="num"><span class="label">Season</span> ${round0(r.season)}</td>
        <td class="num total"><strong>${round0(r.total)}</strong></td>
      </tr>`).join("")}</tbody>
  </table>`;
}

async function viewLeagues() {
  if (!ctx.user) return (location.hash = "#/login");
  const [leagues, members] = await Promise.all([
    sb.from("f1_leagues").select("id, name").order("name").then(must),
    sb.from("f1_league_members").select("league_id").then(must),
  ]);
  const counts = {};
  for (const m of members) counts[m.league_id] = (counts[m.league_id] || 0) + 1;
  app.innerHTML = `
    <h1>Leagues</h1>
    <div class="columns">
      <section class="card">
        <h2>Your leagues</h2>
        ${leagues.length ? `<ul class="plain">${leagues.map((l) => `<li><a href="#/league/${l.id}">${esc(l.name)}</a> <span class="muted">(${counts[l.id] || 1} members)</span></li>`).join("")}</ul>`
          : `<p class="muted">You are not in any leagues yet.</p>`}
      </section>
      <section class="card">
        <h2>Create a league</h2>
        <form id="create" class="inline"><input name="name" placeholder="League name" required maxlength="40"><button>Create</button></form>
        <h2>Join with a code</h2>
        <form id="join" class="inline"><input name="code" placeholder="Invite code" required maxlength="6"><button>Join</button></form>
      </section>
    </div>
    <p class="error" id="error" hidden></p>`;

  document.getElementById("create").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const name = String(new FormData(e.target).get("name")).trim();
      const row = must(await sb.from("f1_leagues").insert({ name, owner_id: ctx.user.id }).select("id").single());
      location.hash = `#/league/${row.id}`;
    } catch (err) { fail(err); }
  };
  document.getElementById("join").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const code = String(new FormData(e.target).get("code")).trim();
      const id = await sb.rpc("f1_join_league", { p_code: code }).then(must);
      location.hash = `#/league/${id}`;
    } catch (err) { fail(err); }
  };
}

async function viewLeague(id) {
  if (!ctx.user) return (location.hash = "#/login");
  const league = must(await sb.from("f1_leagues").select("name, invite_code").eq("id", Number(id)).single());
  const standings = await sb.rpc("f1_standings", { p_league: Number(id) }).then(must);
  app.innerHTML = `
    <h1>${esc(league.name)}</h1>
    <p class="muted">Invite code: <strong>${esc(league.invite_code)}</strong></p>
    <section class="card">${leaderboardTable(standings)}</section>
    <p><a href="#/leagues">Back to leagues</a></p>`;
}

async function viewGlobal() {
  const standings = await sb.rpc("f1_standings", { p_league: null }).then(must);
  app.innerHTML = `
    <h1>Global rankings</h1>
    <section class="card">${leaderboardTable(standings)}</section>`;
}

// ---------- router ----------

async function render() {
  try {
    if (!ctx) await loadContext();
    const hash = location.hash.replace(/^#\/?/, "") || "weekends";
    const [page, arg] = hash.split("/");
    // Highlight the matching bottom tab (weekend/login/league pages map to their section).
    const section = { weekend: "weekends", league: "leagues", login: "", register: "" }[page] || page;
    document.querySelectorAll("nav.tabs a").forEach((a) => a.classList.toggle("active", a.dataset.tab === section));

    if (page === "login") return viewLogin("login");
    if (page === "register") return viewLogin("register");
    if (page === "weekend") return await viewWeekend(arg);
    if (page === "season") return await viewSeason();
    if (page === "leagues") return await viewLeagues();
    if (page === "league") return await viewLeague(arg);
    if (page === "global") return await viewGlobal();
    return await viewWeekends();
  } catch (err) {
    app.innerHTML = `<p class="error">${esc(err.message)}</p>`;
  }
}

sb.auth.onAuthStateChange(() => { ctx = null; });
window.addEventListener("hashchange", render);
render();
