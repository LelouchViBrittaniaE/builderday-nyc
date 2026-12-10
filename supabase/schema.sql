-- Shared grid for Builder Day NYC (pixel canvas / borough turf war).
-- Run once in the Supabase SQL editor or via `supabase db query`.

create table if not exists public.cells (
  x int not null check (x between 0 and 63),
  y int not null check (y between 0 and 63),
  color text not null default '#ffffff',
  team text,                     -- borough for turf war; null for plain canvas
  painted_by text,               -- anonymous client id
  updated_at timestamptz not null default now(),
  primary key (x, y)
);

alter table public.cells enable row level security;

-- Open demo: anyone with the anon key can read and paint.
drop policy if exists "cells read" on public.cells;
create policy "cells read" on public.cells for select using (true);
drop policy if exists "cells insert" on public.cells;
create policy "cells insert" on public.cells for insert with check (true);
drop policy if exists "cells update" on public.cells;
create policy "cells update" on public.cells for update using (true) with check (true);

-- Live scoreboard per team.
create or replace view public.team_scores as
  select team, count(*)::int as cells
  from public.cells
  where team is not null
  group by team
  order by cells desc;

grant select on public.team_scores to anon, authenticated;

-- Stream row changes to clients.
alter publication supabase_realtime add table public.cells;
