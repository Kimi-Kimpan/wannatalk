-- 017: 앱 전체 설정 (클라우디아 목소리 등). 누구나 읽고, 관리자만 바꿔요.
create table if not exists public.app_config (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.app_config enable row level security;
drop policy if exists "config read" on public.app_config;
create policy "config read" on public.app_config for select to authenticated using (true);
drop policy if exists "config admin write" on public.app_config;
create policy "config admin write" on public.app_config for all to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, insert, update on public.app_config to authenticated;
insert into public.app_config (key, value) values ('tts', '{"provider":"gemini","voice":"Sulafat","style":false}'::jsonb)
  on conflict (key) do nothing;
