-- Rooms: private games with a code and optional passcode. Run LAST (after schema_pd, heat_streak, house_guard).
-- Safe to run twice. Public play is unchanged: join_queue() / play_house() with no room = the public lobby.
--   create_room(p_name, p_passcode)  -> 4-letter code (creator auto-joins)
--   join_room(p_code, p_passcode)    -> room id (passcode checked if the room has one)
--   join_queue(p_room) / play_house(p_room) -> pair only inside that room (members only)
--   room_leaderboard view            -> points per player per room
-- Passcodes are stored as salted SHA-256 and the hash column is not readable by clients.

alter table public.matches add column if not exists heat int not null default 1;
alter table public.queue add column if not exists last_seen timestamptz not null default now();

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z]{4}$'),
  name text not null default 'Private game' check (char_length(name) between 1 and 40),
  is_private boolean not null default false,
  passcode_salt text,
  passcode_hash text,
  created_by uuid references public.players(id),
  created_at timestamptz not null default now()
);

create table if not exists public.room_members (
  room_id uuid not null references public.rooms(id) on delete cascade,
  player_id uuid not null references public.players(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (room_id, player_id)
);

alter table public.queue   add column if not exists room_id uuid references public.rooms(id) on delete cascade;
alter table public.matches add column if not exists room_id uuid references public.rooms(id) on delete set null;
create index if not exists matches_room_idx on public.matches (room_id);

alter table public.rooms enable row level security;
alter table public.room_members enable row level security;

-- Clients may read a room's public fields, never its passcode salt/hash. Writes only via RPCs.
drop policy if exists "rooms read" on public.rooms;
create policy "rooms read" on public.rooms for select using (true);
revoke all on public.rooms from anon, authenticated;
grant select (id, code, name, is_private, created_at) on public.rooms to anon, authenticated;

drop policy if exists "members read" on public.room_members;
create policy "members read" on public.room_members for select using (true);
revoke insert, update, delete on public.room_members from anon, authenticated;

create or replace function public._hash_pass(salt text, pass text) returns text
language sql immutable as $$
  select encode(sha256(convert_to(salt || ':' || pass, 'UTF8')), 'hex');
$$;
revoke execute on function public._hash_pass(text, text) from public, anon, authenticated;

create or replace function public.create_room(p_name text default null, p_passcode text default null)
returns text
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  c text;
  s text;
  rid uuid;
  letters text := 'ABCDEFGHJKLMNPQRSTUVWXYZ';   -- no I or O
  tries int := 0;
begin
  if me is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from players where id = me) then raise exception 'pick a handle first'; end if;
  if p_passcode is not null and char_length(p_passcode) not between 4 and 32 then
    raise exception 'passcode must be 4 to 32 characters';
  end if;
  if (select count(*) from rooms where created_by = me and created_at > now() - interval '1 minute') >= 3 then
    raise exception 'slow down';
  end if;

  loop
    c := '';
    for i in 1..4 loop
      c := c || substr(letters, 1 + floor(random() * length(letters))::int, 1);
    end loop;
    exit when not exists (select 1 from rooms where code = c);
    tries := tries + 1;
    if tries > 20 then raise exception 'could not allocate a room code'; end if;
  end loop;

  if p_passcode is not null and p_passcode <> '' then
    s := encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex');
  end if;

  insert into rooms (code, name, is_private, passcode_salt, passcode_hash, created_by)
  values (c, coalesce(nullif(left(trim(p_name), 40), ''), 'Private game'),
          s is not null, s, case when s is null then null else _hash_pass(s, p_passcode) end, me)
  returning id into rid;

  insert into room_members (room_id, player_id) values (rid, me) on conflict do nothing;
  return c;
end $$;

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
    if p_passcode is null or _hash_pass(r.passcode_salt, p_passcode) <> r.passcode_hash then
      raise exception 'wrong passcode';
    end if;
  end if;

  insert into room_members (room_id, player_id) values (r.id, me) on conflict do nothing;
  return r.id;
end $$;

-- Replace the no-arg versions with room-aware ones (no room = public lobby).
drop function if exists public.join_queue();
drop function if exists public.play_house();

create or replace function public.join_queue(p_room uuid default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  other uuid;
  mid bigint;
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

  -- Heartbeat; switching rooms restarts the wait.
  insert into queue (player_id, room_id) values (me, p_room)
    on conflict (player_id) do update
      set last_seen = now(),
          joined_at = case when queue.room_id is not distinct from excluded.room_id
                           then queue.joined_at else now() end,
          room_id = excluded.room_id;

  if exists (select 1 from matches where (p1 = me or p2 = me) and created_at > now() - interval '5 seconds') then
    return null;
  end if;

  select player_id into other from queue
   where player_id <> me
     and room_id is not distinct from p_room                 -- same room (or both public)
     and last_seen > now() - interval '6 seconds'
     and not exists (select 1 from matches x where (x.p1 = queue.player_id or x.p2 = queue.player_id)
                     and x.created_at > now() - interval '5 seconds')
   order by joined_at
   for update skip locked
   limit 1;

  if other is null then return null; end if;

  delete from queue where player_id in (me, other);
  insert into matches (p1, p2, room_id) values (other, me, p_room) returning id into mid;
  return mid;
end $$;

create or replace function public.play_house(p_room uuid default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  house uuid := '00000000-0000-0000-0000-000000000001';
  mid bigint;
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

  if not exists (select 1 from queue where player_id = me and room_id is not distinct from p_room
                 and joined_at <= now() - interval '4 seconds') then
    raise exception 'keep looking for a stranger a few more seconds';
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

grant execute on function public.join_queue(uuid), public.play_house(uuid),
  public.create_room(text, text), public.join_room(text, text) to anon, authenticated;

-- Points per player inside each room (House excluded).
create or replace view public.room_leaderboard as
select t.room_id, p.id as player_id, p.handle, sum(t.pts)::int as score, count(*)::int as games
from (
  select room_id, p1 as pid, p1_points as pts from matches where status = 'done' and room_id is not null
  union all
  select room_id, p2, p2_points from matches where status = 'done' and room_id is not null
) t
join players p on p.id = t.pid
where p.id <> '00000000-0000-0000-0000-000000000001'
group by t.room_id, p.id, p.handle;
grant select on public.room_leaderboard to anon, authenticated;

-- Lobby list: every room with live activity counts (private rooms show a lock; joining needs the passcode).
create or replace view public.open_rooms as
select r.id, r.code, r.name, r.is_private, r.created_at,
       (select count(*) from room_members m where m.room_id = r.id)::int as members,
       (select count(*) from queue q where q.room_id = r.id and q.last_seen > now() - interval '6 seconds')::int as waiting,
       (select count(*) from matches x where x.room_id = r.id and x.status = 'open')::int as live_matches,
       greatest(r.created_at,
                (select max(x.created_at) from matches x where x.room_id = r.id)) as last_active
from rooms r;
grant select on public.open_rooms to anon, authenticated;
