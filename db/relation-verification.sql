-- Apply after db/relation-agent.sql. Existing work can be verified on request.
begin;

create table if not exists public.analysis_verification_jobs (
 run_id uuid primary key references public.analysis_runs(id) on delete cascade,
 status text not null default 'queued' check(status in ('queued','processing','complete','failed')),
 checkpoint jsonb, usage jsonb not null default '{}'::jsonb,
 error text, worker_id uuid, heartbeat_at timestamptz,
 created_at timestamptz not null default now(), completed_at timestamptz
);
create index if not exists verification_jobs_pending on public.analysis_verification_jobs(created_at)
 where status in ('queued','processing');

create table if not exists public.relation_verifications (
 relation_id uuid primary key,
 run_id uuid not null,
 verdict text not null check(verdict in ('supported','partial','unsupported')),
 note text not null check(char_length(btrim(note)) between 1 and 500),
 checked_sources jsonb not null check(jsonb_typeof(checked_sources)='array'),
 foreign key(run_id,relation_id) references public.reasoning_relations(run_id,id) on delete cascade
);
create index if not exists relation_verifications_run on public.relation_verifications(run_id);

create table if not exists public.reasoning_gaps (
 id uuid primary key default gen_random_uuid(),
 run_id uuid not null references public.analysis_runs(id) on delete cascade,
 object_id uuid not null,
 relation_id uuid,
 gap_type text not null check(gap_type in ('MISSING_EVIDENCE','MISSING_RATIONALE','UNEXPLAINED_CHANGE','UNRESOLVED_CONTRADICTION','MISSING_DEPENDENCY')),
 description text not null check(char_length(btrim(description)) between 1 and 500),
 question_to_user text not null check(char_length(btrim(question_to_user)) between 1 and 300),
 checked_sources jsonb not null check(jsonb_typeof(checked_sources)='array'),
 foreign key(run_id,object_id) references public.reasoning_objects(run_id,id) on delete cascade,
 foreign key(run_id,relation_id) references public.reasoning_relations(run_id,id) on delete cascade,
 unique(run_id,object_id,gap_type)
);

alter table public.analysis_verification_jobs enable row level security;
alter table public.relation_verifications enable row level security;
alter table public.reasoning_gaps enable row level security;
revoke all on public.analysis_verification_jobs,public.relation_verifications,public.reasoning_gaps from public,anon,authenticated;
grant select,insert,update on public.analysis_verification_jobs to service_role;
grant select,insert,delete on public.relation_verifications,public.reasoning_gaps to service_role;
grant update(support_status) on public.reasoning_relations to service_role;

create or replace function public.prm_queue_completed_verification()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.status='complete' and old.status is distinct from 'complete' then
  insert into public.analysis_verification_jobs(run_id) values(new.run_id) on conflict do nothing;
 end if;
 return new;
end $$;
drop trigger if exists queue_completed_verification on public.analysis_relation_jobs;
create trigger queue_completed_verification after update of status on public.analysis_relation_jobs
 for each row execute function public.prm_queue_completed_verification();

create or replace function public.prm_request_verification(p_run uuid)
returns text language plpgsql security invoker set search_path='' as $$
begin
 perform 1 from public.analysis_relation_jobs where run_id=p_run and status='complete' for update;
 if not found then raise exception 'AI 관계 분석을 완료한 뒤 검증할 수 있어요.'; end if;
 insert into public.analysis_verification_jobs(run_id) values(p_run) on conflict do nothing;
 update public.analysis_verification_jobs set status='queued',error=null,worker_id=null,heartbeat_at=null,completed_at=null,checkpoint=null
  where run_id=p_run and status in ('failed','complete');
 return (select status from public.analysis_verification_jobs where run_id=p_run);
end $$;

create or replace function public.prm_claim_verification(p_worker uuid)
returns setof public.analysis_verification_jobs language plpgsql security invoker set search_path='' as $$
declare rid uuid;
begin
 if p_worker is null then raise exception 'Worker ID required'; end if;
 select run_id into rid from public.analysis_verification_jobs
  where status='queued' or (status='processing' and heartbeat_at<now()-interval '10 minutes')
  order by created_at,run_id for update skip locked limit 1;
 if rid is null then return; end if;
 update public.analysis_verification_jobs set status='processing',worker_id=p_worker,heartbeat_at=now(),error=null where run_id=rid;
 return query select * from public.analysis_verification_jobs where run_id=rid;
end $$;

create or replace function public.prm_check_verification_sources(p_run uuid,p_sources jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare ref jsonb; captured text; content jsonb; field text; quote text;
begin
 if jsonb_typeof(p_sources) is distinct from 'array' or jsonb_array_length(p_sources) not between 1 and 4 then
  raise exception '검토한 원문이 필요해요.';
 end if;
 for ref in select value from jsonb_array_elements(p_sources) loop
  field:=ref->>'field'; quote:=ref->>'quote';
  if field is null or field not in ('question','response','text','query') or coalesce(char_length(quote),0) not between 1 and 2000 or quote !~ '[^[:space:]]' then
   raise exception '검토한 원문 형식이 올바르지 않아요.';
  end if;
  select snapshot #> '{event_contents,content_jsonb}' into content
   from public.analysis_inputs where run_id=p_run and event_id=(ref->>'event_id')::uuid;
  captured:=null;
  if jsonb_typeof(content)='string' and field='text' then captured:=content #>> '{}';
  elsif jsonb_typeof(content -> field)='string' then captured:=content ->> field;
  end if;
  if coalesce(strpos(captured,quote),0)=0 then raise exception '검토 인용이 분석 원문과 일치하지 않아요.'; end if;
 end loop;
end $$;

create or replace function public.prm_finish_verification(p_run uuid,p_worker uuid,p_reviews jsonb,p_gaps jsonb)
returns integer language plpgsql security invoker set search_path='' as $$
declare item jsonb; rid uuid; oid uuid; reviewed uuid[]; expected uuid[];
begin
 perform 1 from public.analysis_verification_jobs
  where run_id=p_run and status='processing' and worker_id=p_worker for update;
 if not found then raise exception '근거 검증 작업의 실행 권한이 변경됐어요.'; end if;
 if jsonb_typeof(p_reviews) is distinct from 'array' or jsonb_typeof(p_gaps) is distinct from 'array' or jsonb_array_length(p_gaps)>8 then
  raise exception '근거 검증 결과 형식이 올바르지 않아요.';
 end if;
 select coalesce(array_agg(id order by id),'{}'::uuid[]) into expected
 from (select id from public.reasoning_relations where run_id=p_run order by id for update) locked;
 select coalesce(array_agg(x.id order by x.id),'{}'::uuid[]) into reviewed
  from (select (value->>'relation_id')::uuid as id from jsonb_array_elements(p_reviews)) x;
 if reviewed is distinct from expected then raise exception '검증 중 관계가 바뀌었어요. 근거 검증을 다시 실행해 주세요.'; end if;

 delete from public.reasoning_gaps where run_id=p_run;
 delete from public.relation_verifications where run_id=p_run;
 for item in select value from jsonb_array_elements(p_reviews) loop
  rid:=(item->>'relation_id')::uuid;
  perform public.prm_check_verification_sources(p_run,item->'checked_sources');
  insert into public.relation_verifications(run_id,relation_id,verdict,note,checked_sources)
  values(p_run,rid,item->>'verdict',item->>'note',item->'checked_sources');
  update public.reasoning_relations set support_status=item->>'verdict' where run_id=p_run and id=rid;
 end loop;
 for item in select value from jsonb_array_elements(p_gaps) loop
  rid:=(item->>'relation_id')::uuid;
  oid:=(item->>'object_id')::uuid;
  if not exists(select 1 from public.reasoning_objects where run_id=p_run and id=oid and type not in ('question','open_question')) then
   raise exception '검토가 필요한 사고 요소를 확인해 주세요.';
  end if;
  if rid is not null and not exists(select 1 from public.reasoning_relations
   where run_id=p_run and id=rid and oid in (from_reasoning_id,to_reasoning_id)) then
   raise exception '검토 항목과 관계의 소속이 일치하지 않아요.';
  end if;
  perform public.prm_check_verification_sources(p_run,item->'checked_sources');
  insert into public.reasoning_gaps(run_id,object_id,relation_id,gap_type,description,question_to_user,checked_sources)
  values(p_run,oid,rid,item->>'type',item->>'description',item->>'question',item->'checked_sources');
 end loop;
 update public.analysis_verification_jobs set status='complete',completed_at=now(),heartbeat_at=now(),error=null where run_id=p_run;
 return jsonb_array_length(p_gaps);
end $$;

revoke all on function public.prm_queue_completed_verification(),public.prm_request_verification(uuid),public.prm_claim_verification(uuid),public.prm_check_verification_sources(uuid,jsonb),public.prm_finish_verification(uuid,uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.prm_queue_completed_verification(),public.prm_request_verification(uuid),public.prm_claim_verification(uuid),public.prm_check_verification_sources(uuid,jsonb),public.prm_finish_verification(uuid,uuid,jsonb,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
