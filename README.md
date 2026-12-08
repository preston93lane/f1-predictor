# Fantasy F1 Predictor

Predict the grid, the race and the final championships. Score on how close you get.

Live site (GitHub Pages): https://preston93lane.github.io/f1-predictor/
Backend: Supabase project `jspnmcweqzzeliqiznxb`.

## How it fits together

| Part | Where | What it does |
|---|---|---|
| Front end | `docs/` on GitHub Pages | Phone-first single page app. Talks to Supabase directly. |
| Database and auth | Supabase Postgres + Auth | Tables, row level security, pick validation, leaderboards (`supabase/migrations/`). |
| Sync and scoring | Supabase edge function `f1-sync` (`supabase/functions/f1-sync/`) | Pulls schedule, entries and results from Jolpica-F1, then scores everyone. |
| Sync schedule | pg_cron, every 30 minutes (`supabase/cron.sql`) | Keeps results current during race weekends. |
| Weekly keepalive | GitHub Actions (`.github/workflows/keepalive.yml`) | Reads from the database every Monday so the free project does not pause. |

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

**Leagues and global rankings.** Create a league and share its six-character invite code. Global rankings include everyone.

## One-time setup

1. **Turn off email confirmation.** Players sign up with a username, which is stored as a placeholder email that is never sent to. In the Supabase dashboard go to *Authentication → Sign In / Providers → Email* and switch off **Confirm email**.
2. **Deploy the database.** The migration is already applied to the project. To rebuild elsewhere, run `supabase/migrations/0001_f1_schema.sql`.
3. **Deploy the sync function.** `supabase functions deploy f1-sync` (or the dashboard). Its `verify_jwt` setting stays on.
4. **Schedule sync.** Run `supabase/cron.sql` once in the SQL editor.
5. **Turn on GitHub Pages.** Settings → Pages → deploy from branch `main`, folder `/docs`.

Set the active season in the database when the new calendar is published:

```sql
update f1_config set active_year = 2027 where id = 1;
```

## Local tests

```powershell
npm test   # scoring unit tests
```

## Layout

| Path | What it does |
|---|---|
| `docs/` | Front end (HTML, CSS, `app.js`, `config.js`, home-screen manifest and icons) |
| `supabase/migrations/0001_f1_schema.sql` | Tables, helper functions, pick validation triggers, RPCs, RLS |
| `supabase/functions/f1-sync/index.ts` | Sync and scoring job |
| `supabase/functions/f1-sync/scoring.js` | All scoring rules (`RULES` at the top) |
| `supabase/functions/f1-sync/f1data.js` | Jolpica-F1 client |
| `supabase/cron.sql` | The 30-minute sync schedule |
| `.github/workflows/keepalive.yml` | Weekly database keepalive |
| `scoring.test.js` | Unit tests for the scoring rules |

## Known limitations

- **Season pick list.** The season list comes from the season's entry list. A driver who joins mid-season and is not on that list cannot be picked, and their championship position still shifts the ranks of everyone else's picks.
- **Sprint weekends.** Sprints are ignored. Only qualifying and the race score.
- **Rate limits.** Jolpica rate-limits bursts, so the sync fetches at most six rounds per run. A full backfill takes a few cycles.
- **Keepalive and GitHub.** GitHub pauses scheduled workflows in public repos after 60 days without repository activity. If the keepalive stops, push any commit or re-enable the workflow from the Actions tab.
