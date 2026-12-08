// f1-sync: pulls the schedule, entries and results from Jolpica-F1, stores them,
// then recomputes every player's weekend and season scores.
//
// Called every 30 minutes by pg_cron (see supabase/cron.sql) and can be run by hand:
//   curl -X POST https://<project>.supabase.co/functions/v1/f1-sync -H "Authorization: Bearer <anon key>"
//
// Uses the service role key, which Supabase provides automatically to edge functions.
import { createClient } from "npm:@supabase/supabase-js@2";
import * as f1 from "./f1data.js";
import { scoreWeekend, scoreSeason } from "./scoring.js";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

const DAY_MS = 24 * 60 * 60 * 1000;
// Results for a round are re-checked until the race is this old; after that they are final.
const FINAL_AFTER_MS = 3 * DAY_MS;
const MAX_ROUNDS_PER_RUN = 6;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function check<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data;
}

Deno.serve(async () => {
  try {
    const summary = await runSync();
    await supabase.from("f1_config").update({ last_sync: new Date().toISOString(), last_sync_error: null }).eq("id", 1);
    return Response.json({ ok: true, ...summary });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await supabase.from("f1_config").update({ last_sync_error: message }).eq("id", 1);
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
});

async function runSync() {
  const config = check(await supabase.from("f1_config").select("active_year").eq("id", 1).single());
  const year: number = config.active_year;
  const now = new Date();

  // 1. Schedule and entry lists.
  const schedule = await f1.getSchedule(year);
  check(await supabase.from("f1_schedule").upsert(
    schedule.map((r: any) => ({
      year,
      round: r.round,
      name: r.name,
      race_start: r.raceStart ? r.raceStart.toISOString() : null,
      qualifying_start: r.qualifyingStart ? r.qualifyingStart.toISOString() : null,
    })),
    { onConflict: "year,round" },
  ));

  const entries = await f1.getEntries(year);
  check(await supabase.from("f1_entries").upsert(
    [
      { year, kind: "drivers", names: entries.drivers },
      { year, kind: "constructors", names: entries.constructors },
    ],
    { onConflict: "year,kind" },
  ));

  // 2. Results for rounds that have started and are not yet final. At most
  //    MAX_ROUNDS_PER_RUN rounds per call, so the public API is not flooded; the
  //    30-minute cron catches up on the rest.
  let roundsFetched = 0;
  for (const r of schedule) {
    if (roundsFetched >= MAX_ROUNDS_PER_RUN) break;
    if (!r.raceStart || r.raceStart > now) continue;
    const stored = check(await supabase.from("f1_session_results").select("session").eq("year", year).eq("round", r.round));
    const haveBoth = stored.length === 2;
    if (haveBoth && now.getTime() - r.raceStart.getTime() > FINAL_AFTER_MS) continue;

    const results = await f1.getRoundResults(year, r.round);
    roundsFetched++;
    const rows = (["qualifying", "race"] as const)
      .filter((s) => results[s].length > 0)
      .map((s) => ({ year, round: r.round, session: s, order_ids: results[s], fetched_at: now.toISOString() }));
    if (rows.length) {
      check(await supabase.from("f1_session_results").upsert(rows, { onConflict: "year,round,session" }));
    }
    await sleep(1500); // be gentle with the public API
  }

  // 3. Weekend scores for every pick that has a result.
  await scoreWeekends(year);

  // 4. Season scores once every round is finished. A round is finished when its race has a
  //    classification or is more than three days old (cancelled rounds never get one).
  const raced = check(await supabase.from("f1_session_results").select("round").eq("year", year).eq("session", "race"));
  const racedRounds = new Set(raced.map((r: any) => r.round));
  const allFinished = schedule.length > 0 && schedule.every((r: any) =>
    racedRounds.has(r.round) || (r.raceStart && now.getTime() - r.raceStart.getTime() > FINAL_AFTER_MS)
  );

  let seasonScored = false;
  if (allFinished) {
    const standings = await f1.getStandings(year);
    check(await supabase.from("f1_season_results").upsert(
      [
        { year, kind: "drivers", order_ids: standings.drivers, fetched_at: now.toISOString() },
        { year, kind: "constructors", order_ids: standings.constructors, fetched_at: now.toISOString() },
      ],
      { onConflict: "year,kind" },
    ));
    await scoreSeasons(year);
    seasonScored = true;
  }

  return { year, roundsFetched, seasonScored };
}

async function scoreWeekends(year: number) {
  const sessions = check(await supabase.from("f1_session_results").select("round, session, order_ids").eq("year", year));
  const resultsByRound = new Map<number, { qualifying: string[]; race: string[] }>();
  for (const s of sessions as any[]) {
    const entry = resultsByRound.get(s.round) ?? { qualifying: [], race: [] };
    entry[s.session as "qualifying" | "race"] = s.order_ids;
    resultsByRound.set(s.round, entry);
  }

  const picks = check(await supabase.from("f1_weekend_picks").select("user_id, round, qualifying, race").eq("year", year));
  const rows = [];
  for (const p of picks as any[]) {
    const results = resultsByRound.get(p.round);
    if (!results) continue;
    const scored = scoreWeekend({ qualifying: p.qualifying, race: p.race }, results);
    rows.push({
      user_id: p.user_id,
      year,
      round: p.round,
      qualifying: scored.qualifying.weighted,
      race: scored.race.weighted,
      total: scored.total,
    });
  }
  if (rows.length) {
    check(await supabase.from("f1_weekend_scores").upsert(rows, { onConflict: "user_id,year,round" }));
  }
}

async function scoreSeasons(year: number) {
  const actualRows = check(await supabase.from("f1_season_results").select("kind, order_ids").eq("year", year));
  const actual: Record<string, string[]> = {};
  for (const r of actualRows as any[]) actual[r.kind] = r.order_ids;

  const picks = check(await supabase.from("f1_season_picks").select("user_id, drivers, constructors").eq("year", year));
  const rows = (picks as any[]).map((p) => {
    const scored = scoreSeason({ drivers: p.drivers, constructors: p.constructors }, actual);
    return {
      user_id: p.user_id,
      year,
      drivers: scored.drivers.total,
      constructors: scored.constructors.total,
      total: scored.total,
    };
  });
  if (rows.length) {
    check(await supabase.from("f1_season_scores").upsert(rows, { onConflict: "user_id,year" }));
  }
}
