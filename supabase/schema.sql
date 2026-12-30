-- Run this in Supabase: SQL Editor -> New query -> paste ALL of it -> Run.
-- It is safe to run again: it only adds what is missing. Run it again whenever the app is updated
-- with new tables/columns (e.g. the Ninja + family records added in November 2026), BEFORE
-- publishing the new website files.
-- Same tables as the original app. Every row also has updated_at (set automatically) so each browser
-- can ask "what changed since I last looked?". Deleted rows are only marked deleted so that other
-- browsers find out about the deletion.
--
-- Changing the app later? If you add a column in js/core/db.js (SCHEMA + MIGRATIONS), add the same
-- column here with ALTER TABLE ... ADD COLUMN (see CHANGING.md).

create table if not exists public.leads (
  id bigint generated always as identity primary key,
  entry_number integer, ninja_name text not null, parent_name text, phone_number text, email text,
  age text, gbs_type text, staff_name text, coding_experience text, comments text, gbs_date text,
  gbs_time text, post_gbs_follow_up text, gbs_completed text, lead_date text,
  created_at text default to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at timestamptz not null default now(), deleted boolean not null default false
);
create table if not exists public.belt_entries (
  id bigint generated always as identity primary key,
  name text not null, old_belt text, new_belt text,
  created_at text default to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at timestamptz not null default now(), deleted boolean not null default false
);
create table if not exists public.receipts (
  id bigint generated always as identity primary key,
  date text not null, name text not null, reward_type text not null, amount integer not null,
  details text, entry_type text,
  created_at text default to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at timestamptz not null default now(), deleted boolean not null default false
);
create table if not exists public.active_ninjas (
  id bigint generated always as identity primary key,
  name text not null, day text, time_slot text, is_ai integer not null default 0, notes text,
  belt text default '',
  created_at text default to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at timestamptz not null default now(), deleted boolean not null default false
);
-- Added later (Active Ninjas belt). Safe to run again on an existing database.
alter table public.active_ninjas add column if not exists belt text default '';
-- Added later (JR classes + notes on what each JR Ninja is working on). Safe to run again.
alter table public.active_ninjas add column if not exists is_jr integer not null default 0;
create table if not exists public.jr_notes (
  id bigint generated always as identity primary key,
  name text not null, note text not null, author text,
  created_at text default to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at timestamptz not null default now(), deleted boolean not null default false
);

-- Added later (Ninja + family records). One row per child and one per paying customer (parent),
-- keyed by a uid the browser makes; every other table points at its child through ninja_uid.
create table if not exists public.families (
  uid text primary key, name text, email text, phone text,
  created_at text default to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at timestamptz not null default now(), deleted boolean not null default false
);
create table if not exists public.ninjas (
  uid text primary key, name text not null, belt text default '', family_uid text, notes text,
  created_at text default to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at timestamptz not null default now(), deleted boolean not null default false
);
-- Added later: when the parent link email was last opened to send (admins only, see guard_admin_only).
alter table public.ninjas add column if not exists parent_link_sent text;
alter table public.leads add column if not exists ninja_uid text;
alter table public.belt_entries add column if not exists ninja_uid text;
alter table public.receipts add column if not exists ninja_uid text;
alter table public.active_ninjas add column if not exists ninja_uid text;
alter table public.jr_notes add column if not exists ninja_uid text;

-- Added later (JR skills checklist). Only statuses a sensei set by hand; the rest come from the notes.
create table if not exists public.jr_skills (
  id bigint generated always as identity primary key,
  name text not null, ninja_uid text, skill text not null, status text not null, author text,
  created_at text default to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at timestamptz not null default now(), deleted boolean not null default false
);

-- Added later (3D print queue). The model file, when there is one, is kept in file_data (base64).
create table if not exists public.print_queue (
  id bigint generated always as identity primary key,
  name text not null, ninja_uid text, description text, model_link text,
  file_name text, file_type text, file_size integer, file_data text,
  promised_date text not null, printed_date text,
  created_at text default to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at timestamptz not null default now(), deleted boolean not null default false
);
-- Added later (printed 3D prints wait to be handed out until given_date is set). Prints already
-- printed before this change count as handed out, so only the first run fills it in.
do $$
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'print_queue' and column_name = 'given_date') then
    alter table public.print_queue add column given_date text;
    update public.print_queue set given_date = printed_date where printed_date is not null and printed_date <> '';
  end if;
end $$;

-- Added later (printed 3D prints nobody collected can be sold to another Ninja for Ninja Bucks).
alter table public.print_queue add column if not exists sale_price integer;
alter table public.print_queue add column if not exists sale_date text;
alter table public.print_queue add column if not exists sold_to text;
alter table public.print_queue add column if not exists sold_to_uid text;

-- Added later: text messages from families, from the CRM's "new inbound text" emails
-- (supabase/functions/lead-inquiry). status is 'new' until someone presses Done ('' after that).
create table if not exists public.lead_messages (
  id bigint generated always as identity primary key,
  from_name text not null, received text, body text, reply_link text,
  status text default 'new', original text, email_message_id text,
  created_at text default to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at timestamptz not null default now(), deleted boolean not null default false
);

-- Added later: camps (admins only). One row per child per camp session, imported from the camp
-- schedule, keyed by a uid the browser makes.
create table if not exists public.camp_signups (
  uid text primary key, camp text not null, start_date text, end_date text, time_slot text,
  name text not null, parent_name text, age text, email text, phone text, comments text,
  class_code text, nickname text, email_sent text,
  created_at text default to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at timestamptz not null default now(), deleted boolean not null default false
);

-- Added later: camp materials (admins only): files, links and notes for a camp, kept by the camp's
-- name so they are there every week it runs. name = the title. The file is in file_data (base64).
create table if not exists public.camp_materials (
  uid text primary key, camp text not null, name text not null, day text, notes text, link text,
  file_name text, file_type text, file_size integer, file_data text,
  created_at text default to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at timestamptz not null default now(), deleted boolean not null default false
);

create table if not exists public.settings (
  key text primary key, value text not null,
  updated_at timestamptz not null default now()
);

create index if not exists leads_updated on public.leads (updated_at);
create index if not exists belt_entries_updated on public.belt_entries (updated_at);
create index if not exists receipts_updated on public.receipts (updated_at);
create index if not exists active_ninjas_updated on public.active_ninjas (updated_at);
create index if not exists jr_notes_updated on public.jr_notes (updated_at);
create index if not exists jr_skills_updated on public.jr_skills (updated_at);
create index if not exists print_queue_updated on public.print_queue (updated_at);
create index if not exists lead_messages_updated on public.lead_messages (updated_at);
create index if not exists camp_signups_updated on public.camp_signups (updated_at);
create index if not exists camp_materials_updated on public.camp_materials (updated_at);
create index if not exists settings_updated on public.settings (updated_at);
create index if not exists families_updated on public.families (updated_at);
create index if not exists ninjas_updated on public.ninjas (updated_at);

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

-- ============================================================================================
-- Added later: admin and regular accounts, locked accounts, and the activity log.
-- Logins are still made in Supabase -> Authentication -> Users. Each login gets a row here
-- automatically; a new login is a regular account ('staff'). To make the FIRST admin, run once:
--     update public.profiles set role = 'admin' where email = 'you@example.com';
-- After that, admins change roles and lock / unlock people on the app's Admin page.
-- ============================================================================================
create table if not exists public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text,
  role text not null default 'staff' check (role in ('admin', 'staff')),
  locked boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Nobody reads or changes this table directly from the website: only through the functions below.
alter table public.profiles enable row level security;
revoke all on public.profiles from anon, authenticated;

create or replace function public.add_profile_for_login() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (user_id, email) values (new.id, new.email)
    on conflict (user_id) do update set email = excluded.email, updated_at = now();
  return new;
end $$;
drop trigger if exists ninja_profile on auth.users;
create trigger ninja_profile after insert or update of email on auth.users
  for each row execute function public.add_profile_for_login();
-- Logins made before this existed (each run adds any that are missing; existing roles are kept).
insert into public.profiles (user_id, email) select id, email from auth.users on conflict (user_id) do nothing;

-- Signed in and not locked. (A login with no profile row yet counts as a regular account.)
create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null
     and not exists (select 1 from public.profiles where user_id = auth.uid() and locked)
$$;
-- Signed in as an admin who is not locked.
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where user_id = auth.uid() and role = 'admin' and not locked)
$$;
-- May do admin-only things: an admin, or anything that does not come from the website
-- (the SQL Editor, the inquiry-email function). Not security definer on purpose: current_user
-- is 'authenticated' for everyone using the website.
create or replace function public.acting_as_admin() returns boolean
language sql stable set search_path = public as $$
  select current_user not in ('authenticated', 'anon') or public.is_admin()
$$;

-- The activity log: who added, changed, deleted or restored what, and when. Written by the
-- database itself (log_activity below), so it can't be faked from a browser. Only admins can read
-- it, and nobody can change or delete it from the website.
create table if not exists public.activity_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid,
  who text,
  table_name text not null,
  row_key text,
  action text not null,          -- added | changed | deleted | restored
  label text,                    -- the Ninja / lead / setting name, to read the log at a glance
  changes jsonb                  -- added/deleted: the values; changed: {column: [before, after]}
);
create index if not exists activity_log_at on public.activity_log (at desc);
create index if not exists activity_log_user on public.activity_log (user_id, at desc);
alter table public.activity_log enable row level security;
revoke all on public.activity_log from anon, authenticated;
grant select on public.activity_log to authenticated;
drop policy if exists admins_read on public.activity_log;
create policy admins_read on public.activity_log for select to authenticated using ((select public.is_admin()));

create or replace function public.log_short(v jsonb) returns jsonb language sql immutable as $$
  select case when jsonb_typeof(v) = 'string' and length(v #>> '{}') > 300
              then to_jsonb(left(v #>> '{}', 300) || '...') else v end
$$;

create or replace function public.log_activity() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  n jsonb := to_jsonb(new);
  o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end;
  act text := 'changed';
  diff jsonb := '{}'::jsonb;
  k text;
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
begin
  if tg_op = 'INSERT' then act := 'added';
  elsif coalesce((n->>'deleted')::boolean, false) and not coalesce((o->>'deleted')::boolean, false) then act := 'deleted';
  elsif not coalesce((n->>'deleted')::boolean, false) and coalesce((o->>'deleted')::boolean, false) then act := 'restored';
  end if;
  for k in select jsonb_object_keys(n) loop
    continue when k in ('updated_at', 'created_at', 'deleted', 'id', 'file_data');
    if act = 'changed' then
      if (n->k) is distinct from (o->k) then
        diff := diff || jsonb_build_object(k, jsonb_build_array(public.log_short(o->k), public.log_short(n->k)));
      end if;
    elsif coalesce(n->>k, '') <> '' then
      diff := diff || jsonb_build_object(k, public.log_short(n->k));
    end if;
  end loop;
  if act = 'changed' and diff = '{}'::jsonb then return null; end if;   -- saved again, nothing different
  insert into public.activity_log (user_id, who, table_name, row_key, action, label, changes)
  values (auth.uid(),
          coalesce(claims->>'email', case when claims->>'role' = 'service_role' then 'Automatic (emails)' else 'Supabase SQL Editor' end),
          tg_table_name, coalesce(n->>'id', n->>'uid', n->>'key'), act,
          left(coalesce(n->>'name', n->>'ninja_name', n->>'from_name', n->>'key', ''), 200), diff);
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['leads','belt_entries','receipts','active_ninjas','jr_notes','jr_skills','print_queue','lead_messages','settings','families','ninjas','camp_signups','camp_materials'] loop
    execute format('drop trigger if exists touch on public.%I', t);
    execute format('create trigger touch before insert or update on public.%I for each row execute function public.touch_updated_at()', t);
    -- Every add / change / delete goes in the activity log.
    execute format('drop trigger if exists log_activity on public.%I', t);
    execute format('create trigger log_activity after insert or update on public.%I for each row execute function public.log_activity()', t);
    -- Only signed-in team members whose account isn't locked can read or change anything.
    -- Visitors who are not signed in get nothing.
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists team_all on public.%I', t);
    execute format('create policy team_all on public.%I for all to authenticated using ((select public.is_member())) with check ((select public.is_member()))', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update on public.%I to authenticated', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to authenticated;

-- Regular accounts see only part of Leads: GBS that are today or later (Toronto date), read-only.
-- New inquiries, past and undated leads, and families' text messages are for admins.
--
-- GBS Date is free text, so it is read the same way as parseGbsDate in js/lib/gbs_sort.js.
-- Keep the two the same: a date only one of them can read would show for admins but not for staff.
create or replace function public.gbs_date_of(y integer, m integer, d integer) returns date
language plpgsql immutable as $$
begin
  if y is null or m is null or d is null or y not between 1900 and 2200 or m not between 1 and 12 or d < 1 then return null; end if;
  if d > extract(day from (make_date(y, m, 1) + interval '1 month' - interval '1 day')) then return null; end if;
  return make_date(y, m, d);
end $$;

create or replace function public.gbs_day(value text, today date) returns date
language plpgsql immutable set search_path = public as $$
declare
  t text := lower(btrim(coalesce(value, ''), E' \t\r\n'));
  p text[]; y integer; m integer; d integer; swap integer;
begin
  if t = '' then return null; end if;
  t := regexp_replace(t, '^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s*', '');
  t := btrim(regexp_replace(t, '[t\s]\d{1,2}:\d{2}.*$', ''), E' \t\r\n');

  p := regexp_match(t, '^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$');                       -- 2026-01-02
  if p is not null then return public.gbs_date_of(p[1]::int, p[2]::int, p[3]::int); end if;

  p := regexp_match(t, '^(\d{5})$');                                                   -- Excel day number
  if p is not null then
    if p[1]::int > 30000 and p[1]::int < 80000 then return date '1899-12-30' + p[1]::int; end if;
    return null;
  end if;

  p := regexp_match(t, '^(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{2,4}))?$');                -- 1/2/2026, 13/1
  if p is not null then
    m := p[1]::int; d := p[2]::int; y := p[3]::int;
    if m > 12 and d <= 12 then swap := m; m := d; d := swap; end if;
  else
    p := regexp_match(t, '^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?(?:\s+(\d{2,4}))?$');   -- Jan 2, 2026
    if p is null then
      p := regexp_match(t, '^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]+)\.?,?(?:[\s-]+(\d{2,4}))?$');   -- 2 Jan 2026
      if p is null then return null; end if;
      p := array[p[2], p[1], p[3]];
    end if;
    m := array_position(array['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'], left(p[1], 3));
    if m is null then return null; end if;
    d := p[2]::int; y := p[3]::int;
  end if;

  if y is null then   -- no year typed: the year that puts it closest to today
    return (select c.day from (select g as yr, public.gbs_date_of(g, m, d) as day
              from generate_series(extract(year from today)::int - 1, extract(year from today)::int + 1) g) c
            where c.day is not null order by abs(c.day - today), c.yr limit 1);
  end if;
  return public.gbs_date_of(case when y < 100 then 2000 + y else y end, m, d);
end $$;

alter table public.leads add column if not exists inquiry_status text default '';   -- used by the policy below
drop policy if exists team_all on public.leads;
drop policy if exists admins_all on public.leads;
create policy admins_all on public.leads for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
drop policy if exists staff_upcoming on public.leads;
create policy staff_upcoming on public.leads for select to authenticated
  using ((select public.is_member()) and not deleted and coalesce(inquiry_status, '') <> 'new'
         and public.gbs_day(gbs_date, (now() at time zone 'America/Toronto')::date) >= (now() at time zone 'America/Toronto')::date);
drop policy if exists team_all on public.lead_messages;
drop policy if exists admins_all on public.lead_messages;
create policy admins_all on public.lead_messages for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
drop policy if exists team_all on public.camp_signups;
drop policy if exists admins_all on public.camp_signups;
create policy admins_all on public.camp_signups for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
drop policy if exists team_all on public.camp_materials;
drop policy if exists admins_all on public.camp_materials;
create policy admins_all on public.camp_materials for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- Admin-only changes, refused for regular accounts even if someone gets around the app's buttons.
-- (Deleting = setting deleted to true; the app never really erases rows.)
--  * ninjas / active_ninjas (the schedule): a regular account can't add or delete any. The only thing
--    it can change is the belt, because recording a belt-up moves the Ninja's belt. Anything else it
--    sends is ignored and the saved value kept, so an out-of-date copy of a class in someone's
--    browser can't undo an admin's change when they record a belt-up.
--  * families: no changes
--  * settings: no changes, except the answers to "which Ninja is this?" (belt_name_links), and the
--    starter lists on a brand-new database
-- (Leads and messages are covered by the policies above.)
create or replace function public.guard_admin_only() returns trigger
language plpgsql set search_path = public as $$
declare kept_belt text;
begin
  if public.acting_as_admin() then return new; end if;
  if tg_table_name = 'settings' then
    if new.key = 'belt_name_links' then return new; end if;
    if tg_op = 'INSERT' and new.key in ('gbs_types', 'coding_experience_options', 'follow_up_options',
        'gbs_completed_options', 'belt_options', 'jr_skills', 'schedule_days')
       and not exists (select 1 from public.settings s where s.key = new.key) then
      return new;
    end if;
    raise exception 'Only an admin can change the settings (%).', new.key using errcode = '42501';
  elsif tg_table_name = 'families' then
    raise exception 'Only an admin can change parent details.' using errcode = '42501';
  elsif tg_op = 'INSERT' then
    -- The app saves Ninja records as "insert or update", so one that exists goes on to the update below.
    if tg_table_name = 'ninjas' then
      if exists (select 1 from public.ninjas n where n.uid = new.uid) then return new; end if;
    end if;
    raise exception 'Only an admin can add Ninjas or classes (%).', new.name using errcode = '42501';
  elsif new.deleted and not old.deleted then
    raise exception 'Only an admin can take a Ninja off the roster (%).', new.name using errcode = '42501';
  end if;
  kept_belt := new.belt;
  new := old;
  new.belt := kept_belt;
  return new;
end $$;
-- Replaced by guard_admin_only and the policies above.
drop trigger if exists guard_admin_only on public.leads;
drop trigger if exists guard_roster on public.active_ninjas;
drop function if exists public.guard_roster();
do $$
declare t text;
begin
  foreach t in array array['ninjas', 'active_ninjas', 'families', 'settings'] loop
    execute format('drop trigger if exists guard_admin_only on public.%I', t);
    execute format('create trigger guard_admin_only before insert or update on public.%I for each row execute function public.guard_admin_only()', t);
  end loop;
end $$;

-- 3D prints for sale: only an admin puts a print up for sale, changes its price or takes it off sale.
-- From a regular account the saved price is kept (not refused), so an out-of-date copy of a print in
-- someone's browser can't undo an admin's price when they edit or sell it.
create or replace function public.guard_print_sale() returns trigger
language plpgsql set search_path = public as $$
begin
  if public.acting_as_admin() then return new; end if;
  if tg_op = 'INSERT' then
    new.sale_price := null;
    new.sale_date := null;
  else
    new.sale_price := old.sale_price;
    new.sale_date := old.sale_date;
  end if;
  return new;
end $$;
drop trigger if exists guard_print_sale on public.print_queue;
create trigger guard_print_sale before insert or update on public.print_queue
  for each row execute function public.guard_print_sale();

-- What the app asks at sign-in and every sync: am I an admin, am I locked?
create or replace function public.my_profile() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('email', coalesce(p.email, auth.jwt()->>'email'),
                            'role', coalesce(p.role, 'staff'), 'locked', coalesce(p.locked, false))
  from (select 1) one left join public.profiles p on p.user_id = auth.uid()
$$;

-- The Admin page's team list.
create or replace function public.team_members()
returns table (user_id uuid, email text, role text, locked boolean, last_sign_in timestamptz, last_activity timestamptz, is_me boolean)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not public.is_admin() then
    raise exception 'Only an admin can see the team list.' using errcode = '42501';
  end if;
  return query
    select p.user_id, p.email, p.role, p.locked, u.last_sign_in_at,
           (select max(a.at) from public.activity_log a where a.user_id = p.user_id),
           p.user_id = auth.uid()
    from public.profiles p left join auth.users u on u.id = p.user_id
    order by lower(p.email);
end $$;

-- Make someone an admin / regular account, lock or unlock them. Admins can't lock or demote
-- themselves, so there is always at least one admin. Written to the activity log.
create or replace function public.set_member(target uuid, new_role text, new_locked boolean) returns void
language plpgsql security definer set search_path = public as $$
declare cur public.profiles;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can change team members.' using errcode = '42501';
  end if;
  if new_role not in ('admin', 'staff') then raise exception 'Unknown role "%".', new_role; end if;
  select * into cur from public.profiles where user_id = target for update;
  if not found then raise exception 'That team member was not found.'; end if;
  if target = auth.uid() and (new_role <> 'admin' or new_locked) then
    raise exception 'You can''t lock yourself or take away your own admin rights. Ask another admin.';
  end if;
  if cur.role = new_role and cur.locked = new_locked then return; end if;
  update public.profiles set role = new_role, locked = new_locked, updated_at = now() where user_id = target;
  insert into public.activity_log (user_id, who, table_name, row_key, action, label, changes)
  values (auth.uid(), auth.jwt()->>'email', 'profiles', target::text, 'changed', cur.email,
          (case when cur.role <> new_role then jsonb_build_object('role', jsonb_build_array(cur.role, new_role)) else '{}'::jsonb end) ||
          (case when cur.locked <> new_locked then jsonb_build_object('locked', jsonb_build_array(cur.locked, new_locked)) else '{}'::jsonb end));
end $$;

revoke all on function public.my_profile() from public, anon;
revoke all on function public.team_members() from public, anon;
revoke all on function public.set_member(uuid, text, boolean) from public, anon;
grant execute on function public.my_profile() to authenticated;
grant execute on function public.team_members() to authenticated;
grant execute on function public.set_member(uuid, text, boolean) to authenticated;

-- Added later (leads from CRM inquiry emails, see supabase/functions/lead-inquiry and INQUIRY_EMAILS.md).
-- inquiry_status is 'new' until someone checks the lead and marks it complete ('' after that).
alter table public.leads add column if not exists inquiry_status text default '';
alter table public.leads add column if not exists inquiry_email text;
alter table public.leads add column if not exists inquiry_message_id text;

-- Adds one lead from an inquiry email and returns its entry number. Only the email function
-- (which runs on Supabase with the service_role key) may call it; signed-in members and visitors cannot.
-- The same email delivered twice (same message id) is only added once.
create or replace function public.add_lead_inquiry(p jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if coalesce(p->>'inquiry_message_id', '') <> '' then
    select entry_number into n from public.leads
      where inquiry_message_id = p->>'inquiry_message_id' and not deleted limit 1;
    if found then return n; end if;
  end if;
  perform pg_advisory_xact_lock(732001);   -- two emails at once still get different entry numbers
  select coalesce(max(entry_number), 0) + 1 into n from public.leads;
  insert into public.leads (entry_number, ninja_name, parent_name, phone_number, email, age, gbs_type,
      coding_experience, comments, gbs_date, gbs_time, lead_date,
      inquiry_status, inquiry_email, inquiry_message_id)
    values (n, coalesce(nullif(trim(p->>'ninja_name'), ''), '(child''s name not found)'),
      p->>'parent_name', p->>'phone_number', p->>'email', p->>'age', p->>'gbs_type',
      p->>'coding_experience', p->>'comments', p->>'gbs_date', p->>'gbs_time',
      to_char(now() at time zone 'America/Toronto', 'YYYY-MM-DD'),
      'new', p->>'inquiry_email', nullif(p->>'inquiry_message_id', ''));
  return n;
end $$;
revoke all on function public.add_lead_inquiry(jsonb) from public, anon, authenticated;
grant execute on function public.add_lead_inquiry(jsonb) to service_role;

-- Added later: LineLeader's "Daily Tour Email" (the morning of the GBS, every tour that day).
-- One call per child on a tour. The family's existing lead is found (same email, phone or parent
-- name, and the same child, or the inquiry lead still waiting for a child's name) and given the
-- GBS date, time, staff member and any details it was missing. With no such lead, a new one is added.
-- Tours are never inquiries: these families already have a GBS booked, so a new lead is a normal one
-- (it shows in Upcoming GBS), and an inquiry lead it fills in leaves "New inquiries to follow up".
-- The same email delivered twice changes nothing.
create or replace function public.add_tour_lead(p jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer; lead_id bigint;
  no_name constant text := '(child''s name not found)';
  kid text := lower(trim(coalesce(p->>'ninja_name', '')));
  em text := lower(trim(coalesce(p->>'email', '')));
  ph text := right(regexp_replace(coalesce(p->>'phone_number', ''), '\D', '', 'g'), 10);
  par text := lower(trim(coalesce(p->>'parent_name', '')));
  tour text := coalesce(p->>'inquiry_email', '');
begin
  if coalesce(p->>'inquiry_message_id', '') <> '' then
    select entry_number into n from public.leads
      where inquiry_message_id = p->>'inquiry_message_id' and not deleted limit 1;
    if found then return n; end if;
  end if;
  perform pg_advisory_xact_lock(732001);

  select l.id, l.entry_number into lead_id, n from public.leads l
    where not l.deleted
      and ((em <> '' and lower(trim(coalesce(l.email, ''))) = em)
        or (length(ph) = 10 and right(regexp_replace(coalesce(l.phone_number, ''), '\D', '', 'g'), 10) = ph)
        or (par <> '' and lower(trim(coalesce(l.parent_name, ''))) = par))
      and (kid = '' or l.ninja_name = no_name
        or lower(trim(l.ninja_name)) = kid
        or split_part(lower(trim(l.ninja_name)), ' ', 1) = split_part(kid, ' ', 1))
    order by case when kid <> '' and lower(trim(l.ninja_name)) = kid then 0
                  when kid <> '' and split_part(lower(trim(l.ninja_name)), ' ', 1) = split_part(kid, ' ', 1) then 1
                  when l.ninja_name = no_name then 2 else 3 end,
             l.id desc
    limit 1;

  if lead_id is not null then
    update public.leads set
      ninja_name = case when ninja_name = no_name and kid <> '' then trim(p->>'ninja_name') else ninja_name end,
      parent_name = coalesce(nullif(trim(parent_name), ''), p->>'parent_name'),
      phone_number = coalesce(nullif(trim(phone_number), ''), nullif(p->>'phone_number', '')),
      email = coalesce(nullif(trim(email), ''), nullif(p->>'email', '')),
      age = coalesce(nullif(trim(age), ''), nullif(p->>'age', '')),
      gbs_date = coalesce(nullif(p->>'gbs_date', ''), gbs_date),
      gbs_time = coalesce(nullif(p->>'gbs_time', ''), gbs_time),
      staff_name = coalesce(nullif(p->>'staff_name', ''), staff_name),
      inquiry_status = '',
      inquiry_email = case when coalesce(inquiry_email, '') = '' then tour
                           when tour = '' or position(tour in inquiry_email) > 0 then inquiry_email
                           else inquiry_email || E'\n\n---------- Daily tour email ----------\n\n' || tour end
      where id = lead_id;
    return n;
  end if;

  select coalesce(max(entry_number), 0) + 1 into n from public.leads;
  insert into public.leads (entry_number, ninja_name, parent_name, phone_number, email, age, staff_name,
      gbs_date, gbs_time, lead_date, inquiry_status, inquiry_email, inquiry_message_id)
    values (n, coalesce(nullif(trim(p->>'ninja_name'), ''), no_name),
      p->>'parent_name', p->>'phone_number', p->>'email', p->>'age', p->>'staff_name',
      p->>'gbs_date', p->>'gbs_time', to_char(now() at time zone 'America/Toronto', 'YYYY-MM-DD'),
      '', tour, nullif(p->>'inquiry_message_id', ''));
  return n;
end $$;
revoke all on function public.add_tour_lead(jsonb) from public, anon, authenticated;
grant execute on function public.add_tour_lead(jsonb) to service_role;

-- Saves one text message from a CRM "new inbound text" email and returns its id. Only the email
-- function may call it. The same email delivered twice is only saved once.
create or replace function public.add_lead_message(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare n bigint;
begin
  if coalesce(p->>'email_message_id', '') <> '' then
    select id into n from public.lead_messages
      where email_message_id = p->>'email_message_id' and not deleted limit 1;
    if found then return n; end if;
  end if;
  insert into public.lead_messages (from_name, received, body, reply_link, status, original, email_message_id)
    values (coalesce(nullif(trim(p->>'from_name'), ''), '(name not found)'), p->>'received', p->>'body',
      nullif(p->>'reply_link', ''), 'new', p->>'original', nullif(p->>'email_message_id', ''))
    returning id into n;
  return n;
end $$;
revoke all on function public.add_lead_message(jsonb) from public, anon, authenticated;
grant execute on function public.add_lead_message(jsonb) to service_role;

-- ============================================================================================
-- Added later: parent codes. Each JR Ninja can have one parent code; with it, the parent page
-- (parent.html) shows that Ninja's JR skills checklist and JR notes, and nothing else.
-- Nobody reads this table directly: admins make or replace a code with parent_code(), and the
-- parent page asks parent_view() with the code. A wrong code gets nothing back.
-- Codes are 12 random characters (about 10^18 possibilities), so they can't be guessed.
-- ============================================================================================
create table if not exists public.parent_codes (
  ninja_uid text primary key,
  code text not null unique,
  created_by text,
  created_at timestamptz not null default now()
);
alter table public.parent_codes enable row level security;
revoke all on public.parent_codes from public, anon, authenticated;

-- 'ABCD-EFGH-JKLM': letters and digits that can't be mixed up (no I, O, 0 or 1). The randomness is
-- gen_random_uuid()'s (the operating system's secure random numbers): 12 of its fully random bytes,
-- each picking one of 32 characters (256 / 32 = 8, so every character is equally likely).
create or replace function public.new_parent_code() returns text
language plpgsql volatile set search_path = public as $$
declare
  abc constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  b bytea := uuid_send(gen_random_uuid());
  picks constant int[] := array[0, 1, 2, 3, 4, 5, 9, 10, 11, 12, 13, 14];   -- skips the uuid's version / variant bytes
  c text := '';
  i int;
begin
  for i in 1..12 loop
    c := c || substr(abc, (get_byte(b, picks[i]) % 32) + 1, 1);
    if i in (4, 8) then c := c || '-'; end if;
  end loop;
  return c;
end $$;
revoke all on function public.new_parent_code() from public, anon, authenticated;

-- An admin's "Parent link" window: the Ninja's code (made the first time). make_new = true replaces
-- it, so the old code stops working. Written to the activity log (without the code).
create or replace function public.parent_code(p_ninja_uid text, p_make_new boolean default false) returns text
language plpgsql security definer set search_path = public as $$
declare
  kid public.ninjas;
  old_code text;
  c text;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can give out parent codes.' using errcode = '42501';
  end if;
  select * into kid from public.ninjas where uid = p_ninja_uid and not deleted;
  if not found then
    raise exception 'That Ninja isn''t in the shared database yet. Wait a few seconds and try again.';
  end if;
  select code into old_code from public.parent_codes where ninja_uid = p_ninja_uid;
  if old_code is not null and not p_make_new then return old_code; end if;
  loop
    c := public.new_parent_code();
    exit when not exists (select 1 from public.parent_codes where code = c);
  end loop;
  insert into public.parent_codes (ninja_uid, code, created_by) values (p_ninja_uid, c, auth.jwt()->>'email')
    on conflict (ninja_uid) do update set code = excluded.code, created_by = excluded.created_by, created_at = now();
  insert into public.activity_log (user_id, who, table_name, row_key, action, label, changes)
  values (auth.uid(), auth.jwt()->>'email', 'parent_codes', p_ninja_uid,
          case when old_code is null then 'added' else 'changed' end, kid.name,
          jsonb_build_object('parent code', case when old_code is null then 'made' else 'replaced - the old code no longer works' end));
  return c;
end $$;

-- Turn parent access off for a Ninja (their code stops working; a new one can be made later).
create or replace function public.parent_code_off(p_ninja_uid text) returns void
language plpgsql security definer set search_path = public as $$
declare kid_name text;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can turn off parent codes.' using errcode = '42501';
  end if;
  delete from public.parent_codes where ninja_uid = p_ninja_uid;
  if found then
    select name into kid_name from public.ninjas where uid = p_ninja_uid;
    insert into public.activity_log (user_id, who, table_name, row_key, action, label, changes)
    values (auth.uid(), auth.jwt()->>'email', 'parent_codes', p_ninja_uid, 'deleted', kid_name,
            jsonb_build_object('parent code', 'turned off'));
  end if;
end $$;

revoke all on function public.parent_code(text, boolean) from public, anon;
revoke all on function public.parent_code_off(text) from public, anon;
grant execute on function public.parent_code(text, boolean) to authenticated;
grant execute on function public.parent_code_off(text) to authenticated;

-- The parent page. Anyone may ask (it is what visitors who are not signed in can call), but only the
-- right code gets anything: that one Ninja's first name, belt, JR notes and checklist statuses, and the
-- list of skills. Nothing about any other Ninja, the family, classes, rewards or the team.
create or replace function public.parent_view(p_code text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  c text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  kid public.ninjas;
  k text;
  skill_lines jsonb;
begin
  if length(c) <> 12 then return null; end if;
  c := substr(c, 1, 4) || '-' || substr(c, 5, 4) || '-' || substr(c, 9, 4);
  select n.* into kid from public.parent_codes pc join public.ninjas n on n.uid = pc.ninja_uid
    where pc.code = c and not n.deleted;
  if not found then return null; end if;
  k := lower(regexp_replace(btrim(kid.name), '\s+', ' ', 'g'));
  select case when s.value ~ '^\s*\[' then s.value::jsonb end into skill_lines from public.settings s where s.key = 'jr_skills';
  return jsonb_build_object(
    'name', split_part(btrim(kid.name), ' ', 1),
    'belt', coalesce(kid.belt, ''),
    'skill_list', coalesce(skill_lines, '[]'::jsonb),
    'notes', coalesce((
      select jsonb_agg(jsonb_build_object('id', j.id, 'note', j.note, 'author', j.author, 'created_at', j.created_at)
                       order by j.created_at desc, j.id desc)
      from public.jr_notes j
      where not j.deleted and (j.ninja_uid = kid.uid
        or (coalesce(j.ninja_uid, '') = '' and lower(regexp_replace(btrim(j.name), '\s+', ' ', 'g')) = k))), '[]'::jsonb),
    'set', coalesce((
      select jsonb_agg(jsonb_build_object('skill', s.skill, 'status', s.status, 'created_at', s.created_at) order by s.id)
      from public.jr_skills s
      where not s.deleted and (s.ninja_uid = kid.uid
        or (coalesce(s.ninja_uid, '') = '' and lower(regexp_replace(btrim(s.name), '\s+', ' ', 'g')) = k))), '[]'::jsonb));
end $$;
revoke all on function public.parent_view(text) from public;
grant execute on function public.parent_view(text) to anon, authenticated;
