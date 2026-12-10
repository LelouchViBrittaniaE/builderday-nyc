-- Split or Steal: NYC — iterated prisoner's dilemma with reputation.
-- Run once in the Supabase SQL editor. Requires anonymous sign-ins enabled.
-- Payoffs: split/split 3/3, steal/split 5/0, steal/steal 1/1.

create table if not exists public.players (
  id uuid primary key default auth.uid(),
  handle text not null check (char_length(handle) between 1 and 24),
  score int not null default 0,
  splits int not null default 0,
  steals int not null default 0,
  games int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.queue (
  player_id uuid primary key references public.players(id) on delete cascade,
  joined_at timestamptz not null default now(),   -- when I started waiting (House gate)
  last_seen timestamptz not null default now()    -- heartbeat (ghost filter)
);
alter table public.queue add column if not exists last_seen timestamptz not null default now();

create table if not exists public.matches (
  id bigint generated always as identity primary key,
  p1 uuid not null references public.players(id),
  p2 uuid not null references public.players(id),
  status text not null default 'open' check (status in ('open', 'done')),
  p1_move text check (p1_move in ('split', 'steal')),   -- filled only on resolve
  p2_move text check (p2_move in ('split', 'steal')),
  p1_points int,
  p2_points int,
  heat int not null default 1,            -- payoff multiplier, fixed when the match is created
  created_at timestamptz not null default now(),
  deadline timestamptz not null default now() + interval '15 seconds',
  resolved_at timestamptz
);
create index if not exists matches_resolved_idx on public.matches (resolved_at desc);

-- Secret moves: RLS on, no policies => clients can never read or write directly.
create table if not exists public.moves (
  match_id bigint not null references public.matches(id) on delete cascade,
  player_id uuid not null references public.players(id),
  move text not null check (move in ('split', 'steal')),
  created_at timestamptz not null default now(),
  primary key (match_id, player_id)
);

alter table public.players enable row level security;
alter table public.queue   enable row level security;
alter table public.matches enable row level security;
alter table public.moves   enable row level security;

drop policy if exists "players read" on public.players;
create policy "players read" on public.players for select using (true);
drop policy if exists "players insert self" on public.players;
create policy "players insert self" on public.players for insert with check (id = auth.uid());
drop policy if exists "players rename self" on public.players;
create policy "players rename self" on public.players for update using (id = auth.uid()) with check (id = auth.uid());
-- Stop clients from forging scores: only handle is insertable/updatable.
revoke insert, update on public.players from anon, authenticated;
grant insert (handle) on public.players to anon, authenticated;
grant update (handle) on public.players to anon, authenticated;

-- The House: a server-side opponent for lone scanners.
insert into public.players (id, handle)
values ('00000000-0000-0000-0000-000000000001', 'The House')
on conflict (id) do nothing;

-- Heat: room-wide payoff multiplier that climbs over time once switched on.
create table if not exists public.game_config (
  id int primary key default 1 check (id = 1),
  heat_enabled boolean not null default false,
  heat_started_at timestamptz,
  heat_step_seconds int not null default 120,
  heat_max int not null default 5
);
insert into public.game_config (id) values (1) on conflict (id) do nothing;
alter table public.game_config enable row level security;
drop policy if exists "config read" on public.game_config;
create policy "config read" on public.game_config for select using (true);

create or replace function public.current_heat() returns int
language sql stable security definer set search_path = public as $$
  select case
    when not c.heat_enabled or c.heat_started_at is null then 1
    else least(c.heat_max,
               1 + floor(extract(epoch from now() - c.heat_started_at) / c.heat_step_seconds)::int)
  end
  from game_config c where c.id = 1;
$$;

-- Create or rename my player row (the only way clients write players).
create or replace function public.set_handle(h text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into players (id, handle) values (auth.uid(), left(trim(h), 24))
    on conflict (id) do update set handle = excluded.handle;
end $$;

-- Matches are public (moves appear only after resolve) so the big screen can show a betrayal ticker.
drop policy if exists "matches read" on public.matches;
create policy "matches read" on public.matches for select using (true);

-- ---------- RPCs ----------

-- Pair with a waiting stranger, or wait in the queue. Returns the match id or null.
create or replace function public.join_queue() returns bigint
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  other uuid;
  mid bigint;
begin
  if me is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from players where id = me) then raise exception 'pick a handle first'; end if;

  -- Settle my own stale matches first so nobody holds two open matches.
  for mid in select id from matches
              where status = 'open' and (p1 = me or p2 = me) and deadline <= now()
  loop
    perform _resolve(mid);
  end loop;
  mid := null;

  select id into mid from matches
   where status = 'open' and (p1 = me or p2 = me) and deadline > now()
   order by id desc limit 1;
  if mid is not null then return mid; end if;

  -- C4: at most one new match every 5 seconds per player.
  if exists (select 1 from matches where (p1 = me or p2 = me) and created_at > now() - interval '5 seconds') then
    return null;
  end if;

  select player_id into other from queue
   where player_id <> me
     and last_seen > now() - interval '6 seconds'   -- skip ghosts who closed the tab
   order by joined_at
   for update skip locked
   limit 1;

  if other is null then
    insert into queue (player_id) values (me)
      on conflict (player_id) do update set last_seen = now();
    return null;
  end if;

  delete from queue where player_id in (me, other);
  insert into matches (p1, p2, heat) values (other, me, current_heat()) returning id into mid;
  return mid;
end $$;

create or replace function public.leave_queue() returns void
language sql security definer set search_path = public as $$
  delete from queue where player_id = auth.uid();
$$;

-- Internal: score a match once both moves are known (missing move counts as split).
create or replace function public._resolve(mid bigint) returns void
language plpgsql security definer set search_path = public as $$
declare
  m matches%rowtype;
  m1 text; m2 text; a int; b int;
begin
  select * into m from matches where id = mid for update;
  if m.status <> 'open' then return; end if;

  select move into m1 from moves where match_id = mid and player_id = m.p1;
  select move into m2 from moves where match_id = mid and player_id = m.p2;

  -- C2: a no-show scores 0 and its reputation is untouched; the chooser gets 3 either way.
  if m1 is null or m2 is null then
    a := case when m1 is null then 0 else 3 end * m.heat;
    b := case when m2 is null then 0 else 3 end * m.heat;
    update matches set status = 'done', p1_move = m1, p2_move = m2,
           p1_points = a, p2_points = b, resolved_at = now()
     where id = mid;
    if m1 is not null then   -- the chooser's move still counts toward their record
      update players set score = score + a, games = games + 1,
             splits = splits + (m1 = 'split')::int, steals = steals + (m1 = 'steal')::int
       where id = m.p1;
    end if;
    if m2 is not null then
      update players set score = score + b, games = games + 1,
             splits = splits + (m2 = 'split')::int, steals = steals + (m2 = 'steal')::int
       where id = m.p2;
    end if;
    return;
  end if;

  if m1 = 'split' and m2 = 'split' then a := 3; b := 3;
  elsif m1 = 'steal' and m2 = 'split' then a := 5; b := 0;
  elsif m1 = 'split' and m2 = 'steal' then a := 0; b := 5;
  else a := 1; b := 1;
  end if;
  a := a * m.heat;
  b := b * m.heat;

  update matches set status = 'done', p1_move = m1, p2_move = m2,
         p1_points = a, p2_points = b, resolved_at = now()
   where id = mid;

  update players set score = score + a, games = games + 1,
         splits = splits + (m1 = 'split')::int, steals = steals + (m1 = 'steal')::int
   where id = m.p1;
  update players set score = score + b, games = games + 1,
         splits = splits + (m2 = 'split')::int, steals = steals + (m2 = 'steal')::int
   where id = m.p2;
end $$;
revoke execute on function public._resolve(bigint) from public, anon, authenticated;

-- Lock in your move. Resolves the match when both are in.
create or replace function public.submit_move(mid bigint, mv text) returns void
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  m matches%rowtype;
begin
  select * into m from matches where id = mid for update;   -- serialize simultaneous moves
  if m.id is null or me not in (m.p1, m.p2) then raise exception 'not your match'; end if;
  if m.status <> 'open' then raise exception 'match already resolved'; end if;
  if mv not in ('split', 'steal') then raise exception 'bad move'; end if;

  insert into moves (match_id, player_id, move) values (mid, me, mv)
    on conflict (match_id, player_id) do nothing;   -- first move is final

  if (select count(*) from moves where match_id = mid) = 2 then
    perform _resolve(mid);
  end if;
end $$;

-- Either player may call this after the deadline to settle a no-show.
create or replace function public.expire_match(mid bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from matches where id = mid and status = 'open' and deadline <= now()) then
    perform _resolve(mid);
  end if;
end $$;

-- No stranger after 4s in the queue? Play The House (tit-for-tat). It locks its move now.
create or replace function public.play_house() returns bigint
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  house uuid := '00000000-0000-0000-0000-000000000001';
  mid bigint;
  last_mv text;
begin
  if me is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from players where id = me) then raise exception 'pick a handle first'; end if;

  for mid in select id from matches
              where status = 'open' and (p1 = me or p2 = me) and deadline <= now()
  loop
    perform _resolve(mid);
  end loop;
  mid := null;

  select id into mid from matches
   where status = 'open' and (p1 = me or p2 = me) and deadline > now()
   order by id desc limit 1;
  if mid is not null then return mid; end if;

  -- C3: only after 4 real seconds waiting in the queue.
  if not exists (select 1 from queue where player_id = me and joined_at <= now() - interval '4 seconds') then
    raise exception 'keep looking for a stranger a few more seconds';
  end if;
  -- C4: at most one new match every 5 seconds per player.
  if exists (select 1 from matches where (p1 = me or p2 = me) and created_at > now() - interval '5 seconds') then
    raise exception 'slow down';
  end if;

  -- C3: tit-for-tat House — split first, then copy your last move against the House.
  select p1_move into last_mv from matches
   where p1 = me and p2 = house and status = 'done' and p1_move is not null
   order by resolved_at desc limit 1;

  delete from queue where player_id = me;
  insert into matches (p1, p2, heat) values (me, house, current_heat()) returning id into mid;
  insert into moves (match_id, player_id, move) values (mid, house, coalesce(last_mv, 'split'));
  return mid;
end $$;

grant execute on function public.join_queue(), public.leave_queue(), public.play_house(),
  public.set_handle(text), public.current_heat(),
  public.submit_move(bigint, text), public.expire_match(bigint) to anon, authenticated;

-- Leaderboard without The House.
create or replace view public.leaderboard as
select id, handle, score, games from public.players
where id <> '00000000-0000-0000-0000-000000000001'
order by score desc, games asc
limit 10;
grant select on public.leaderboard to anon, authenticated;

-- ---------- Views ----------

-- Reputation shown to your opponent before they choose.
create or replace view public.reputation as
select p.id, p.handle, p.score, p.games,
       case when p.games = 0 then null
            else round(100.0 * p.splits / p.games)::int end as split_pct,
       coalesce((
         select string_agg(case when r.mv = 'split' then 'S' else 'X' end, '' order by r.at desc)
         from (
           select case when mm.p1 = p.id then mm.p1_move else mm.p2_move end as mv,
                  mm.resolved_at as at
           from matches mm
           where mm.status = 'done' and p.id in (mm.p1, mm.p2)
             and (case when mm.p1 = p.id then mm.p1_move else mm.p2_move end) is not null
           order by mm.resolved_at desc limit 5
         ) r
       ), '') as last5
from players p;

-- Room-wide "Trust in NYC" meter: share of splits in the last 60 seconds.
create or replace view public.trust_meter as
select count(*)::int as moves_60s,
       case when count(*) = 0 then null
            else round(100.0 * sum((mv = 'split')::int) / count(*))::int end as split_pct
from (select mv from (
  select p1_move as mv from matches where status = 'done' and resolved_at > now() - interval '60 seconds'
  union all
  select p2_move from matches where status = 'done' and resolved_at > now() - interval '60 seconds'
) u where mv is not null) t;

grant select on public.reputation, public.trust_meter to anon, authenticated;

-- ---------- Realtime ----------
do $$ begin
  alter publication supabase_realtime add table public.matches;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.game_config;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.players;
exception when duplicate_object then null; end $$;
