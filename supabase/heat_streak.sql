-- Personal heat (trust streak). Run after schema_pd.sql (c24efe6). Includes rule 6. Safe to run twice.
--   Payout = matrix points x YOUR heat (heat snapshotted when the match is created).
--   Both split   : 3 x heat each, both heats +1 (max 5).
--   You steal    : 5 x your heat, your heat resets to 1. Victim: 0 points, keeps heat.
--   Both steal   : 1 x heat each, both reset to 1.
--   No-show      : chooser 3 x heat (heat unchanged, move counts in record); no-show 0, record untouched.
-- The old room-wide clock heat (game_config / matches.heat) is no longer used for scoring.

alter table public.matches add column if not exists heat int not null default 1;

alter table public.players add column if not exists heat int not null default 1
  check (heat between 1 and 5);
alter table public.matches add column if not exists p1_heat int not null default 1;
alter table public.matches add column if not exists p2_heat int not null default 1;

-- Snapshot both players' heat on every new match (covers join_queue and play_house).
create or replace function public._snapshot_heat() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select heat into new.p1_heat from players where id = new.p1;
  select heat into new.p2_heat from players where id = new.p2;
  new.p1_heat := coalesce(new.p1_heat, 1);
  new.p2_heat := coalesce(new.p2_heat, 1);
  new.heat := 1;
  return new;
end $$;
drop trigger if exists snapshot_heat on public.matches;
create trigger snapshot_heat before insert on public.matches
  for each row execute function public._snapshot_heat();

create or replace function public._resolve(mid bigint) returns void
language plpgsql security definer set search_path = public as $$
declare
  m matches%rowtype;
  m1 text; m2 text; a int; b int;
  h1 int; h2 int;   -- heats after this round
begin
  select * into m from matches where id = mid for update;
  if m.status <> 'open' then return; end if;

  select move into m1 from moves where match_id = mid and player_id = m.p1;
  select move into m2 from moves where match_id = mid and player_id = m.p2;

  -- No-show: chooser gets 3 x heat; no-show scores 0 and its record is untouched.
  if m1 is null or m2 is null then
    a := case when m1 is null then 0 else 3 * m.p1_heat end;
    b := case when m2 is null then 0 else 3 * m.p2_heat end;
    update matches set status = 'done', p1_move = m1, p2_move = m2,
           p1_points = a, p2_points = b, resolved_at = now()
     where id = mid;
    if m1 is not null then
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

  if m1 = 'split' and m2 = 'split' then
    a := 3 * m.p1_heat;  b := 3 * m.p2_heat;
    h1 := least(5, m.p1_heat + 1);  h2 := least(5, m.p2_heat + 1);
  elsif m1 = 'steal' and m2 = 'split' then
    a := 5 * m.p1_heat;  b := 0;
    h1 := 1;  h2 := m.p2_heat;
  elsif m1 = 'split' and m2 = 'steal' then
    a := 0;  b := 5 * m.p2_heat;
    h1 := m.p1_heat;  h2 := 1;
  else
    a := 1 * m.p1_heat;  b := 1 * m.p2_heat;
    h1 := 1;  h2 := 1;
  end if;

  update matches set status = 'done', p1_move = m1, p2_move = m2,
         p1_points = a, p2_points = b, resolved_at = now()
   where id = mid;

  update players set score = score + a, games = games + 1, heat = h1,
         splits = splits + (m1 = 'split')::int, steals = steals + (m1 = 'steal')::int
   where id = m.p1;
  update players set score = score + b, games = games + 1, heat = h2,
         splits = splits + (m2 = 'split')::int, steals = steals + (m2 = 'steal')::int
   where id = m.p2;
end $$;
revoke execute on function public._resolve(bigint) from public, anon, authenticated;
revoke execute on function public._snapshot_heat() from public, anon, authenticated;

-- Reputation (shown before the tap): heat + last 5 moves, skipping no-shows.
drop view if exists public.reputation;
create view public.reputation as
select p.id, p.handle, p.score, p.games, p.heat,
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

create or replace view public.trust_meter as
select count(*)::int as moves_60s,
       case when count(*) = 0 then null
            else round(100.0 * sum((mv = 'split')::int) / count(*))::int end as split_pct
from (select mv from (
  select p1_move as mv from matches where status = 'done' and resolved_at > now() - interval '60 seconds'
  union all
  select p2_move from matches where status = 'done' and resolved_at > now() - interval '60 seconds'
) u where mv is not null) t;

drop view if exists public.leaderboard;
create view public.leaderboard as
select id, handle, score, games, heat from public.players
where id <> '00000000-0000-0000-0000-000000000001'
order by score desc, games asc
limit 10;

grant select on public.reputation, public.trust_meter, public.leaderboard to anon, authenticated;
