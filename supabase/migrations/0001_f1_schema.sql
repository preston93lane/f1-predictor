-- Fantasy F1 predictor schema.
-- The Supabase project is shared with other apps, so every object is prefixed f1_.

-- ---------- config ----------

create table if not exists f1_config (
  id int primary key default 1 check (id = 1),
  active_year int not null,
  last_sync timestamptz,
  last_sync_error text
);
insert into f1_config (id, active_year) values (1, 2026) on conflict (id) do nothing;

-- ---------- players and leagues ----------

create table if not exists f1_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null check (username ~ '^[A-Za-z0-9_]{3,20}$'),
  created_at timestamptz not null default now()
);
create unique index if not exists f1_profiles_username_lower on f1_profiles (lower(username));

create table if not exists f1_leagues (
  id bigint generated always as identity primary key,
  name text not null check (char_length(name) between 2 and 40),
  invite_code text not null unique default upper(substr(encode(extensions.gen_random_bytes(4), 'hex'), 1, 6)),
  owner_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists f1_league_members (
  league_id bigint not null references f1_leagues(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (league_id, user_id)
);

-- ---------- live data (written by the f1-sync function) ----------

create table if not exists f1_schedule (
  year int not null,
  round int not null,
  name text not null,
  race_start timestamptz,
  qualifying_start timestamptz,
  primary key (year, round)
);

create table if not exists f1_entries (
  year int not null,
  kind text not null check (kind in ('drivers', 'constructors')),
  names jsonb not null,            -- { "<id>": "<display name>" }
  primary key (year, kind)
);

create table if not exists f1_session_results (
  year int not null,
  round int not null,
  session text not null check (session in ('qualifying', 'race')),
  order_ids text[] not null,
  fetched_at timestamptz not null default now(),
  primary key (year, round, session)
);

create table if not exists f1_season_results (
  year int not null,
  kind text not null check (kind in ('drivers', 'constructors')),
  order_ids text[] not null,
  fetched_at timestamptz not null default now(),
  primary key (year, kind)
);

-- ---------- picks ----------

create table if not exists f1_weekend_picks (
  user_id uuid not null references auth.users(id) on delete cascade,
  year int not null,
  round int not null,
  qualifying text[] not null,
  race text[] not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, year, round)
);

create table if not exists f1_season_picks (
  user_id uuid not null references auth.users(id) on delete cascade,
  year int not null,
  drivers text[] not null,
  constructors text[] not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, year)
);

-- ---------- scores (written by the f1-sync function) ----------

create table if not exists f1_weekend_scores (
  user_id uuid not null references auth.users(id) on delete cascade,
  year int not null,
  round int not null,
  qualifying numeric not null,
  race numeric not null,
  total numeric not null,
  primary key (user_id, year, round)
);

create table if not exists f1_season_scores (
  user_id uuid not null references auth.users(id) on delete cascade,
  year int not null,
  drivers numeric not null,
  constructors numeric not null,
  total numeric not null,
  primary key (user_id, year)
);

-- ---------- helper functions ----------

create or replace function f1_lock_at(p_year int, p_round int) returns timestamptz
language sql stable as $$
  select coalesce(qualifying_start, race_start) from f1_schedule where year = p_year and round = p_round
$$;

create or replace function f1_season_lock(p_year int) returns timestamptz
language sql stable as $$
  select coalesce(qualifying_start, race_start) from f1_schedule where year = p_year order by round limit 1
$$;

create or replace function f1_entrant_ids(p_year int, p_kind text) returns text[]
language sql stable as $$
  select array_agg(k order by k) from f1_entries e, jsonb_object_keys(e.names) k
  where e.year = p_year and e.kind = p_kind
$$;

-- Grid for weekend picks: drivers from the latest race classification,
-- or the season's entry list before the first race.
create or replace function f1_grid(p_year int) returns text[]
language sql stable as $$
  select coalesce(
    (select order_ids from f1_session_results
       where year = p_year and session = 'race' and cardinality(order_ids) > 0
       order by round desc limit 1),
    f1_entrant_ids(p_year, 'drivers')
  )
$$;

create or replace function f1_valid_order(p text[], grid text[]) returns boolean
language sql immutable as $$
  select cardinality(p) = cardinality(grid)
     and (select count(distinct x) from unnest(p) x) = cardinality(p)
     and not exists (select 1 from unnest(p) x where x <> all(grid))
$$;

create or replace function f1_is_member(p_league bigint, p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from f1_league_members where league_id = p_league and user_id = p_user)
$$;

-- ---------- validation triggers ----------

create or replace function f1_check_weekend_pick() returns trigger
language plpgsql as $$
declare
  grid text[] := f1_grid(new.year);
  lock_at timestamptz := f1_lock_at(new.year, new.round);
begin
  if lock_at is null or now() >= lock_at then
    raise exception 'Picks are locked for this weekend';
  end if;
  if not f1_valid_order(new.qualifying, grid) or not f1_valid_order(new.race, grid) then
    raise exception 'Qualifying and race must each list all % drivers exactly once', cardinality(grid);
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists f1_weekend_pick_check on f1_weekend_picks;
create trigger f1_weekend_pick_check before insert or update on f1_weekend_picks
  for each row execute function f1_check_weekend_pick();

create or replace function f1_check_season_pick() returns trigger
language plpgsql as $$
declare
  lock_at timestamptz := f1_season_lock(new.year);
begin
  if lock_at is null or now() >= lock_at then
    raise exception 'Season picks are locked';
  end if;
  if not f1_valid_order(new.drivers, f1_entrant_ids(new.year, 'drivers'))
     or not f1_valid_order(new.constructors, f1_entrant_ids(new.year, 'constructors')) then
    raise exception 'Drivers and constructors must each list every entrant exactly once';
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists f1_season_pick_check on f1_season_picks;
create trigger f1_season_pick_check before insert or update on f1_season_picks
  for each row execute function f1_check_season_pick();

-- Only the active year can take picks.
create or replace function f1_check_active_year() returns trigger
language plpgsql as $$
begin
  if new.year <> (select active_year from f1_config where id = 1) then
    raise exception 'Picks are only accepted for the active season';
  end if;
  return new;
end $$;

drop trigger if exists f1_weekend_year_check on f1_weekend_picks;
create trigger f1_weekend_year_check before insert on f1_weekend_picks
  for each row execute function f1_check_active_year();
drop trigger if exists f1_season_year_check on f1_season_picks;
create trigger f1_season_year_check before insert on f1_season_picks
  for each row execute function f1_check_active_year();

-- Creating a league makes its owner a member.
create or replace function f1_add_owner_membership() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into f1_league_members (league_id, user_id) values (new.id, new.owner_id)
  on conflict do nothing;
  return new;
end $$;

drop trigger if exists f1_league_owner on f1_leagues;
create trigger f1_league_owner after insert on f1_leagues
  for each row execute function f1_add_owner_membership();

-- New auth users get a profile from the username they signed up with.
create or replace function f1_create_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into f1_profiles (id, username)
  values (new.id, new.raw_user_meta_data ->> 'username');
  return new;
end $$;

drop trigger if exists f1_on_auth_user_created on auth.users;
create trigger f1_on_auth_user_created after insert on auth.users
  for each row execute function f1_create_profile();

-- ---------- RPC functions for the front end ----------

create or replace function f1_join_league(p_code text) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  league_id bigint;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select id into league_id from f1_leagues where invite_code = upper(trim(p_code));
  if league_id is null then raise exception 'No league with that code'; end if;
  insert into f1_league_members (league_id, user_id) values (league_id, auth.uid())
  on conflict do nothing;
  return league_id;
end $$;

create or replace function f1_standings(p_league bigint default null)
returns table (user_id uuid, username text, weekend numeric, season numeric, total numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  if p_league is not null and not f1_is_member(p_league, auth.uid()) then
    raise exception 'League not found';
  end if;
  return query
    with y as (select active_year as year from f1_config where id = 1),
    w as (select s.user_id as uid, sum(s.total) as t from f1_weekend_scores s, y
          where s.year = y.year group by s.user_id),
    se as (select s.user_id as uid, s.total as t from f1_season_scores s, y
           where s.year = y.year)
    select p.id, p.username::text,
           coalesce(w.t, 0), coalesce(se.t, 0), coalesce(w.t, 0) + coalesce(se.t, 0)
    from f1_profiles p
    left join w on w.uid = p.id
    left join se on se.uid = p.id
    where p_league is null
       or exists (select 1 from f1_league_members m where m.league_id = p_league and m.user_id = p.id)
    order by 5 desc, lower(p.username);
end $$;

revoke all on function f1_join_league(text) from public, anon;
grant execute on function f1_join_league(text) to authenticated;
revoke all on function f1_standings(bigint) from public, anon;
grant execute on function f1_standings(bigint) to authenticated;

-- ---------- row level security ----------

alter table f1_config enable row level security;
alter table f1_profiles enable row level security;
alter table f1_leagues enable row level security;
alter table f1_league_members enable row level security;
alter table f1_schedule enable row level security;
alter table f1_entries enable row level security;
alter table f1_session_results enable row level security;
alter table f1_season_results enable row level security;
alter table f1_weekend_picks enable row level security;
alter table f1_season_picks enable row level security;
alter table f1_weekend_scores enable row level security;
alter table f1_season_scores enable row level security;

-- Public reference data: anyone signed in or not can read it.
create policy "f1 config read" on f1_config for select to anon, authenticated using (true);
create policy "f1 schedule read" on f1_schedule for select to anon, authenticated using (true);
create policy "f1 entries read" on f1_entries for select to anon, authenticated using (true);
create policy "f1 session results read" on f1_session_results for select to anon, authenticated using (true);
create policy "f1 season results read" on f1_season_results for select to anon, authenticated using (true);
create policy "f1 weekend scores read" on f1_weekend_scores for select to anon, authenticated using (true);
create policy "f1 season scores read" on f1_season_scores for select to anon, authenticated using (true);
create policy "f1 profiles read" on f1_profiles for select to authenticated using (true);

-- Leagues: members can see their leagues and their memberships.
create policy "f1 leagues read" on f1_leagues for select to authenticated
  using (owner_id = auth.uid() or f1_is_member(id, auth.uid()));
create policy "f1 leagues create" on f1_leagues for insert to authenticated
  with check (owner_id = auth.uid());
create policy "f1 members read" on f1_league_members for select to authenticated
  using (user_id = auth.uid() or f1_is_member(league_id, auth.uid()));

-- Picks: you can always see and write your own. Everyone's picks become visible once the round locks.
create policy "f1 weekend picks read" on f1_weekend_picks for select to authenticated
  using (user_id = auth.uid() or now() >= f1_lock_at(year, round));
create policy "f1 weekend picks insert" on f1_weekend_picks for insert to authenticated
  with check (user_id = auth.uid());
create policy "f1 weekend picks update" on f1_weekend_picks for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "f1 season picks read" on f1_season_picks for select to authenticated
  using (user_id = auth.uid() or now() >= f1_season_lock(year));
create policy "f1 season picks insert" on f1_season_picks for insert to authenticated
  with check (user_id = auth.uid());
create policy "f1 season picks update" on f1_season_picks for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Schedule, results and scores have no client write policies: only the service role
-- (the f1-sync function) can write them.
