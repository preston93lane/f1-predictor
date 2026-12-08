# Fantasy F1 Predictor

Predict the grid, the race and the final championships. Score on how close you get.

## Run it

Requires Node 22.13 or newer (uses the built-in `node:sqlite`, no installs).

```powershell
cd C:\Users\prest\omni-test\f1-predictor
npm test          # scoring unit tests
npm start         # http://localhost:3000
```

Environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `F1_SEASON` | current UTC year | Season to play (the 2026 season has already finished, so use 2027 once it is scheduled) |
| `F1_DB` | `data/f1.db` | SQLite file |
| `F1_NOW` | real time | Override the clock for testing lock times |

Live data comes from Jolpica-F1 (the maintained Ergast mirror). The server syncs on startup and every 30 minutes.

## Rules

**Weekend picks.** Each weekend you order the grid twice: once for qualifying and once for the race.
- Picks lock when qualifying starts. You can change them any time before then.
- Each driver scores 10 points for an exact position, minus 2 for each place off (0 at five or more places off).
- Predicting a podium finisher in the top three earns +5, and +5 more for the exact slot.
- Predicting the winner (pole in qualifying) earns +10.
- Race points count 1.5x. Qualifying counts 1x.

**Season picks.** Once per season you order the final drivers' and constructors' championships.
- Picks lock before the first session of the season.
- Each position is worth 100 points for an exact place, minus 20 per place off.
- A correct champion earns +200. Constructors use the same rules.

**Replacements and cancellations.**
- A cancelled round has no result, so it scores nothing and nobody loses points.
- A driver in your pick who never appears in the official result is ranked one place below the last finisher.
- A driver who is in the result but not in your pick is ignored, so substitutes never cost you points.
- Season picks rank drivers and constructors by the final standings, so a driver who scored no points counts as unranked.

**Leagues and global rankings.** Create a league and share its six-character invite code. Global rankings include everyone.

## Layout

| File | What it does |
|---|---|
| `scoring.js` | All scoring rules (`RULES` at the top) |
| `scoring.test.js` | Unit tests for the scoring rules |
| `f1data.js` | Jolpica client: schedule, entries, results, standings |
| `db.js` | SQLite schema |
| `server.js` | HTTP API, sign-in, leagues, leaderboards, data sync |
| `public/` | Single-page front end (plain JS, no build step) |

## Known limitations

- **Season pick list.** The season list comes from the season's entry list. A driver who joins mid-season and is not on that list cannot be picked, and their championship position still shifts the ranks of everyone else's picks.
- **Sprint weekends.** Sprints are ignored. Only qualifying and the race score.
- **No email or password reset.** Accounts are username and password only.
