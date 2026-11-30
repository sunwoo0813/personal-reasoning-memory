-- Apply to the dedicated PRM database after db/schema.sql. Safe to run again.
alter table public.sessions add column if not exists continuation jsonb;
notify pgrst, 'reload schema';
