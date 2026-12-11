-- Pass 2 (Fable's list, 2026-12-10 19:22). Run LAST: after schema_pd, heat_streak, house_guard, rooms.
-- Additive and safe to run twice. Never re-run house_guard.sql after rooms.sql (it would re-add a no-arg join_queue).
--  1. play_house locks the caller's queue row; if a stranger paired you meanwhile, it returns that match.
--     Inside a room it waits 20s for friends unless p_force = true ("Play The House while I wait").
--  2. join_room: 5 wrong passcodes per player per room per minute, then 'too many tries, wait a minute'.
--     A wrong passcode now RETURNS NULL (an error would roll back the attempt record that the limit counts).
--  3. submit_move after the deadline settles the round as a no-show (the late move is not counted).
--  4. Private rooms: members only can read that room's matches, members and room leaderboard.
--  5. The city leaderboard hides players with 0 games.

-- ---------- 4. who can see a room ----------
create or replace function public._can_see_room(rid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select rid is null
      or exists (select 1 from rooms r where r.id = rid and not r.is_private)
      or exists (select 1 from room_members m where m.room_id = rid and m.player_id = auth.uid());
$$;
grant execute on function public._can_see_room(uuid) to anon, authenticated;

drop policy if exists "matches read" on public.matches;
create policy "matches read" on public.matches for select using (public._can_see_room(room_id));

drop policy if exists "members read" on public.room_members;
create policy "members read" on public.room_members for select using (public._can_see_room(room_id));

create or replace view public.room_leaderboard as
select t.room_id, p.id as player_id, p.handle, sum(t.pts)::int as score, count(*)::int as games
from (
  select room_id, p1 as pid, p1_points as pts from matches where status = 'done' and room_id is not null
  union all
  select room_id, p2, p2_points from matches where status = 'done' and room_id is not null
) t
join players p on p.id = t.pid
where p.id <> '00000000-0000-0000-0000-000000000001'
  and public._can_see_room(t.room_id)
group by t.room_id, p.id, p.handle;
grant select on public.room_leaderboard to anon, authenticated;

-- ---------- 5. city leaderboard: real players only ----------
create or replace view public.leaderboard as
select id, handle, score, games, heat from public.players
where id <> '00000000-0000-0000-0000-000000000001'
  and games > 0
order by score desc, games asc
limit 10;
grant select on public.leaderboard to anon, authenticated;

-- ---------- 2. passcode attempts ----------
create table if not exists public.room_join_attempts (
  player_id uuid not null,
  room_id uuid not null references public.rooms(id) on delete cascade,
  at timestamptz not null default now()
);
create index if not exists room_join_attempts_idx on public.room_join_attempts (player_id, room_id, at);
alter table public.room_join_attempts enable row level security;   -- no policies: clients never see it
revoke all on public.room_join_attempts from anon, authenticated;

create or replace function public.join_room(p_code text, p_passcode text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  r rooms%rowtype;
begin
  if me is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from players where id = me) then raise exception 'pick a handle first'; end if;

  select * into r from rooms where code = upper(trim(p_code));
  if r.id is null then raise exception 'no room with that code'; end if;

  if r.is_private and not exists (select 1 from room_members where room_id = r.id and player_id = me) then
    if (select count(*) from room_join_attempts
         where player_id = me and room_id = r.id and at > now() - interval '1 minute') >= 5 then
      raise exception 'too many tries, wait a minute';
    end if;
    if p_passcode is null or _hash_pass(r.passcode_salt, p_passcode) <> r.passcode_hash then
      insert into room_join_attempts (player_id, room_id) values (me, r.id);
      return null;   -- wrong passcode (kept as a return so the attempt above is saved)
    end if;
  end if;

  delete from room_join_attempts where player_id = me and room_id = r.id;
  insert into room_members (room_id, player_id) values (r.id, me) on conflict do nothing;
  return r.id;
end $$;

-- ---------- 3. late moves ----------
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

  if m.deadline <= now() then        -- too late: settle as it stands, the late move does not count
    perform _resolve(mid);
    return;
  end if;

  insert into moves (match_id, player_id, move) values (mid, me, mv)
    on conflict (match_id, player_id) do nothing;   -- first move is final

  if (select count(*) from moves where match_id = mid) = 2 then
    perform _resolve(mid);
  end if;
end $$;

-- ---------- 1. play_house ----------
drop function if exists public.play_house(uuid);

create or replace function public.play_house(p_room uuid default null, p_force boolean default false)
returns bigint
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  house uuid := '00000000-0000-0000-0000-000000000001';
  mid bigint;
  q queue%rowtype;
  last_mv text;
begin
  if me is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from players where id = me) then raise exception 'pick a handle first'; end if;
  if p_room is not null and not exists (select 1 from room_members where room_id = p_room and player_id = me) then
    raise exception 'join the room first';
  end if;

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

  -- Lock my queue row so a stranger's join_queue (FOR UPDATE SKIP LOCKED) can't take me at the same time.
  select * into q from queue where player_id = me for update;
  if q.player_id is null then
    -- Gone: a stranger may have paired me a moment ago.
    select id into mid from matches
     where status = 'open' and (p1 = me or p2 = me)
     order by id desc limit 1;
    if mid is not null then return mid; end if;
    raise exception 'keep looking for a stranger a few more seconds';
  end if;

  if q.room_id is distinct from p_room or q.joined_at > now() - interval '4 seconds' then
    raise exception 'keep looking for a stranger a few more seconds';
  end if;
  if p_room is not null and not p_force and q.joined_at > now() - interval '20 seconds' then
    raise exception 'Waiting for your friends. Share the room code.';
  end if;
  if exists (select 1 from matches where (p1 = me or p2 = me) and created_at > now() - interval '5 seconds') then
    raise exception 'slow down';
  end if;

  select p1_move into last_mv from matches
   where p1 = me and p2 = house and status = 'done' and p1_move is not null
   order by resolved_at desc limit 1;

  delete from queue where player_id = me;
  insert into matches (p1, p2, room_id) values (me, house, p_room) returning id into mid;
  insert into moves (match_id, player_id, move) values (mid, house, coalesce(last_mv, 'split'));
  return mid;
end $$;

grant execute on function public.play_house(uuid, boolean), public.join_room(text, text),
  public.submit_move(bigint, text) to anon, authenticated;
