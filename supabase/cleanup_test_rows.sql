-- Targeted test-data cleanup (Fable's list, 2026-12-10 ~19:58). Run as ONE transaction in the SQL editor.
-- Keeps: @AJ, The House, every player not named below, match 18 (comet86 vs AJ, a real round).
-- comet86: row kept, its other matches deleted, score/games/splits/steals set to 0 (drops off the leaderboard).
-- Never run builderday-cleanup.sql (full wipe).

begin;

create temp table _test_players on commit drop as
select id, handle from public.players
where handle in ('stoop54','pigeon36','knight38','pretzel37','zz_p2a','zz_p2b',
                 'zz_2b1','zz_2b2','zz_2b3','zz_2b4','zz_2b5','zz_2b6');

create temp table _test_rooms on commit drop as
select id, code from public.rooms
where code in ('HQGS','UXQL','MXGA','XQFY','MHSU','ZUCJ','ELDQ');

create temp table _comet on commit drop as
select id from public.players where handle = 'comet86';

-- Matches to delete: any match of a test player, any match in a test room, and comet86's matches except 18.
create temp table _test_matches on commit drop as
select m.id from public.matches m
where m.p1 in (select id from _test_players) or m.p2 in (select id from _test_players)
   or m.room_id in (select id from _test_rooms)
   or ((m.p1 in (select id from _comet) or m.p2 in (select id from _comet)) and m.id <> 18);

-- Safety: abort if any match to delete involves @AJ, or if match 18 is in the set.
do $$
begin
  if exists (select 1 from public.matches m join _test_matches t on t.id = m.id
             join public.players p on p.id in (m.p1, m.p2) where p.handle = 'AJ') then
    raise exception 'ABORT: a match to delete involves @AJ';
  end if;
  if exists (select 1 from _test_matches where id = 18) then
    raise exception 'ABORT: match 18 is in the delete set';
  end if;
end $$;

delete from public.moves   where match_id in (select id from _test_matches);
delete from public.matches where id in (select id from _test_matches);

delete from public.queue where player_id in (select id from _test_players union all select id from _comet);
delete from public.room_join_attempts where player_id in (select id from _test_players) or room_id in (select id from _test_rooms);
delete from public.room_members where player_id in (select id from _test_players) or room_id in (select id from _test_rooms);
-- Rooms created by test players or comet86 outside the list are left alone; rooms.created_by must not block the player delete:
update public.rooms set created_by = null where created_by in (select id from _test_players);
delete from public.rooms where id in (select id from _test_rooms);
delete from public.players where id in (select id from _test_players);

update public.players set score = 0, games = 0, splits = 0, steals = 0, heat = 1
 where id in (select id from _comet);

-- The House: recompute its totals from the matches that remain.
update public.players h set
  score  = coalesce((select sum(case when m.p1 = h.id then m.p1_points else m.p2_points end) from public.matches m
                     where m.status = 'done' and h.id in (m.p1, m.p2)), 0),
  games  = (select count(*) from public.matches m where m.status = 'done' and h.id in (m.p1, m.p2)
            and (case when m.p1 = h.id then m.p1_move else m.p2_move end) is not null),
  splits = (select count(*) from public.matches m where m.status = 'done' and h.id in (m.p1, m.p2)
            and (case when m.p1 = h.id then m.p1_move else m.p2_move end) = 'split'),
  steals = (select count(*) from public.matches m where m.status = 'done' and h.id in (m.p1, m.p2)
            and (case when m.p1 = h.id then m.p1_move else m.p2_move end) = 'steal')
 where h.id = '00000000-0000-0000-0000-000000000001';

commit;
