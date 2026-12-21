create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  role text not null default 'user' check (role in ('admin', 'user')),
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email)
  values (new.id, new.email)
  on conflict (id) do update set email = excluded.email;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert or update of email on auth.users
  for each row execute procedure public.handle_new_user();

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles
    where id = (select auth.uid()) and role = 'admin'
  );
$$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

create table if not exists public.app_settings (
  id smallint primary key default 1 check (id = 1),
  bot_name text not null default 'ရွှေမြန်မာ AI',
  provider text not null default 'groq' check (provider in ('groq', 'gemini')),
  system_prompt text not null default 'မင်းနာမည် ရွှေမြန်မာ AI ဖြစ်တယ်။ ယဉ်ကျေးပြီး ရှင်းလင်းပြတ်သားစွာ မြန်မာလို ကူညီဖြေကြားပါ။',
  updated_at timestamptz not null default now()
);

insert into public.app_settings (id) values (1)
on conflict (id) do nothing;

create table if not exists public.provider_api_keys (
  provider text primary key check (provider in ('groq', 'gemini')),
  api_key text not null check (length(api_key) > 0),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.app_settings enable row level security;
alter table public.provider_api_keys enable row level security;

revoke all on public.profiles from anon, authenticated;
revoke all on public.app_settings from anon, authenticated;
revoke all on public.provider_api_keys from anon, authenticated;

grant select on public.profiles to authenticated;
grant select on public.app_settings to authenticated;
grant update on public.app_settings to authenticated;
grant select, insert, update, delete on public.provider_api_keys to authenticated;

drop policy if exists "Users read own profile and admins read all" on public.profiles;
create policy "Users read own profile and admins read all"
  on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists "Authenticated users read app settings" on public.app_settings;
create policy "Authenticated users read app settings"
  on public.app_settings for select to authenticated
  using (true);

drop policy if exists "Admins update app settings" on public.app_settings;
create policy "Admins update app settings"
  on public.app_settings for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists "Admins manage provider keys" on public.provider_api_keys;
create policy "Admins manage provider keys"
  on public.provider_api_keys for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

grant usage on schema public to authenticated;
