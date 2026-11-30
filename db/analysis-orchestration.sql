-- Apply after db/analysis.sql. Follow-up queues can be installed independently.
begin;

create or replace function public.prm_save_analysis_step(
 p_run uuid,p_worker uuid,p_stage text,p_sequence integer,p_result jsonb,p_usage jsonb
) returns void language plpgsql security invoker set search_path='' as $$
begin
 update public.analysis_runs set heartbeat_at=now()
 where id=p_run and status='processing' and worker_id=p_worker;
 if not found then raise exception '분석 작업의 실행 권한이 변경됐습니다.'; end if;
 insert into public.analysis_steps(run_id,stage,sequence,result,usage)
 values(p_run,p_stage,p_sequence,p_result,p_usage)
 on conflict(run_id,stage,sequence) do update
 set result=excluded.result,usage=excluded.usage,completed_at=now();
end $$;

create or replace function public.prm_fail_analysis_run(p_run uuid,p_worker uuid,p_error text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare sid uuid;
begin
 update public.analysis_runs set status='failed',error=left(p_error,1000),completed_at=now()
 where id=p_run and status='processing' and worker_id=p_worker returning session_id into sid;
 if not found then return false; end if;
 update public.sessions set analysis_status='failed' where id=sid;
 return true;
end $$;

create or replace function public.prm_resume_analysis_run(p_session uuid,p_run uuid)
returns uuid language plpgsql security invoker set search_path='' as $$
declare latest public.analysis_runs%rowtype;
begin
 perform 1 from public.sessions where id=p_session and recording_status='closed' and sync_status='synced' for update;
 if not found then raise exception '저장이 완료된 세션의 분석만 이어서 실행할 수 있어요.'; end if;
 select * into latest from public.analysis_runs where session_id=p_session order by created_at desc,id desc limit 1;
 if latest.id is distinct from p_run then raise exception '이 세션의 가장 최근 분석만 이어서 실행할 수 있어요.'; end if;
 if latest.status in ('queued','processing') then return latest.id; end if;
 update public.analysis_runs set status='queued',worker_id=null,heartbeat_at=null,error=null,completed_at=null
 where id=p_run and status='failed';
 if not found then raise exception '실패한 분석만 이어서 실행할 수 있어요.'; end if;
 update public.sessions set analysis_status='queued' where id=p_session;
 return p_run;
end $$;

create or replace function public.prm_claim_analysis_followup(p_stage text,p_worker uuid,p_preferred_run uuid)
returns setof jsonb language plpgsql security invoker set search_path='' as $$
declare queue_table text;
begin
 if p_worker is null then raise exception 'Worker ID required'; end if;
 queue_table:=case p_stage
  when 'relations' then 'analysis_relation_jobs'
  when 'verification' then 'analysis_verification_jobs'
  when 'trail' then 'analysis_trail_jobs'
  when 'summary' then 'analysis_summary_jobs'
 end;
 if queue_table is null then raise exception 'Invalid analysis stage'; end if;
 -- Prioritize this graph's Run when possible and give older standalone jobs priority.
 return query execute format($query$
  with next_job as (
   select run_id from public.%1$I
   where status='queued' or (status='processing' and heartbeat_at<now()-interval '10 minutes')
   order by case when created_at<now()-interval '1 minute' then 0 when run_id=$2 then 1 else 2 end,created_at,run_id
   for update skip locked limit 1
  )
  update public.%1$I job set status='processing',worker_id=$1,heartbeat_at=now(),error=null
  from next_job where job.run_id=next_job.run_id returning to_jsonb(job)
 $query$,queue_table) using p_worker,p_preferred_run;
end $$;

revoke all on function public.prm_save_analysis_step(uuid,uuid,text,integer,jsonb,jsonb),
 public.prm_fail_analysis_run(uuid,uuid,text),public.prm_resume_analysis_run(uuid,uuid),
 public.prm_claim_analysis_followup(text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.prm_save_analysis_step(uuid,uuid,text,integer,jsonb,jsonb),
 public.prm_fail_analysis_run(uuid,uuid,text),public.prm_resume_analysis_run(uuid,uuid),
 public.prm_claim_analysis_followup(text,uuid,uuid) to service_role;
notify pgrst, 'reload schema';
commit;
