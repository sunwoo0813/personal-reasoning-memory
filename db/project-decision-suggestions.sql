-- Apply after db/project-decisions.sql.
begin;

create table if not exists public.project_decision_suggestion_jobs (
 project_id uuid primary key references public.projects(id) on delete cascade,
 revision integer not null default 1,
 status text not null default 'queued' check(status in ('queued','processing','complete','failed')),
 worker_id uuid, heartbeat_at timestamptz, error text,
 created_at timestamptz not null default now(), completed_at timestamptz
);
create index if not exists decision_suggestion_jobs_pending on public.project_decision_suggestion_jobs(created_at,project_id)
 where status in ('queued','processing');

create table if not exists public.project_decision_suggestions (
 id uuid primary key default gen_random_uuid(),
 project_id uuid not null references public.projects(id) on delete cascade,
 from_object_id uuid not null references public.reasoning_objects(id) on delete cascade,
 to_object_id uuid not null references public.reasoning_objects(id) on delete cascade,
 type text not null check(type in ('REVISES','RESOLVES')),
 reason text not null check(char_length(btrim(reason)) between 1 and 500),
 status text not null default 'pending' check(status in ('pending','approved','dismissed')),
 change_id uuid references public.project_decision_changes(id) on delete set null,
 created_at timestamptz not null default now(), reviewed_at timestamptz,
 unique(project_id,from_object_id,to_object_id,type),
 check(from_object_id<>to_object_id)
);
create index if not exists decision_suggestions_pending on public.project_decision_suggestions(project_id,created_at desc,id)
 where status='pending';
alter table public.project_decision_suggestion_jobs enable row level security;
alter table public.project_decision_suggestions enable row level security;
revoke all on public.project_decision_suggestion_jobs,public.project_decision_suggestions from public,anon,authenticated;
grant select,insert,update on public.project_decision_suggestion_jobs,public.project_decision_suggestions to service_role;

create or replace function public.prm_request_project_suggestions(p_project uuid,p_changed boolean)
returns text language plpgsql security invoker set search_path='' as $$
begin
 insert into public.project_decision_suggestion_jobs as job(project_id) values(p_project)
 on conflict(project_id) do update set revision=job.revision+1,
  status=case when job.status='processing' then 'processing' else 'queued' end,
  created_at=case when job.status in ('queued','processing') then job.created_at else now() end,
  completed_at=null,error=null
 where p_changed or job.status in ('complete','failed');
 return (select status from public.project_decision_suggestion_jobs where project_id=p_project);
end $$;

create or replace function public.prm_queue_project_suggestions()
returns trigger language plpgsql security invoker set search_path='' as $$
declare sid uuid; pid uuid;
begin
 if tg_table_name='session_trails' then
  if not exists(select 1 from jsonb_array_elements(new.content->'items') item
   where item->>'kind'='object' and item->>'speaker'='user' and item->>'type' in ('decision','hypothesis','open_question'))
   then return new; end if;
 else
  if new.target_kind<>'object' or not exists(select 1 from public.reasoning_objects object
   where object.run_id=new.run_id and object.id=new.target_id and object.speaker='user'
    and object.type in ('decision','hypothesis','open_question')) then return new; end if;
 end if;
 select s.id,s.project_id into sid,pid from public.analysis_runs r join public.sessions s on s.id=r.session_id
 where r.id=new.run_id and r.status='complete' and s.recording_status='closed' and s.sync_status='synced';
 if exists(select 1 from public.sessions s join public.analysis_runs r on r.session_id=s.id
  where s.project_id=pid and s.id<>sid and s.recording_status='closed' and s.sync_status='synced' and r.status='complete') then
  perform public.prm_request_project_suggestions(pid,true);
 end if;
 return new;
end $$;

drop trigger if exists queue_project_suggestions_on_trail on public.session_trails;
create trigger queue_project_suggestions_on_trail after insert on public.session_trails
 for each row execute function public.prm_queue_project_suggestions();
drop trigger if exists queue_project_suggestions_on_review on public.trail_user_reviews;
create trigger queue_project_suggestions_on_review after insert on public.trail_user_reviews
 for each row execute function public.prm_queue_project_suggestions();

create or replace function public.prm_claim_project_suggestions(p_worker uuid)
returns setof public.project_decision_suggestion_jobs language plpgsql security invoker set search_path='' as $$
begin
 if p_worker is null then raise exception 'Worker ID required'; end if;
 return query with next_job as (
  select project_id from public.project_decision_suggestion_jobs
  where status='queued' or (status='processing' and heartbeat_at<now()-interval '10 minutes')
  order by created_at,project_id for update skip locked limit 1
 )
 update public.project_decision_suggestion_jobs job
 set status='processing',worker_id=p_worker,heartbeat_at=now(),error=null
 from next_job where job.project_id=next_job.project_id returning job.*;
end $$;

create or replace function public.prm_finish_project_suggestions(
 p_project uuid,p_worker uuid,p_revision integer,p_candidates jsonb,p_error text
) returns text language plpgsql security invoker set search_path='' as $$
declare job public.project_decision_suggestion_jobs; item jsonb; outcome text;
begin
 select * into job from public.project_decision_suggestion_jobs
 where project_id=p_project and status='processing' and worker_id=p_worker for update;
 if not found then return 'stopped'; end if;
 if job.revision<>p_revision then
  update public.project_decision_suggestion_jobs set status='queued',worker_id=null,heartbeat_at=null where project_id=p_project;
  return 'queued';
 end if;
 outcome:=case when p_error is null then 'complete' else 'failed' end;
 if p_error is null then
  if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates)>8
   then raise exception '변경 제안 형식이 올바르지 않아요.'; end if;
  for item in select value from jsonb_array_elements(p_candidates) loop
   insert into public.project_decision_suggestions as suggestion(project_id,from_object_id,to_object_id,type,reason)
   select p_project,a.id,b.id,item->>'type',btrim(item->>'reason')
   from public.reasoning_objects a join public.analysis_runs ar on ar.id=a.run_id
   join public.sessions sa on sa.id=ar.session_id
   cross join public.reasoning_objects b join public.analysis_runs br on br.id=b.run_id
   join public.sessions sb on sb.id=br.session_id
   where a.id=(item->>'from')::uuid and b.id=(item->>'to')::uuid and sa.project_id=p_project and sb.project_id=p_project
    and ar.status='complete' and br.status='complete' and sa.started_at>sb.started_at and sa.id<>sb.id
    and a.speaker='user' and a.type='decision' and b.speaker='user'
    and (item->>'type'='RESOLVES' and b.type='open_question' or item->>'type'='REVISES' and b.type in ('decision','hypothesis'))
   on conflict(project_id,from_object_id,to_object_id,type) do update set reason=excluded.reason
   where suggestion.status='pending';
  end loop;
 end if;
 update public.project_decision_suggestion_jobs set status=outcome,worker_id=null,heartbeat_at=null,
  completed_at=now(),error=left(p_error,1000) where project_id=p_project;
 return outcome;
end $$;

create or replace function public.prm_review_project_suggestion(
 p_project uuid,p_suggestion uuid,p_action text,p_from_trail uuid,p_to_trail uuid
) returns uuid language plpgsql security invoker set search_path='' as $$
declare suggestion public.project_decision_suggestions; saved uuid;
begin
 if p_action is null or p_action not in ('approved','dismissed') then raise exception '제안 처리 방식을 선택해 주세요.'; end if;
 select * into suggestion from public.project_decision_suggestions
 where id=p_suggestion and project_id=p_project for update;
 if not found then raise exception '프로젝트에서 해당 제안을 찾을 수 없어요.'; end if;
 if suggestion.status=p_action then return suggestion.change_id; end if;
 if suggestion.status<>'pending' then raise exception '이미 처리된 제안이에요.'; end if;
 if p_action='approved' then
  saved:=public.prm_add_project_decision_change(p_project,p_from_trail,suggestion.from_object_id,
   p_to_trail,suggestion.to_object_id,suggestion.type,suggestion.reason);
 end if;
 update public.project_decision_suggestions set status=p_action,change_id=saved,reviewed_at=now() where id=suggestion.id;
 return saved;
end $$;

revoke all on function public.prm_request_project_suggestions(uuid,boolean),public.prm_queue_project_suggestions(),
 public.prm_claim_project_suggestions(uuid),public.prm_finish_project_suggestions(uuid,uuid,integer,jsonb,text),
 public.prm_review_project_suggestion(uuid,uuid,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.prm_request_project_suggestions(uuid,boolean),public.prm_queue_project_suggestions(),
 public.prm_claim_project_suggestions(uuid),public.prm_finish_project_suggestions(uuid,uuid,integer,jsonb,text),
 public.prm_review_project_suggestion(uuid,uuid,text,uuid,uuid) to service_role;
notify pgrst, 'reload schema';
commit;
