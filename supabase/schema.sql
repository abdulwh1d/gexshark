-- GEXShark database. Paste into Supabase: SQL Editor > New query > Run. Safe to run again.

-- Saved scans: one row per montage day a signed-in user saves.
create table if not exists public.scans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  trade_date date not null,
  captured_at text,
  nq_price numeric,
  nq_estimated boolean not null default false,
  inputs jsonb not null,          -- { snapshots: [...], chain: [...] } exactly what the engine reads
  summary jsonb,                  -- headline numbers for the history list
  images text[] not null default '{}',  -- storage paths of the uploaded screenshots
  created_at timestamptz not null default now()
);
create index if not exists scans_user_date on public.scans (user_id, trade_date desc, created_at desc);

alter table public.scans enable row level security;
drop policy if exists "scans: owner reads" on public.scans;
drop policy if exists "scans: owner inserts" on public.scans;
drop policy if exists "scans: owner updates" on public.scans;
drop policy if exists "scans: owner deletes" on public.scans;
create policy "scans: owner reads" on public.scans for select to authenticated using (auth.uid() = user_id);
create policy "scans: owner inserts" on public.scans for insert to authenticated with check (auth.uid() = user_id);
create policy "scans: owner updates" on public.scans for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "scans: owner deletes" on public.scans for delete to authenticated using (auth.uid() = user_id);

-- Uploaded screenshots, private to each user: montages/<user id>/<scan id>/<n>.jpg
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('montages', 'montages', false, 6291456, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "montages: owner reads" on storage.objects;
drop policy if exists "montages: owner uploads" on storage.objects;
drop policy if exists "montages: owner deletes" on storage.objects;
create policy "montages: owner reads" on storage.objects for select to authenticated
  using (bucket_id = 'montages' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "montages: owner uploads" on storage.objects for insert to authenticated
  with check (bucket_id = 'montages' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "montages: owner deletes" on storage.objects for delete to authenticated
  using (bucket_id = 'montages' and (storage.foldername(name))[1] = auth.uid()::text);

-- Daily scan counters for rate limits. Only the server (service role) touches these.
create table if not exists public.scan_usage (
  key text not null,
  day date not null default (now() at time zone 'utc')::date,
  count integer not null default 0,
  primary key (key, day)
);
alter table public.scan_usage enable row level security;  -- no policies: browsers can't read or write it

create or replace function public.bump_usage(p_key text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare c integer;
begin
  insert into public.scan_usage (key, day, count)
  values (p_key, (now() at time zone 'utc')::date, 1)
  on conflict (key, day) do update set count = public.scan_usage.count + 1
  returning count into c;
  delete from public.scan_usage where day < (now() at time zone 'utc')::date - 7;
  return c;
end;
$$;
revoke all on function public.bump_usage(text) from public, anon, authenticated;
grant execute on function public.bump_usage(text) to service_role;

-- Weekly market-moving events, written by the server every weekday morning, readable by everyone.
create table if not exists public.news_weeks (
  week_start date primary key,
  events jsonb not null default '[]',
  updated_at timestamptz not null default now()
);
alter table public.news_weeks enable row level security;
drop policy if exists "news: anyone reads" on public.news_weeks;
create policy "news: anyone reads" on public.news_weeks for select to anon, authenticated using (true);
