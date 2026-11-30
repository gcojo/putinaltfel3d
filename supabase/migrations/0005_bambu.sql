-- =====================================================================
-- 0005_bambu.sql
--   • legătura cu contul Bambu Lab (imprimanta live pe Dashboard)
--   • tokenul contului NU poate fi citit din site: doar funcția „bambu” (cheia de serviciu) are acces.
-- Rulează în Supabase: SQL Editor -> New query -> Run. Poate fi rulată de mai multe ori.
-- =====================================================================

create table if not exists public.bambu_cont (
  user_id         uuid primary key references auth.users(id) on delete cascade,
  email           text,
  token           text not null,
  uid             text not null,
  serial          text,
  nume_imprimanta text,
  model           text,
  expira_la       timestamptz,
  actualizat_la   timestamptz not null default now()
);

-- RLS pornit și nicio regulă: utilizatorii site-ului (anon / authenticated) nu văd nimic.
alter table public.bambu_cont enable row level security;
revoke all on public.bambu_cont from anon, authenticated;
grant all on public.bambu_cont to service_role;
