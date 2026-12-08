// Front end for the fantasy F1 predictor. Plain JS, no build step.
const app = document.getElementById("app");
const accountEl = document.getElementById("account");
let me = null; // { user, year, lastSync }

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "TBA");

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function showError(msg) {
  const box = document.getElementById("error");
  if (box) { box.textContent = msg; box.hidden = false; }
  else alert(msg);
}

async function loadMe() {
  me = await api("GET", "/api/me");
  accountEl.innerHTML = me.user
    ? `<span>${esc(me.user.username)}</span> <button id="logout">Sign out</button>`
    : `<a href="#/login">Sign in</a>`;
  const logout = document.getElementById("logout");
  if (logout) logout.onclick = async () => {
    await api("POST", "/api/logout");
    await loadMe();
    location.hash = "#/login";
  };
}

// Up/down ordering editor. `items` = [{id, name}], returns the element; `onChange(ids)` on each move.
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

function orderFromIds(ids, lookup) {
  return ids.map((id) => ({ id, name: lookup[id] ?? id }));
}

// ---------- views ----------

function viewLogin(mode = "login") {
  const isRegister = mode === "register";
  app.innerHTML = `
    <section class="card narrow">
      <h1>${isRegister ? "Create account" : "Sign in"}</h1>
      <form id="auth">
        <label>Username <input name="username" required minlength="3" maxlength="20" pattern="[A-Za-z0-9_]+"></label>
        <label>Password <input name="password" type="password" required minlength="${isRegister ? 8 : 1}"></label>
        <button type="submit" class="wide">${isRegister ? "Create account" : "Sign in"}</button>
      </form>
      <p class="error" id="error" hidden></p>
      <p><a href="#/${isRegister ? "login" : "register"}">${isRegister ? "Already have an account? Sign in" : "New here? Create an account"}</a></p>
    </section>`;
  document.getElementById("auth").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await api("POST", isRegister ? "/api/register" : "/api/login", {
        username: f.get("username"),
        password: f.get("password"),
      });
      await loadMe();
      location.hash = "#/weekends";
    } catch (err) {
      showError(err.message);
    }
  };
}

async function viewWeekends() {
  const season = await api("GET", "/api/season");
  const rows = season.rounds.map((r) => {
    let status;
    if (r.raceScored) status = `<span class="tag done">Scored</span>`;
    else if (r.open) status = `<span class="tag open">Open</span>`;
    else status = `<span class="tag locked">Locked</span>`;
    return `
      <tr class="weekend-row">
        <td class="rd">${r.round}</td>
        <td class="grand-prix"><a href="#/weekend/${r.round}">${esc(r.name)}</a></td>
        <td class="lock">Picks lock ${fmtDate(r.lockAt)}</td>
        <td class="status">${status}</td>
      </tr>`;
  }).join("");
  app.innerHTML = `
    <h1>${season.year} weekends</h1>
    <p class="muted">Picks lock when qualifying starts. Cancelled rounds score nothing.</p>
    <table class="responsive">
      <thead><tr><th>Rd</th><th>Grand Prix</th><th>Picks lock</th><th>Status</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

async function viewWeekend(round) {
  const w = await api("GET", `/api/weekend/${round}`);
  const user = me.user;
  if (!user) return (location.hash = "#/login");
  const lookup = Object.fromEntries(w.grid.map((d) => [d.id, d.name]));
  const qualiIds = (w.picks ? w.picks.qualifying : w.grid.map((d) => d.id));
  const raceIds = (w.picks ? w.picks.race : w.grid.map((d) => d.id));
  const qualiItems = orderFromIds(qualiIds, lookup);
  const raceItems = orderFromIds(raceIds, lookup);
  let qualiPicks = qualiIds.slice();
  let racePicks = raceIds.slice();

  const scoreRow = (sessionKey) => {
    if (!w.score || !w.score[sessionKey].scored) return "";
    return `<p class="muted">${sessionKey}: ${Math.round(w.score[sessionKey].weighted)} pts</p>`;
  };
  const resultList = (items) => items.length
    ? `<ol class="plain">${items.map((d) => `<li>${esc(d.name)}</li>`).join("")}</ol>`
    : `<p class="muted">No result yet.</p>`;

  app.innerHTML = `
    <h1>Round ${w.round}: ${esc(w.name)}</h1>
    <p class="muted">${w.open ? `Picks open. Lock at ${fmtDate(w.lockAt)}.` : `Picks locked at ${fmtDate(w.lockAt)}.`}</p>
    <p class="error" id="error" hidden></p>
    <div class="columns">
      <section class="card"><h2>Qualifying</h2>${scoreRow("qualifying")}<div id="quali"></div></section>
      <section class="card"><h2>Race</h2>${scoreRow("race")}<div id="race"></div></section>
    </div>
    ${w.open ? `<div class="sticky-save"><button id="save" class="wide">Save picks</button> <p id="saved" class="muted" aria-live="polite"></p></div>` : ""}
    <section class="card"><h2>Official results</h2>
      <div class="columns">
        <div><h3>Qualifying</h3>${resultList(w.results.qualifying)}</div>
        <div><h3>Race</h3>${resultList(w.results.race)}</div>
      </div>
    </section>`;

  document.getElementById("quali").replaceWith(orderEditor(qualiItems, !w.open, (ids) => { qualiPicks = ids; }));
  document.getElementById("race").replaceWith(orderEditor(raceItems, !w.open, (ids) => { racePicks = ids; }));

  const save = document.getElementById("save");
  if (save) {
    save.onclick = async () => {
      try {
        await api("PUT", `/api/weekend/${round}`, { qualifying: qualiPicks, race: racePicks });
        document.getElementById("saved").textContent = "Saved";
      } catch (err) {
        showError(err.message);
      }
    };
  }
}

async function viewSeason() {
  const s = await api("GET", "/api/season-picks");
  if (!me.user) return (location.hash = "#/login");
  const driverLookup = Object.fromEntries(s.entrants.drivers.map((d) => [d.id, d.name]));
  const consLookup = Object.fromEntries(s.entrants.constructors.map((c) => [c.id, c.name]));
  let driverIds = s.picks ? s.picks.drivers : s.entrants.drivers.map((d) => d.id);
  let consIds = s.picks ? s.picks.constructors : s.entrants.constructors.map((c) => c.id);

  const scoreText = s.score ? `<p class="muted">Season points so far: ${Math.round(s.score.total)}</p>` : "";
  app.innerHTML = `
    <h1>${s.year} season predictions</h1>
    <p class="muted">Final championship orders. Worth far more than a single weekend.
      ${s.open ? `Locks at ${fmtDate(s.lockAt)}.` : `Locked at ${fmtDate(s.lockAt)}.`}</p>
    <p class="error" id="error" hidden></p>
    ${scoreText}
    <div class="columns">
      <section class="card"><h2>Drivers' championship</h2><div id="drivers"></div></section>
      <section class="card"><h2>Constructors' championship</h2><div id="cons"></div></section>
    </div>
    ${s.open ? `<div class="sticky-save"><button id="save" class="wide">Save season picks</button> <p id="saved" class="muted" aria-live="polite"></p></div>` : ""}`;

  document.getElementById("drivers").replaceWith(orderEditor(orderFromIds(driverIds, driverLookup), !s.open, (ids) => { driverIds = ids; }));
  document.getElementById("cons").replaceWith(orderEditor(orderFromIds(consIds, consLookup), !s.open, (ids) => { consIds = ids; }));

  const save = document.getElementById("save");
  if (save) {
    save.onclick = async () => {
      try {
        await api("PUT", "/api/season-picks", { drivers: driverIds, constructors: consIds });
        document.getElementById("saved").textContent = "Saved";
      } catch (err) {
        showError(err.message);
      }
    };
  }
}

function leaderboardTable(rows) {
  if (!rows.length) return `<p class="muted">Nobody here yet.</p>`;
  return `<table class="responsive leaderboard">
    <thead><tr><th>#</th><th>Player</th><th>Weekends</th><th>Season</th><th>Total</th></tr></thead>
    <tbody>${rows.map((r, i) => `
      <tr class="${me.user && r.username.toLowerCase() === me.user.username.toLowerCase() ? "me" : ""}">
        <td class="rd">${i + 1}</td>
        <td class="grand-prix">${esc(r.username)}</td>
        <td class="num"><span class="label">Weekends</span> ${Math.round(r.weekend)}</td>
        <td class="num"><span class="label">Season</span> ${Math.round(r.season)}</td>
        <td class="num total"><strong>${Math.round(r.total)}</strong></td>
      </tr>`).join("")}</tbody>
  </table>`;
}

async function viewLeagues() {
  if (!me.user) return (location.hash = "#/login");
  const { leagues } = await api("GET", "/api/leagues");
  app.innerHTML = `
    <h1>Leagues</h1>
    <div class="columns">
      <section class="card">
        <h2>Your leagues</h2>
        ${leagues.length ? `<ul class="plain">${leagues.map((l) => `<li><a href="#/league/${l.id}">${esc(l.name)}</a> <span class="muted">(${l.members} members)</span></li>`).join("")}</ul>`
          : `<p class="muted">You are not in any leagues yet.</p>`}
      </section>
      <section class="card">
        <h2>Create a league</h2>
        <form id="create"><input name="name" placeholder="League name" required maxlength="40"> <button>Create</button></form>
        <h2>Join with a code</h2>
        <form id="join"><input name="code" placeholder="Invite code" required maxlength="6"> <button>Join</button></form>
      </section>
    </div>
    <p class="error" id="error" hidden></p>`;

  document.getElementById("create").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const { id } = await api("POST", "/api/leagues", { name: new FormData(e.target).get("name") });
      location.hash = `#/league/${id}`;
    } catch (err) { showError(err.message); }
  };
  document.getElementById("join").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const { id } = await api("POST", "/api/leagues/join", { code: new FormData(e.target).get("code") });
      location.hash = `#/league/${id}`;
    } catch (err) { showError(err.message); }
  };
}

async function viewLeague(id) {
  if (!me.user) return (location.hash = "#/login");
  const l = await api("GET", `/api/leagues/${id}`);
  app.innerHTML = `
    <h1>${esc(l.name)}</h1>
    <p class="muted">Invite code: <strong>${esc(l.inviteCode)}</strong></p>
    <section class="card">${leaderboardTable(l.leaderboard)}</section>
    <p><a href="#/leagues">Back to leagues</a></p>`;
}

async function viewGlobal() {
  const { leaderboard } = await api("GET", "/api/leaderboard/global");
  app.innerHTML = `
    <h1>Global rankings</h1>
    <section class="card">${leaderboardTable(leaderboard)}</section>`;
}

// ---------- router ----------

async function render() {
  if (!me) await loadMe();
  const hash = location.hash.replace(/^#\/?/, "") || "weekends";
  const [page, arg] = hash.split("/");
  // Highlight the matching bottom tab (weekend/login/league pages map to their section).
  const section = { weekend: "weekends", league: "leagues", login: "", register: "" }[page] || page;
  document.querySelectorAll("nav.tabs a").forEach((a) => a.classList.toggle("active", a.dataset.tab === section));
  const guard = ["weekend", "season", "leagues", "league"].includes(page) && !me.user;
  try {
    if (guard) return viewLogin();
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

window.addEventListener("hashchange", render);
render();
