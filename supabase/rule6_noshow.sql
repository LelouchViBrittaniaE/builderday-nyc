-- Rule 6: a no-show scores 0 and its record is untouched (no game, no split credit);
-- the player who chose gets 3 x heat and their move counts in their record. Standalone: run after schema_pd.sql (c24efe6). Safe to run twice.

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

-- Reputation and trust meter skip no-show (null) moves.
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
