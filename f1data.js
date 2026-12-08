// Live F1 data from Jolpica-F1 (the maintained mirror of the Ergast API).
// No API key required. Sprint sessions are ignored; only qualifying and race count.

const BASE = "https://api.jolpi.ca/ergast/f1";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(path) {
  // Jolpica rejects requests with Node's default user agent, so identify the app.
  // It also rate-limits bursts, so retry 429 and 5xx responses with backoff.
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BASE}${path}`, {
      headers: { accept: "application/json", "user-agent": "f1-predictor/0.1 (fantasy league app)" },
    });
    if (res.ok) return res.json();
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= 4) throw new Error(`Jolpica ${path} responded ${res.status}`);
    await sleep(1000 * 2 ** attempt);
  }
}

function startTime(date, time) {
  if (!date) return null;
  // Missing times (TBA) fall back to noon UTC so the lock is never earlier than the date.
  return new Date(time ? `${date}T${time}` : `${date}T12:00:00Z`);
}

function driverName(d) {
  return `${d.givenName} ${d.familyName}`;
}

// Schedule for a season. Returns [{ round, name, raceStart, qualifyingStart }].
async function getSchedule(year) {
  const json = await getJson(`/${year}.json?limit=100`);
  return json.MRData.RaceTable.Races.map((r) => ({
    round: Number(r.round),
    name: r.raceName,
    raceStart: startTime(r.date, r.time),
    qualifyingStart: r.Qualifying ? startTime(r.Qualifying.date, r.Qualifying.time) : null,
  }));
}

// Entry list for a season. Returns { drivers: { id: name }, constructors: { id: name } }.
async function getEntries(year) {
  const [drivers, constructors] = await Promise.all([
    getJson(`/${year}/drivers.json?limit=100`),
    getJson(`/${year}/constructors.json?limit=100`),
  ]);
  const driverMap = {};
  for (const d of drivers.MRData.DriverTable.Drivers) driverMap[d.driverId] = driverName(d);
  const constructorMap = {};
  for (const c of constructors.MRData.ConstructorTable.Constructors) constructorMap[c.constructorId] = c.name;
  return { drivers: driverMap, constructors: constructorMap };
}

// Official classification for one session, as ordered driver/constructor ids.
// Returns [] when the session has no results yet.
async function getRoundResults(year, round) {
  const [race, quali] = await Promise.all([
    getJson(`/${year}/${round}/results.json?limit=100`),
    getJson(`/${year}/${round}/qualifying.json?limit=100`),
  ]);
  const raceTable = race.MRData.RaceTable.Races[0];
  const qualiTable = quali.MRData.RaceTable.Races[0];
  return {
    race: raceTable ? raceTable.Results.map((r) => r.Driver.driverId) : [],
    qualifying: qualiTable ? qualiTable.QualifyingResults.map((r) => r.Driver.driverId) : [],
  };
}

// Final championship orders for a season. Returns { drivers: [ids], constructors: [ids] }.
// Only drivers and constructors who scored points appear; the rest are unranked.
async function getStandings(year) {
  const [drivers, constructors] = await Promise.all([
    getJson(`/${year}/driverstandings.json?limit=100`),
    getJson(`/${year}/constructorstandings.json?limit=100`),
  ]);
  const dList = drivers.MRData.StandingsTable.StandingsLists[0];
  const cList = constructors.MRData.StandingsTable.StandingsLists[0];
  return {
    drivers: dList ? dList.DriverStandings.map((s) => s.Driver.driverId) : [],
    constructors: cList ? cList.ConstructorStandings.map((s) => s.Constructor.constructorId) : [],
  };
}

module.exports = { getSchedule, getEntries, getRoundResults, getStandings };
