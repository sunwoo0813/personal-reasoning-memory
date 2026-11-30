-- Apply after db/analysis.sql. Existing projects keep manual analysis by default.
begin;

alter table public.projects add column if not exists auto_analysis_enabled boolean not null default false;
alter table public.analysis_runs add column if not exists start_mode text not null default 'manual'
 check(start_mode in ('manual','automatic'));

create or replace function public.prm_close_session_with_analysis(
 p_session uuid, p_ids uuid[], p_last_seq bigint, p_model text
) returns boolean language plpgsql security invoker set search_path='' as $$
declare
 prior public.sessions%rowtype;
 enabled boolean;
 ok boolean;
 run uuid;
begin
 -- Closing, snapshotting, and queuing share the same session row lock and transaction.
 select * into prior from public.sessions where id=p_session for update;
 if not found then raise exception 'session missing'; end if;
 ok := public.prm_close_session(p_session,p_ids,p_last_seq);
 if ok and prior.recording_status='closing' and p_last_seq>0 and nullif(btrim(p_model),'') is not null then
  select auto_analysis_enabled into enabled from public.projects where id=prior.project_id;
  if enabled and not exists(select 1 from public.analysis_runs where session_id=p_session) then
   run := public.prm_create_analysis_run(p_session,p_model);
   update public.analysis_runs set start_mode='automatic' where id=run;
  end if;
 end if;
 return ok;
end $$;
revoke all on function public.prm_close_session_with_analysis(uuid,uuid[],bigint,text) from public,anon,authenticated;
grant execute on function public.prm_close_session_with_analysis(uuid,uuid[],bigint,text) to service_role;
notify pgrst, 'reload schema';

commit;
