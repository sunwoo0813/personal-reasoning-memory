-- Apply after db/relations.sql. Existing runs can opt in from the UI.
begin;
create table if not exists public.analysis_relation_jobs (
 run_id uuid primary key references public.analysis_runs(id) on delete cascade,
 status text not null default 'queued' check(status in ('queued','processing','complete','failed')),
 checkpoint jsonb, usage jsonb not null default '{}'::jsonb,
 error text, worker_id uuid, heartbeat_at timestamptz,
 created_at timestamptz not null default now(), completed_at timestamptz
);
create index if not exists relation_jobs_pending on public.analysis_relation_jobs(created_at) where status in ('queued','processing');
alter table public.analysis_relation_jobs enable row level security;
revoke all on public.analysis_relation_jobs from public,anon,authenticated;
grant select,insert,update on public.analysis_relation_jobs to service_role;

create or replace function public.prm_queue_completed_relations()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.status='complete' and old.status is distinct from 'complete' and new.model<>'synthetic-demo' then
  insert into public.analysis_relation_jobs(run_id) values(new.id) on conflict do nothing;
 end if;
 return new;
end $$;
drop trigger if exists queue_completed_relations on public.analysis_runs;
create trigger queue_completed_relations after update of status on public.analysis_runs
 for each row execute function public.prm_queue_completed_relations();

create or replace function public.prm_request_relations(p_run uuid)
returns setof public.analysis_relation_jobs language plpgsql security invoker set search_path='' as $$
begin
 perform 1 from public.analysis_runs where id=p_run and status='complete' and model<>'synthetic-demo' for update;
 if not found then raise exception '실제 모델로 완료한 분석에서 관계를 찾을 수 있어요.'; end if;
 insert into public.analysis_relation_jobs(run_id) values(p_run) on conflict do nothing;
 update public.analysis_relation_jobs set status='queued',error=null,worker_id=null,heartbeat_at=null,completed_at=null
  where run_id=p_run and status='failed';
 return query select * from public.analysis_relation_jobs where run_id=p_run;
end $$;

create or replace function public.prm_claim_relations(p_worker uuid)
returns setof public.analysis_relation_jobs language plpgsql security invoker set search_path='' as $$
declare rid uuid;
begin
 if p_worker is null then raise exception 'Worker ID required'; end if;
 select run_id into rid from public.analysis_relation_jobs
  where status='queued' or (status='processing' and heartbeat_at<now()-interval '10 minutes')
  order by created_at,run_id for update skip locked limit 1;
 if rid is null then return; end if;
 update public.analysis_relation_jobs set status='processing',worker_id=p_worker,heartbeat_at=now(),error=null where run_id=rid;
 return query select * from public.analysis_relation_jobs where run_id=rid;
end $$;

create or replace function public.prm_finish_relations(p_run uuid,p_worker uuid,p_candidates jsonb)
returns integer language plpgsql security invoker set search_path='' as $$
declare
 item jsonb; rid uuid; a uuid; b uuid; event uuid; kind text; field text; quote text; content jsonb;
 captured text; snapshot jsonb; first_match integer; saved integer:=0;
begin
 perform 1 from public.analysis_relation_jobs
  where run_id=p_run and status='processing' and worker_id=p_worker for update;
 if not found then raise exception '관계 분석 작업의 실행 권한이 변경됐어요.'; end if;
 if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates)>8 then
  raise exception '관계 후보 배열이 올바르지 않습니다.';
 end if;
 for item in select value from jsonb_array_elements(p_candidates) loop
  a:=(item->>'from_id')::uuid;
  b:=(item->>'to_id')::uuid;
  kind:=item->>'type';
  event:=(item->>'event_id')::uuid;
  field:=item->>'field';
  quote:=item->>'quote';
  if field is null or field not in ('question','response','text','query')
     or coalesce(char_length(quote),0) not between 1 and 2000 or quote !~ '[^[:space:]]' then
   raise exception '관계 후보의 근거 인용 형식이 올바르지 않습니다.';
  end if;
  select i.snapshot into snapshot from public.analysis_inputs i where i.run_id=p_run and i.event_id=event;
  content:=snapshot #> '{event_contents,content_jsonb}';
  captured:=null;
  if jsonb_typeof(content)='string' and field='text' then captured:=content #>> '{}';
  elsif jsonb_typeof(content -> field)='string' then captured:=content ->> field;
  end if;
  first_match:=coalesce(strpos(captured,quote),0);
  if first_match=0 then raise exception '분석 원문에 없는 관계 근거입니다.'; end if;
  if strpos(substr(captured,first_match+1),quote)>0 then first_match:=null; end if;
  if kind='CONTRADICTS' and a>b then
   a:=(item->>'to_id')::uuid;
   b:=(item->>'from_id')::uuid;
  end if;
  insert into public.reasoning_relations(run_id,from_reasoning_id,to_reasoning_id,relation_type,explanation,origin)
  values(p_run,a,b,kind,item->>'explanation','agent')
  on conflict(run_id,from_reasoning_id,to_reasoning_id,relation_type) do nothing returning id into rid;
  if rid is not null then
   insert into public.relation_evidence_links(run_id,relation_id,event_id,field,quote,start_offset,end_offset,content_hash)
    values(p_run,rid,event,field,quote,first_match-1,first_match-1+char_length(quote),snapshot #>> '{event_contents,content_hash}');
   saved:=saved+1;
  end if;
 end loop;
 update public.analysis_relation_jobs set status='complete',completed_at=now(),heartbeat_at=now(),error=null where run_id=p_run;
 return saved;
end $$;
revoke all on function public.prm_queue_completed_relations(),public.prm_request_relations(uuid),public.prm_claim_relations(uuid),public.prm_finish_relations(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.prm_queue_completed_relations(),public.prm_request_relations(uuid),public.prm_claim_relations(uuid),public.prm_finish_relations(uuid,uuid,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
