import test from "node:test";
import assert from "node:assert/strict";
import {
  positionPoints,
  scoreSession,
  scoreStandings,
  scoreWeekend,
  scoreSeason,
  validateOrder,
} from "./supabase/functions/f1-sync/scoring.js";

const GRID = ["VER", "NOR", "LEC", "HAM", "RUS", "PIA", "SAI", "ALO", "ALB", "STR",
  "GAS", "OCO", "TSU", "HUL", "BOT", "ZHO", "MAG", "RIC", "SAR", "LAW"];

test("weekend position points fall off by 2 per place, floored at 0", () => {
  assert.equal(positionPoints(1, 1), 10);
  assert.equal(positionPoints(1, 2), 8);
  assert.equal(positionPoints(1, 5), 2);
  assert.equal(positionPoints(1, 6), 0);
});

test("perfect weekend session scores every position plus bonuses", () => {
  const { total, breakdown } = scoreSession(GRID, GRID);
  assert.equal(total, 240); // 200 positions + 3 x (5 + 5) podium + 10 winner
  assert.equal(breakdown.length, 20);
});

test("podium driver in wrong podium slot gets podium bonus only", () => {
  const predicted = [...GRID];
  [predicted[0], predicted[1]] = [predicted[1], predicted[0]];
  const { breakdown } = scoreSession(predicted, GRID);
  const ver = breakdown.find((b) => b.driver === "VER");
  assert.equal(ver.points, 8);
  assert.equal(ver.bonus, 5);
  const nor = breakdown.find((b) => b.driver === "NOR");
  assert.equal(nor.bonus, 5); // predicted P1, actual P2: no winner bonus
});

test("driver predicted on podium but finishing last earns nothing", () => {
  const predicted = [...GRID];
  const lawIdx = predicted.indexOf("LAW");
  [predicted[2], predicted[lawIdx]] = [predicted[lawIdx], predicted[2]];
  const { breakdown } = scoreSession(predicted, GRID);
  const law = breakdown.find((b) => b.driver === "LAW");
  assert.equal(law.points, 0);
  assert.equal(law.bonus, 0);
});

test("predicted driver missing from result is scored as one place below the last finisher", () => {
  const predicted = ["XXX", ...GRID.slice(1)];
  const { breakdown } = scoreSession(predicted, GRID);
  const xxx = breakdown.find((b) => b.driver === "XXX");
  assert.equal(xxx.actual, 21);
  assert.equal(xxx.points, 0);
});

test("drivers in the result but not in the prediction are ignored", () => {
  const predicted = GRID.slice(0, 19); // replacement/sub not picked
  const { breakdown } = scoreSession(predicted, GRID);
  assert.equal(breakdown.length, 19);
});

test("weekend total applies session weights and skips unscored sessions", () => {
  const both = scoreWeekend({ qualifying: GRID, race: GRID }, { qualifying: GRID, race: GRID });
  assert.equal(both.qualifying.weighted, 240);
  assert.equal(both.race.weighted, 360);
  assert.equal(both.total, 600);

  const qualiOnly = scoreWeekend({ qualifying: GRID, race: GRID }, { qualifying: GRID, race: [] });
  assert.equal(qualiOnly.race.scored, false);
  assert.equal(qualiOnly.total, 240);
});

test("cancelled weekend (no results) scores zero", () => {
  const out = scoreWeekend({ qualifying: GRID, race: GRID }, { qualifying: [], race: [] });
  assert.equal(out.total, 0);
});

test("season scoring: exact order gets full points plus champion bonus", () => {
  const drivers = ["A", "B", "C"];
  const { total, breakdown } = scoreStandings(drivers, drivers);
  assert.equal(total, 3 * 100 + 200);
  assert.equal(breakdown[0].bonus, 200);
});

test("season scoring uses larger per-place penalty than weekend", () => {
  const { breakdown } = scoreStandings(["A", "B"], ["B", "A"]);
  assert.equal(breakdown[0].points, 80); // 100 - 20
  assert.equal(breakdown[0].bonus, 0);
});

test("season scoring treats drivers with no points as unranked", () => {
  const { breakdown } = scoreStandings(["Z"], ["A", "B"]);
  assert.equal(breakdown[0].actual, 3);
});

test("scoreSeason only scores sections with results", () => {
  const out = scoreSeason({ drivers: GRID, constructors: ["X", "Y"] }, { drivers: GRID, constructors: [] });
  assert.equal(out.drivers.scored, true);
  assert.equal(out.constructors.scored, false);
  assert.equal(out.total, out.drivers.total);
});

test("validateOrder rejects duplicates, empty and blank codes", () => {
  assert.match(validateOrder(["VER", "VER"]), /more than once/);
  assert.match(validateOrder([]), /non-empty/);
  assert.match(validateOrder(["VER", " "]), /non-empty/);
  assert.equal(validateOrder(["VER", "NOR"]), null);
});
