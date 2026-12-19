-- =====================================================================
-- Bons plans étudiants — schéma de la base Supabase
-- À coller dans Supabase > SQL Editor > New query, puis « Run ».
-- Peut être relancé sans risque (il ne supprime aucune donnée).
--
-- Principe de sécurité :
--  - les comptes (prénom + nom + code à 4 chiffres) sont gérés ici, pas par Supabase Auth ;
--  - le code est stocké chiffré (bcrypt) ; après 5 erreurs le compte est bloqué
--    1 min, puis 2, 4, 8… jusqu'à 24 h ;
--  - le navigateur ne peut LIRE que les villes et les plans ; toute écriture passe par
--    les fonctions ci-dessous, qui vérifient le jeton de session.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;
create extension if not exists unaccent with schema extensions;
create schema if not exists private;

-- ---------- Tables ----------
create table if not exists public.cities (
  id text primary key,
  name text not null,
  lat double precision not null,
  lng double precision not null,
  zoom real not null default 16,
  active boolean not null default false -- false : affichée « bientôt »
);

insert into public.cities (id, name, lat, lng, zoom, active) values
  ('chambery', 'Chambéry', 45.5658, 5.9213, 16.6, true),
  ('annecy', 'Annecy', 45.8987, 6.1258, 16.4, false),
  ('grenoble', 'Grenoble', 45.1903, 5.7266, 16, false),
  ('lyon', 'Lyon', 45.7640, 4.8357, 15.5, false)
on conflict (id) do nothing;

create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  first_name text not null check (char_length(first_name) between 1 and 40),
  last_name text not null check (char_length(last_name) between 1 and 40),
  name_key text not null unique, -- « lea martin » : un seul compte par nom
  pin_hash text not null,
  city_id text not null default 'chambery' references public.cities (id),
  failed_attempts int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.sessions (
  token_hash text primary key, -- on ne stocke que l'empreinte du jeton
  user_id uuid not null references public.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '90 days'
);
create index if not exists sessions_user_idx on public.sessions (user_id);

create table if not exists public.plans (
  id uuid primary key default gen_random_uuid(),
  city_id text not null references public.cities (id),
  place_id text, -- identifiant OpenStreetMap du lieu (ex. node/123), facultatif
  place_name text check (char_length(place_name) <= 80),
  category text not null check (category in ('happy_hour', 'student', 'party', 'food', 'other')),
  title text not null check (char_length(title) between 3 and 80),
  details text check (char_length(details) <= 500),
  author_id uuid not null references public.users (id) on delete cascade,
  author_name text not null, -- « Léa M. »
  votes int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists plans_city_idx on public.plans (city_id, votes desc, created_at desc);
create index if not exists plans_author_idx on public.plans (author_id, created_at desc);

create table if not exists public.plan_votes (
  plan_id uuid not null references public.plans (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (plan_id, user_id)
);
create index if not exists plan_votes_user_idx on public.plan_votes (user_id);

-- ---------- Droits d'accès ----------
alter table public.cities enable row level security;
alter table public.users enable row level security;
alter table public.sessions enable row level security;
alter table public.plans enable row level security;
alter table public.plan_votes enable row level security;

drop policy if exists "villes lisibles par tous" on public.cities;
create policy "villes lisibles par tous" on public.cities for select using (true);
drop policy if exists "plans lisibles par tous" on public.plans;
create policy "plans lisibles par tous" on public.plans for select using (true);

revoke all on public.users, public.sessions, public.plan_votes from anon, authenticated;
revoke all on public.cities, public.plans from anon, authenticated;
grant select on public.cities to anon, authenticated;
-- l'identifiant interne de l'auteur n'est pas exposé
grant select (id, city_id, place_id, place_name, category, title, details, author_name, votes, created_at)
  on public.plans to anon, authenticated;

revoke all on schema private from anon, authenticated, public;

-- ---------- Fonctions internes (non accessibles depuis le navigateur) ----------
create or replace function private.name_key(p_first text, p_last text) returns text
language sql stable set search_path = '' as $$
  select btrim(regexp_replace(lower(extensions.unaccent(coalesce(p_first, '') || ' ' || coalesce(p_last, ''))),
                              '[^a-z0-9]+', ' ', 'g'))
$$;

create or replace function private.token_hash(p_token text) returns text
language sql immutable set search_path = '' as $$
  select encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
$$;

create or replace function private.session_user_id(p_token text) returns uuid
language sql stable security definer set search_path = '' as $$
  select s.user_id from public.sessions s
  where s.token_hash = private.token_hash(p_token) and s.expires_at > now()
$$;

create or replace function private.new_session(p_user uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  insert into public.sessions (token_hash, user_id) values (private.token_hash(v_token), p_user);
  delete from public.sessions where expires_at < now();
  return v_token;
end $$;

create or replace function private.user_json(p_user public.users) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_user.id,
    'first_name', p_user.first_name,
    'last_name', p_user.last_name,
    'city_id', p_user.city_id,
    'created_at', p_user.created_at)
$$;

-- Vérifie le code et gère le blocage. Ne lève jamais d'erreur (sinon le compteur d'échecs serait annulé).
create or replace function private.check_pin(p_user_id uuid, p_pin text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u public.users;
  v_fails int;
begin
  select * into u from public.users where id = p_user_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'IDENTIFIANTS');
  end if;
  if u.locked_until is not null and u.locked_until > now() then
    return jsonb_build_object('ok', false, 'error', 'BLOQUE',
      'minutes', ceil(extract(epoch from (u.locked_until - now())) / 60));
  end if;
  if p_pin ~ '^[0-9]{4}$' and u.pin_hash = extensions.crypt(p_pin, u.pin_hash) then
    update public.users set failed_attempts = 0, locked_until = null where id = u.id;
    return jsonb_build_object('ok', true);
  end if;
  v_fails := u.failed_attempts + 1;
  update public.users
     set failed_attempts = v_fails,
         locked_until = case when v_fails >= 5
           then now() + least(interval '24 hours', interval '1 minute' * power(2, v_fails - 5))
           else null end
   where id = u.id;
  if v_fails >= 5 then
    return jsonb_build_object('ok', false, 'error', 'BLOQUE',
      'minutes', least(1440, power(2, v_fails - 5))::int);
  end if;
  return jsonb_build_object('ok', false, 'error', 'IDENTIFIANTS', 'remaining', 5 - v_fails);
end $$;

-- ---------- Fonctions appelables depuis le site ----------

-- Inscription : prénom, nom, code à 4 chiffres, ville. Renvoie un jeton de session.
create or replace function public.register(p_first text, p_last text, p_pin text, p_city text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_first text := btrim(regexp_replace(coalesce(p_first, ''), '\s+', ' ', 'g'));
  v_last text := btrim(regexp_replace(coalesce(p_last, ''), '\s+', ' ', 'g'));
  v_key text;
  u public.users;
begin
  if char_length(v_first) not between 1 and 40 or char_length(v_last) not between 1 and 40
     or v_first ~ '[0-9<>{}@#$%^&*_=+|\\/~"!?;:]' or v_last ~ '[0-9<>{}@#$%^&*_=+|\\/~"!?;:]' then
    return jsonb_build_object('ok', false, 'error', 'NOM_INVALIDE');
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then
    return jsonb_build_object('ok', false, 'error', 'CODE_INVALIDE');
  end if;
  if not exists (select 1 from public.cities c where c.id = p_city and c.active) then
    return jsonb_build_object('ok', false, 'error', 'VILLE_INVALIDE');
  end if;
  v_key := private.name_key(v_first, v_last);
  if v_key = '' then
    return jsonb_build_object('ok', false, 'error', 'NOM_INVALIDE');
  end if;
  begin
    insert into public.users (first_name, last_name, name_key, pin_hash, city_id)
    values (v_first, v_last, v_key, extensions.crypt(p_pin, extensions.gen_salt('bf', 8)), p_city)
    returning * into u;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'NOM_PRIS');
  end;
  return jsonb_build_object('ok', true, 'token', private.new_session(u.id), 'user', private.user_json(u));
end $$;

-- Connexion : prénom + nom + code.
create or replace function public.login(p_first text, p_last text, p_pin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  u public.users;
  v_check jsonb;
begin
  select * into u from public.users where name_key = private.name_key(p_first, p_last);
  if not found then
    perform extensions.crypt('0000', extensions.gen_salt('bf', 8)); -- même temps de réponse
    return jsonb_build_object('ok', false, 'error', 'IDENTIFIANTS');
  end if;
  v_check := private.check_pin(u.id, p_pin);
  if not (v_check ->> 'ok')::boolean then
    return v_check;
  end if;
  return jsonb_build_object('ok', true, 'token', private.new_session(u.id), 'user', private.user_json(u));
end $$;

-- Redemande du code (ouverture du profil).
create or replace function public.verify_pin(p_token text, p_pin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.session_user_id(p_token);
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'SESSION');
  end if;
  return private.check_pin(v_uid, p_pin);
end $$;

-- Utilisateur connecté (null si le jeton n'est plus valide).
create or replace function public.me(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  u public.users;
begin
  select * into u from public.users where id = private.session_user_id(p_token);
  if not found then return null; end if;
  return private.user_json(u);
end $$;

create or replace function public.logout(p_token text)
returns void language sql security definer set search_path = '' as $$
  delete from public.sessions where token_hash = private.token_hash(p_token)
$$;

create or replace function public.set_city(p_token text, p_city text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.session_user_id(p_token);
  u public.users;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'error', 'SESSION'); end if;
  if not exists (select 1 from public.cities c where c.id = p_city and c.active) then
    return jsonb_build_object('ok', false, 'error', 'VILLE_INVALIDE');
  end if;
  update public.users set city_id = p_city where id = v_uid returning * into u;
  return jsonb_build_object('ok', true, 'user', private.user_json(u));
end $$;

-- Publier un plan (10 par 24 h maximum).
create or replace function public.create_plan(
  p_token text, p_city text, p_category text, p_title text, p_details text, p_place_id text, p_place_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.session_user_id(p_token);
  u public.users;
  p public.plans;
  v_title text := btrim(coalesce(p_title, ''));
  v_details text := nullif(btrim(coalesce(p_details, '')), '');
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'error', 'SESSION'); end if;
  select * into u from public.users where id = v_uid;
  if not exists (select 1 from public.cities c where c.id = p_city and c.active) then
    return jsonb_build_object('ok', false, 'error', 'VILLE_INVALIDE');
  end if;
  if p_category not in ('happy_hour', 'student', 'party', 'food', 'other') then
    return jsonb_build_object('ok', false, 'error', 'CATEGORIE_INVALIDE');
  end if;
  if char_length(v_title) not between 3 and 80 or char_length(coalesce(v_details, '')) > 500 then
    return jsonb_build_object('ok', false, 'error', 'TEXTE_INVALIDE');
  end if;
  if (select count(*) from public.plans where author_id = v_uid and created_at > now() - interval '24 hours') >= 10 then
    return jsonb_build_object('ok', false, 'error', 'TROP_DE_PLANS');
  end if;
  insert into public.plans (city_id, place_id, place_name, category, title, details, author_id, author_name)
  values (p_city, nullif(left(btrim(coalesce(p_place_id, '')), 40), ''), nullif(left(btrim(coalesce(p_place_name, '')), 80), ''),
          p_category, v_title, v_details, v_uid, u.first_name || ' ' || left(u.last_name, 1) || '.')
  returning * into p;
  return jsonb_build_object('ok', true, 'id', p.id);
end $$;

create or replace function public.delete_plan(p_token text, p_plan uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.session_user_id(p_token);
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'error', 'SESSION'); end if;
  delete from public.plans where id = p_plan and author_id = v_uid;
  return jsonb_build_object('ok', found);
end $$;

-- 👍 : ajoute ou retire son vote.
create or replace function public.toggle_vote(p_token text, p_plan uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.session_user_id(p_token);
  v_voted boolean;
  v_votes int;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'error', 'SESSION'); end if;
  if not exists (select 1 from public.plans where id = p_plan) then
    return jsonb_build_object('ok', false, 'error', 'PLAN_INTROUVABLE');
  end if;
  delete from public.plan_votes where plan_id = p_plan and user_id = v_uid;
  if found then
    v_voted := false;
    update public.plans set votes = greatest(votes - 1, 0) where id = p_plan returning votes into v_votes;
  else
    insert into public.plan_votes (plan_id, user_id) values (p_plan, v_uid);
    v_voted := true;
    update public.plans set votes = votes + 1 where id = p_plan returning votes into v_votes;
  end if;
  return jsonb_build_object('ok', true, 'voted', v_voted, 'votes', v_votes);
end $$;

-- Mes votes et mes plans dans une ville (pour afficher 👍 en surbrillance et « Supprimer »).
create or replace function public.my_activity(p_token text, p_city text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := private.session_user_id(p_token);
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'error', 'SESSION'); end if;
  return jsonb_build_object(
    'ok', true,
    'voted', coalesce((select jsonb_agg(v.plan_id) from public.plan_votes v
                       join public.plans p on p.id = v.plan_id
                       where v.user_id = v_uid and p.city_id = p_city), '[]'::jsonb),
    'mine', coalesce((select jsonb_agg(p.id) from public.plans p
                      where p.author_id = v_uid and p.city_id = p_city), '[]'::jsonb));
end $$;

-- ---------- Droits sur les fonctions ----------
revoke all on all functions in schema private from public, anon, authenticated;
revoke all on function
  public.register(text, text, text, text), public.login(text, text, text), public.verify_pin(text, text),
  public.me(text), public.logout(text), public.set_city(text, text),
  public.create_plan(text, text, text, text, text, text, text), public.delete_plan(text, uuid),
  public.toggle_vote(text, uuid), public.my_activity(text, text)
  from public;
grant execute on function
  public.register(text, text, text, text), public.login(text, text, text), public.verify_pin(text, text),
  public.me(text), public.logout(text), public.set_city(text, text),
  public.create_plan(text, text, text, text, text, text, text), public.delete_plan(text, uuid),
  public.toggle_vote(text, uuid), public.my_activity(text, text)
  to anon, authenticated;
