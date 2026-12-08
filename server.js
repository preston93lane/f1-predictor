// Fantasy F1 prediction game: HTTP server, auth, leagues, live data sync.
// Run with: node server.js   (env: PORT, F1_SEASON, F1_NOW for testing lock times)
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { openDatabase } = require("./db");
const f1 = require("./f1data");
const { scoreWeekend, scoreSeason } = require("./scoring");

const PORT = Number(process.env.PORT) || 3000;
const YEAR = Number(process.env.F1_SEASON) || new Date().getUTCFullYear();
const now = () => (process.env.F1_NOW ? new Date(process.env.F1_NOW) : new Date());
const SYNC_EVERY_MS = 30 * 60 * 1000;
const SESSION_DAYS = 30;
const PUBLIC_DIR = path.join(__dirname, "public");

const db = openDatabase(process.env.F1_DB || undefined);
const q = (sql) => db.prepare(sql);

// ---------- helpers ----------

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error("Body too large"), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

function verifyPassword(password, stored) {
  const [saltHex, hashHex] = stored.split(":");
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

function currentUser(req) {
  const cookie = req.headers.cookie || "";
  const match = cookie.match(/(?:^|;\s*)sid=([a-f0-9]{64})/);
  if (!match) return null;
  const row = q(
    "SELECT u.id, u.username, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?"
  ).get(match[1]);
  if (!row || row.expires_at < now().getTime()) return null;
  return { id: row.id, username: row.username, token: match[1] };
}

function requireUser(req, res) {
  const user = currentUser(req);
  if (!user) json(res, 401, { error: "Sign in first" });
  return user;
}

// Lock: picks close at the start of qualifying (or the race if quali is not scheduled).
function lockFor(entry) {
  return entry.qualifying_start || entry.race_start;
}

function isOpen(lockAt) {
  return lockAt && now() < new Date(lockAt);
}

function scheduleRows(year) {
  return q("SELECT * FROM schedule WHERE year = ? ORDER BY round").all(year);
}

function namesFor(year, kind) {
  const row = q("SELECT names FROM entries WHERE year = ? AND kind = ?").get(year, kind);
  return row ? JSON.parse(row.names) : {};
}

function resultsFor(year, round) {
  const rows = q("SELECT session, order_json FROM session_results WHERE year = ? AND round = ?").all(year, round);
  const out = { qualifying: [], race: [] };
  for (const r of rows) out[r.session] = JSON.parse(r.order_json);
  return out;
}

function seasonResults(year) {
  const rows = q("SELECT kind, order_json FROM season_results WHERE year = ?").all(year);
  const out = { drivers: [], constructors: [] };
  for (const r of rows) out[r.kind] = JSON.parse(r.order_json);
  return out;
}

// Current grid for weekend picks: drivers from the latest race classification,
// or the full entry list before the first race.
function weekendGrid(year) {
  const races = q(
    "SELECT order_json FROM session_results WHERE year = ? AND session = 'race' ORDER BY round DESC"
  ).all(year);
  const latest = races.map((r) => JSON.parse(r.order_json)).find((o) => o.length > 0);
  const names = namesFor(year, "drivers");
  const ids = latest || Object.keys(names);
  return ids.map((id) => ({ id, name: names[id] || id }));
}

function seasonEntrants(year) {
  const drivers = namesFor(year, "drivers");
  const constructors = namesFor(year, "constructors");
  return {
    drivers: Object.keys(drivers).map((id) => ({ id, name: drivers[id] })),
    constructors: Object.keys(constructors).map((id) => ({ id, name: constructors[id] })),
  };
}

function seasonLockAt(year) {
  const first = scheduleRows(year)[0];
  return first ? lockFor(first) : null;
}

function isPermutation(pick, expectedIds) {
  if (!Array.isArray(pick) || pick.length !== expectedIds.length) return false;
  const expected = new Set(expectedIds);
  const seen = new Set(pick);
  return seen.size === pick.length && pick.every((id) => expected.has(id));
}

// ---------- scoring glue ----------

function scoresForUsers(year, userIds) {
  const scores = new Map();
  for (const id of userIds) scores.set(id, { weekend: 0, season: 0, total: 0, rounds: {} });

  const rounds = scheduleRows(year);
  const actualSeason = seasonResults(year);
  for (const entry of rounds) {
    const results = resultsFor(year, entry.round);
    if (!results.race.length && !results.qualifying.length) continue;
    const picks = q("SELECT user_id, qualifying, race FROM weekend_picks WHERE year = ? AND round = ?").all(year, entry.round);
    for (const p of picks) {
      if (!scores.has(p.user_id)) continue;
      const { total } = scoreWeekend(
        { qualifying: JSON.parse(p.qualifying), race: JSON.parse(p.race) },
        results
      );
      const s = scores.get(p.user_id);
      s.rounds[entry.round] = total;
      s.weekend += total;
    }
  }

  const seasonPicks = q("SELECT user_id, drivers, constructors FROM season_picks WHERE year = ?").all(year);
  for (const p of seasonPicks) {
    if (!scores.has(p.user_id)) continue;
    const { total } = scoreSeason(
      { drivers: JSON.parse(p.drivers), constructors: JSON.parse(p.constructors) },
      actualSeason
    );
    scores.get(p.user_id).season = total;
  }

  for (const s of scores.values()) s.total = s.weekend + s.season;
  return scores;
}

function leaderboardRows(year, users, scores) {
  return users
    .map((u) => ({ userId: u.id, username: u.username, ...scores.get(u.id) }))
    .sort((a, b) => b.total - a.total || a.username.localeCompare(b.username));
}

// ---------- data sync ----------

let lastSync = null;
let syncing = false;

async function syncSeason(year) {
  const schedule = await f1.getSchedule(year);
  const upsertSchedule = q(
    `INSERT INTO schedule (year, round, name, race_start, qualifying_start) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(year, round) DO UPDATE SET name = excluded.name,
       race_start = excluded.race_start, qualifying_start = excluded.qualifying_start`
  );
  for (const r of schedule) {
    upsertSchedule.run(
      year,
      r.round,
      r.name,
      r.raceStart ? r.raceStart.toISOString() : null,
      r.qualifyingStart ? r.qualifyingStart.toISOString() : null
    );
  }

  const entries = await f1.getEntries(year);
  const upsertEntries = q(
    "INSERT INTO entries (year, kind, names) VALUES (?, ?, ?) ON CONFLICT(year, kind) DO UPDATE SET names = excluded.names"
  );
  upsertEntries.run(year, "drivers", JSON.stringify(entries.drivers));
  upsertEntries.run(year, "constructors", JSON.stringify(entries.constructors));

  const upsertResult = q(
    `INSERT INTO session_results (year, round, session, order_json, fetched_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(year, round, session) DO UPDATE SET order_json = excluded.order_json, fetched_at = excluded.fetched_at`
  );
  // Only fetch rounds that have started and are not yet final. A round counts as final
  // once its race is more than 3 days old and both sessions are stored.
  const FINAL_AFTER_MS = 3 * 24 * 60 * 60 * 1000;
  const started = schedule.filter((r) => r.raceStart && r.raceStart < now());
  for (const r of started) {
    const stored = q("SELECT session FROM session_results WHERE year = ? AND round = ?").all(year, r.round);
    const haveBoth = stored.length === 2;
    if (haveBoth && now() - r.raceStart > FINAL_AFTER_MS) continue;
    const results = await f1.getRoundResults(year, r.round);
    await new Promise((res) => setTimeout(res, 400)); // stay gentle on the API
    for (const session of ["qualifying", "race"]) {
      if (results[session].length) {
        upsertResult.run(year, r.round, session, JSON.stringify(results[session]), now().toISOString());
      }
    }
  }

  // Season is complete once every scheduled race has a classification.
  const allRaced = schedule.length > 0 && schedule.every((r) => {
    const row = q("SELECT 1 FROM session_results WHERE year = ? AND round = ? AND session = 'race'").get(year, r.round);
    return Boolean(row);
  });
  if (allRaced) {
    const standings = await f1.getStandings(year);
    const upsertSeason = q(
      `INSERT INTO season_results (year, kind, order_json, fetched_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(year, kind) DO UPDATE SET order_json = excluded.order_json, fetched_at = excluded.fetched_at`
    );
    upsertSeason.run(year, "drivers", JSON.stringify(standings.drivers), now().toISOString());
    upsertSeason.run(year, "constructors", JSON.stringify(standings.constructors), now().toISOString());
  }
}

async function runSync() {
  if (syncing) return;
  syncing = true;
  try {
    await syncSeason(YEAR);
    lastSync = now().toISOString();
    console.log(`[sync] ${YEAR} ok at ${lastSync}`);
  } catch (err) {
    console.error(`[sync] failed: ${err.message}`);
  } finally {
    syncing = false;
  }
}

// ---------- routes ----------

const routes = [];
function route(method, pattern, handler) {
  routes.push({ method, pattern, handler });
}

route("POST", /^\/api\/register$/, async (req, res) => {
  const { username, password } = await readBody(req);
  if (typeof username !== "string" || !/^[A-Za-z0-9_]{3,20}$/.test(username)) {
    return json(res, 400, { error: "Username must be 3-20 letters, numbers or underscores" });
  }
  if (typeof password !== "string" || password.length < 8) {
    return json(res, 400, { error: "Password must be at least 8 characters" });
  }
  if (q("SELECT 1 FROM users WHERE username = ?").get(username)) {
    return json(res, 409, { error: "That username is taken" });
  }
  const info = q("INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)").run(
    username,
    hashPassword(password),
    now().toISOString()
  );
  await createSession(res, Number(info.lastInsertRowid), username);
});

route("POST", /^\/api\/login$/, async (req, res) => {
  const { username, password } = await readBody(req);
  const user = typeof username === "string"
    ? q("SELECT id, username, password_hash FROM users WHERE username = ?").get(username)
    : null;
  if (!user || typeof password !== "string" || !verifyPassword(password, user.password_hash)) {
    return json(res, 401, { error: "Wrong username or password" });
  }
  await createSession(res, user.id, user.username);
});

route("POST", /^\/api\/logout$/, async (req, res) => {
  const user = currentUser(req);
  if (user) q("DELETE FROM sessions WHERE token = ?").run(user.token);
  res.setHeader("set-cookie", "sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
  json(res, 200, { ok: true });
});

route("GET", /^\/api\/me$/, async (req, res) => {
  const user = currentUser(req);
  json(res, 200, { user: user ? { id: user.id, username: user.username } : null, year: YEAR, lastSync });
});

route("GET", /^\/api\/season$/, async (req, res) => {
  const rounds = scheduleRows(YEAR).map((r) => {
    const lockAt = lockFor(r);
    const results = resultsFor(YEAR, r.round);
    return {
      round: r.round,
      name: r.name,
      raceStart: r.race_start,
      qualifyingStart: r.qualifying_start,
      lockAt,
      open: Boolean(isOpen(lockAt)),
      qualifyingScored: results.qualifying.length > 0,
      raceScored: results.race.length > 0,
    };
  });
  const seasonLock = seasonLockAt(YEAR);
  json(res, 200, {
    year: YEAR,
    rounds,
    seasonLockAt: seasonLock,
    seasonOpen: Boolean(isOpen(seasonLock)),
    seasonComplete: seasonResults(YEAR).drivers.length > 0,
  });
});

route("GET", /^\/api\/weekend\/(\d+)$/, async (req, res, [round]) => {
  const user = currentUser(req);
  const entry = q("SELECT * FROM schedule WHERE year = ? AND round = ?").get(YEAR, Number(round));
  if (!entry) return json(res, 404, { error: "No such round" });
  const lockAt = lockFor(entry);
  const names = namesFor(YEAR, "drivers");
  const results = resultsFor(YEAR, entry.round);
  const pick = user
    ? q("SELECT qualifying, race FROM weekend_picks WHERE user_id = ? AND year = ? AND round = ?").get(user.id, YEAR, entry.round)
    : null;
  const picks = pick ? { qualifying: JSON.parse(pick.qualifying), race: JSON.parse(pick.race) } : null;
  json(res, 200, {
    round: entry.round,
    name: entry.name,
    lockAt,
    open: Boolean(isOpen(lockAt)),
    grid: weekendGrid(YEAR),
    picks,
    results: {
      qualifying: results.qualifying.map((id) => ({ id, name: names[id] || id })),
      race: results.race.map((id) => ({ id, name: names[id] || id })),
    },
    score: picks ? scoreWeekend(picks, results) : null,
  });
});

route("PUT", /^\/api\/weekend\/(\d+)$/, async (req, res, [round]) => {
  const user = requireUser(req, res);
  if (!user) return;
  const entry = q("SELECT * FROM schedule WHERE year = ? AND round = ?").get(YEAR, Number(round));
  if (!entry) return json(res, 404, { error: "No such round" });
  if (!isOpen(lockFor(entry))) return json(res, 423, { error: "Picks are locked for this weekend" });

  const body = await readBody(req);
  const grid = weekendGrid(YEAR).map((d) => d.id);
  if (!isPermutation(body.qualifying, grid) || !isPermutation(body.race, grid)) {
    return json(res, 400, { error: `Qualifying and race orders must each list all ${grid.length} drivers once` });
  }
  q(
    `INSERT INTO weekend_picks (user_id, year, round, qualifying, race, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, year, round) DO UPDATE SET qualifying = excluded.qualifying,
       race = excluded.race, updated_at = excluded.updated_at`
  ).run(user.id, YEAR, entry.round, JSON.stringify(body.qualifying), JSON.stringify(body.race), now().toISOString());
  json(res, 200, { ok: true });
});

route("GET", /^\/api\/season-picks$/, async (req, res) => {
  const user = currentUser(req);
  const lockAt = seasonLockAt(YEAR);
  const entrants = seasonEntrants(YEAR);
  const actual = seasonResults(YEAR);
  const row = user
    ? q("SELECT drivers, constructors FROM season_picks WHERE user_id = ? AND year = ?").get(user.id, YEAR)
    : null;
  const picks = row ? { drivers: JSON.parse(row.drivers), constructors: JSON.parse(row.constructors) } : null;
  json(res, 200, {
    year: YEAR,
    lockAt,
    open: Boolean(isOpen(lockAt)),
    entrants,
    picks,
    actual,
    score: picks ? scoreSeason(picks, actual) : null,
  });
});

route("PUT", /^\/api\/season-picks$/, async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!isOpen(seasonLockAt(YEAR))) return json(res, 423, { error: "Season picks are locked" });
  const body = await readBody(req);
  const entrants = seasonEntrants(YEAR);
  if (!isPermutation(body.drivers, entrants.drivers.map((d) => d.id)) ||
      !isPermutation(body.constructors, entrants.constructors.map((c) => c.id))) {
    return json(res, 400, { error: "Drivers and constructors must each list every entrant once" });
  }
  q(
    `INSERT INTO season_picks (user_id, year, drivers, constructors, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, year) DO UPDATE SET drivers = excluded.drivers,
       constructors = excluded.constructors, updated_at = excluded.updated_at`
  ).run(user.id, YEAR, JSON.stringify(body.drivers), JSON.stringify(body.constructors), now().toISOString());
  json(res, 200, { ok: true });
});

route("GET", /^\/api\/leagues$/, async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const rows = q(
    `SELECT l.id, l.name, l.invite_code, l.owner_id,
       (SELECT COUNT(*) FROM league_members m WHERE m.league_id = l.id) AS members
     FROM leagues l JOIN league_members lm ON lm.league_id = l.id WHERE lm.user_id = ? ORDER BY l.name`
  ).all(user.id);
  json(res, 200, { leagues: rows.map((r) => ({ id: r.id, name: r.name, inviteCode: r.invite_code, members: r.members, owner: r.owner_id === user.id })) });
});

route("POST", /^\/api\/leagues$/, async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const { name } = await readBody(req);
  if (typeof name !== "string" || name.trim().length < 2 || name.length > 40) {
    return json(res, 400, { error: "League name must be 2-40 characters" });
  }
  let code;
  do code = crypto.randomBytes(4).toString("hex").slice(0, 6).toUpperCase();
  while (q("SELECT 1 FROM leagues WHERE invite_code = ?").get(code));
  const info = q("INSERT INTO leagues (name, invite_code, owner_id, created_at) VALUES (?, ?, ?, ?)").run(
    name.trim(), code, user.id, now().toISOString()
  );
  q("INSERT INTO league_members (league_id, user_id) VALUES (?, ?)").run(Number(info.lastInsertRowid), user.id);
  json(res, 201, { id: Number(info.lastInsertRowid), inviteCode: code });
});

route("POST", /^\/api\/leagues\/join$/, async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const { code } = await readBody(req);
  const league = typeof code === "string"
    ? q("SELECT id FROM leagues WHERE invite_code = ?").get(code.trim().toUpperCase())
    : null;
  if (!league) return json(res, 404, { error: "No league with that code" });
  q("INSERT OR IGNORE INTO league_members (league_id, user_id) VALUES (?, ?)").run(league.id, user.id);
  json(res, 200, { id: league.id });
});

route("GET", /^\/api\/leagues\/(\d+)$/, async (req, res, [id]) => {
  const user = requireUser(req, res);
  if (!user) return;
  const league = q("SELECT id, name, invite_code, owner_id FROM leagues WHERE id = ?").get(Number(id));
  const member = league && q("SELECT 1 FROM league_members WHERE league_id = ? AND user_id = ?").get(league.id, user.id);
  if (!member) return json(res, 404, { error: "League not found" });
  const users = q(
    `SELECT u.id, u.username FROM users u JOIN league_members m ON m.user_id = u.id WHERE m.league_id = ?`
  ).all(league.id);
  const scores = scoresForUsers(YEAR, users.map((u) => u.id));
  json(res, 200, {
    id: league.id,
    name: league.name,
    inviteCode: league.invite_code,
    owner: league.owner_id === user.id,
    leaderboard: leaderboardRows(YEAR, users, scores),
  });
});

route("GET", /^\/api\/leaderboard\/global$/, async (req, res) => {
  const users = q("SELECT id, username FROM users").all();
  const scores = scoresForUsers(YEAR, users.map((u) => u.id));
  json(res, 200, { leaderboard: leaderboardRows(YEAR, users, scores) });
});

async function createSession(res, userId, username) {
  const token = crypto.randomBytes(32).toString("hex");
  const expires = now().getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  q("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)").run(token, userId, expires);
  res.setHeader("set-cookie", `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`);
  json(res, 200, { user: { id: userId, username } });
}

// ---------- static files and dispatch ----------

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };

function serveStatic(req, res) {
  const urlPath = req.url.split("?")[0];
  const file = path.normalize(path.join(PUBLIC_DIR, urlPath === "/" ? "index.html" : urlPath));
  if (!file.startsWith(PUBLIC_DIR)) return json(res, 403, { error: "Forbidden" });
  fs.readFile(file, (err, data) => {
    if (err) return json(res, 404, { error: "Not found" });
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const pathname = req.url.split("?")[0];
  if (!pathname.startsWith("/api/")) return serveStatic(req, res);

  for (const r of routes) {
    if (r.method !== req.method) continue;
    const match = pathname.match(r.pattern);
    if (!match) continue;
    try {
      await r.handler(req, res, match.slice(1));
    } catch (err) {
      console.error(err);
      json(res, err.status || 500, { error: err.status ? err.message : "Server error" });
    }
    return;
  }
  json(res, 404, { error: "Not found" });
});

if (require.main === module) {
  runSync();
  setInterval(runSync, SYNC_EVERY_MS).unref();
  server.listen(PORT, () => console.log(`F1 predictor on http://localhost:${PORT} (season ${YEAR})`));
}

module.exports = { server, runSync };
