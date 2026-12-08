// Scoring engine for the fantasy F1 prediction game.
//
// Weekend picks: a player orders the grid for qualifying and for the race.
// Season picks: a player orders the final drivers' and constructors' championships.
//
// Position points: a driver earns points for how close the predicted spot is to
// the real one. Points fall off linearly and are floored at zero.
//
// Entities that are not in the official result (for example a substitute who never
// ran, or a driver who scored no championship points) are treated as finishing one
// place below the last classified entity. Entities that are in the result but not in
// the prediction are simply ignored, so replacements and cancelled sessions never
// cost a player points they did not choose.

const RULES = {
  weekend: {
    exactPositionPoints: 10,
    pointsLostPerPlaceOff: 2,
    podiumBonus: 5,
    exactPodiumSlotBonus: 5,
    winnerBonus: 10,
    sessionWeights: { qualifying: 1, race: 1.5 },
  },
  season: {
    exactPositionPoints: 100,
    pointsLostPerPlaceOff: 20,
    championBonus: 200,
  },
};

function positionPoints(predictedPos, actualPos, rules = RULES.weekend) {
  const diff = Math.abs(predictedPos - actualPos);
  return Math.max(0, rules.exactPositionPoints - rules.pointsLostPerPlaceOff * diff);
}

// Returns null if valid, otherwise a string describing the problem.
function validateOrder(order) {
  if (!Array.isArray(order) || order.length === 0) return "order must be a non-empty array";
  const seen = new Set();
  for (const code of order) {
    if (typeof code !== "string" || code.trim() === "") {
      return "driver codes must be non-empty strings";
    }
    if (seen.has(code)) return `${code} appears more than once`;
    seen.add(code);
  }
  return null;
}

// Builds id -> 1-based position. Anything missing from the result is one place
// below the last classified entity.
function positionMap(actual) {
  const map = new Map(actual.map((id, i) => [id, i + 1]));
  const unclassified = actual.length + 1;
  return { get: (id) => (map.has(id) ? map.get(id) : unclassified) };
}

// Scores one weekend session (qualifying or race). Returns { total, breakdown }.
function scoreSession(predicted, actual, rules = RULES.weekend) {
  const problem = validateOrder(predicted);
  if (problem) throw new Error(`Invalid prediction: ${problem}`);
  const problemActual = actual.length ? validateOrder(actual) : null;
  if (problemActual) throw new Error(`Invalid result: ${problemActual}`);

  const positions = positionMap(actual);
  const podium = new Set(actual.slice(0, 3));
  let total = 0;
  const breakdown = [];

  predicted.forEach((code, predIdx) => {
    const predictedPos = predIdx + 1;
    const actualPos = positions.get(code);
    const points = positionPoints(predictedPos, actualPos, rules);
    let bonus = 0;

    if (predIdx < 3 && podium.has(code)) {
      bonus += rules.podiumBonus;
      if (actualPos === predictedPos) bonus += rules.exactPodiumSlotBonus;
    }
    if (predictedPos === 1 && actualPos === 1) bonus += rules.winnerBonus;

    total += points + bonus;
    breakdown.push({ driver: code, predicted: predictedPos, actual: actualPos, points, bonus });
  });

  return { total, breakdown };
}

// Scores a championship order (drivers or constructors). Returns { total, breakdown }.
function scoreStandings(predicted, actual, rules = RULES.season) {
  const problem = validateOrder(predicted);
  if (problem) throw new Error(`Invalid prediction: ${problem}`);

  const positions = positionMap(actual);
  let total = 0;
  const breakdown = [];

  predicted.forEach((id, predIdx) => {
    const predictedPos = predIdx + 1;
    const actualPos = positions.get(id);
    const points = positionPoints(predictedPos, actualPos, rules);
    const bonus = predictedPos === 1 && actualPos === 1 ? rules.championBonus : 0;
    total += points + bonus;
    breakdown.push({ id, predicted: predictedPos, actual: actualPos, points, bonus });
  });

  return { total, breakdown };
}

// Scores a full weekend: qualifying and race, with session weights applied.
// A session with no official result yet scores nothing (weighted = 0, scored = false).
function scoreWeekend(picks, results) {
  const out = {};
  let total = 0;
  for (const session of ["qualifying", "race"]) {
    const predicted = picks && picks[session];
    const actual = results && results[session];
    if (!predicted || !actual || actual.length === 0) {
      out[session] = { scored: false, raw: 0, weighted: 0, breakdown: [] };
      continue;
    }
    const { total: raw, breakdown } = scoreSession(predicted, actual);
    const weighted = raw * RULES.weekend.sessionWeights[session];
    out[session] = { scored: true, raw, weighted, breakdown };
    total += weighted;
  }
  out.total = total;
  return out;
}

// Scores the season: drivers' and constructors' final championship orders.
function scoreSeason(picks, results) {
  const out = {};
  let total = 0;
  for (const kind of ["drivers", "constructors"]) {
    const predicted = picks && picks[kind];
    const actual = results && results[kind];
    if (!predicted || !actual || actual.length === 0) {
      out[kind] = { scored: false, total: 0, breakdown: [] };
      continue;
    }
    const { total: t, breakdown } = scoreStandings(predicted, actual);
    out[kind] = { scored: true, total: t, breakdown };
    total += t;
  }
  out.total = total;
  return out;
}

module.exports = {
  RULES,
  positionPoints,
  validateOrder,
  scoreSession,
  scoreStandings,
  scoreWeekend,
  scoreSeason,
};
