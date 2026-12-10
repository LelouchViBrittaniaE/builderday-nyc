-- House guard. Run after schema_pd.sql (c24efe6) and heat_streak.sql. Safe to run twice.
--  1. A match against The House pays at 1x and never changes anyone's heat.
--  2. play_house needs 4 real seconds in the queue (queue.joined_at is no longer
--     overwritten by the heartbeat; the heartbeat now writes queue.last_seen).
--  3. C4: at most one new match every 5 seconds per player (join_queue and play_house).
--  4. C3: The House plays tit-for-tat (split first, then copies your last move vs the House).

alter table public.matches add column if not exists heat int not null default 1;

alter table public.queue add column if not exists last_seen timestamptz not null default now();

-- House rounds snapshot 1x for both sides.
create or replace function public._snapshot_heat() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if '00000000-0000-0000-0000-000000000001' in (new.p1, new.p2) then
    new.p1_heat := 1;
    new.p2_heat := 1;
  else
    select heat into new.p1_heat from players where id = new.p1;
    select heat into new.p2_heat from players where id = new.p2;
    new.p1_heat := coalesce(new.p1_heat, 1);
    new.p2_heat := coalesce(new.p2_heat, 1);
  end if;
  new.heat := 1;
  return new;
end $$;
revoke execute on function public._snapshot_heat() from public, anon, authenticated;

create or replace function public._resolve(mid bigint) returns void
language plpgsql security definer set search_path = public as $$
declare
  m matches%rowtype;
  m1 text; m2 text; a int; b int;
  h1 int; h2 int;   -- heats after this round
  vs_house boolean;
begin
  select * into m from matches where id = mid for update;
  if m.status <> 'open' then return; end if;
  vs_house := '00000000-0000-0000-0000-000000000001' in (m.p1, m.p2);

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

  -- Heat is earned only between people: House rounds never change anyone's heat.
  if vs_house then
    select heat into h1 from players where id = m.p1;
    select heat into h2 from players where id = m.p2;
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

create or replace function public.join_queue() returns bigint
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  other uuid;
  mid bigint;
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

  -- Heartbeat: keep my queue row fresh without resetting when I started waiting.
  insert into queue (player_id) values (me)
    on conflict (player_id) do update set last_seen = now();

  -- C4: at most one new match every 5 seconds per player.
  if exists (select 1 from matches where (p1 = me or p2 = me) and created_at > now() - interval '5 seconds') then
    return null;
  end if;

  select player_id into other from queue
   where player_id <> me
     and last_seen > now() - interval '6 seconds'   -- skip ghosts who closed the tab
     and not exists (select 1 from matches x where (x.p1 = queue.player_id or x.p2 = queue.player_id)
                     and x.created_at > now() - interval '5 seconds')
   order by joined_at
   for update skip locked
   limit 1;

  if other is null then return null; end if;

  delete from queue where player_id in (me, other);
  insert into matches (p1, p2) values (other, me) returning id into mid;
  return mid;
end $$;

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

  if not exists (select 1 from queue where player_id = me and joined_at <= now() - interval '4 seconds') then
    raise exception 'keep looking for a stranger a few more seconds';
  end if;
  if exists (select 1 from matches where (p1 = me or p2 = me) and created_at > now() - interval '5 seconds') then
    raise exception 'slow down';
  end if;

  select p1_move into last_mv from matches
   where p1 = me and p2 = house and status = 'done' and p1_move is not null
   order by resolved_at desc limit 1;

  delete from queue where player_id = me;
  insert into matches (p1, p2) values (me, house) returning id into mid;
  insert into moves (match_id, player_id, move) values (mid, house, coalesce(last_mv, 'split'));
  return mid;
end $$;

grant execute on function public.join_queue(), public.play_house() to anon, authenticated;
