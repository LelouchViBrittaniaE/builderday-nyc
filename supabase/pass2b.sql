-- Pass 2b (Fable's reviewer on pass2.sql @ 4212a79). Run AFTER pass2.sql. Additive, safe to run twice,
-- and running it again heals an accidental re-run of rooms.sql / house_guard.sql (see E at the end).
--  A. join_room: per-room advisory lock around count+insert (no parallel bypass), plus a per-room cap
--     of 30 wrong tries a minute from all players together.
--  C. reputation.last5 counts only matches the caller may see; trust_meter counts public-lobby matches only.
--  D. join_room deletes attempt rows older than 1 hour.
--  E. Old signatures dropped at the end; room privacy policies and room_leaderboard filter restated.

-- ---------- A + D ----------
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
    if p_passcode is null then return null; end if;   -- no passcode yet: ask for one, don't count it as a try
    -- One passcode check at a time per room, so parallel calls can't all read a count of 0.
    perform pg_advisory_xact_lock(hashtextextended(r.id::text, 0));
    delete from room_join_attempts where at < now() - interval '1 hour';
    if (select count(*) from room_join_attempts
         where player_id = me and room_id = r.id and at > now() - interval '1 minute') >= 5
       or (select count(*) from room_join_attempts
         where room_id = r.id and at > now() - interval '1 minute') >= 30 then
      raise exception 'too many tries, wait a minute';
    end if;
    if p_passcode is null or _hash_pass(r.passcode_salt, p_passcode) <> r.passcode_hash then
      insert into room_join_attempts (player_id, room_id) values (me, r.id);
      return null;   -- wrong passcode (a return, so the attempt row is kept)
    end if;
    delete from room_join_attempts where player_id = me and room_id = r.id;
  end if;

  insert into room_members (room_id, player_id) values (r.id, me) on conflict do nothing;
  return r.id;
end $$;
grant execute on function public.join_room(text, text) to anon, authenticated;

-- ---------- C ----------
create or replace view public.reputation as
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
             and public._can_see_room(mm.room_id)
           order by mm.resolved_at desc limit 5
         ) r
       ), '') as last5
from players p;

create or replace view public.trust_meter as
select count(*)::int as moves_60s,
       case when count(*) = 0 then null
            else round(100.0 * sum((mv = 'split')::int) / count(*))::int end as split_pct
from (select mv from (
  select p1_move as mv from matches
   where status = 'done' and room_id is null and resolved_at > now() - interval '60 seconds'
  union all
  select p2_move from matches
   where status = 'done' and room_id is null and resolved_at > now() - interval '60 seconds'
) u where mv is not null) t;

grant select on public.reputation, public.trust_meter to anon, authenticated;

-- ---------- E ----------
-- Room privacy (rooms.sql would reset these to "using (true)" if re-run).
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

-- Old signatures: a re-run of schema_pd / house_guard / rooms brings these back and makes PostgREST
-- calls ambiguous. The live ones are join_queue(uuid) and play_house(uuid, boolean).
drop function if exists public.join_queue();
drop function if exists public.play_house();
drop function if exists public.play_house(uuid);
