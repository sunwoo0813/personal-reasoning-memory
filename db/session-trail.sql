-- Apply after db/relation-verification.sql.
begin;

create table if not exists public.session_trails (
 id uuid primary key default gen_random_uuid(),
 run_id uuid not null references public.analysis_runs(id) on delete cascade,
 version text not null,
 content jsonb not null check(jsonb_typeof(content)='object' and jsonb_typeof(content->'items')='array'),
 created_at timestamptz not null default now(),
 unique(run_id,id)
);
create index if not exists session_trails_run on public.session_trails(run_id,created_at desc,id);

create table if not exists public.analysis_trail_jobs (
 run_id uuid primary key references public.analysis_runs(id) on delete cascade,
 status text not null default 'queued' check(status in ('queued','processing','complete','failed')),
 checkpoint jsonb, usage jsonb not null default '{}'::jsonb,
 error text, worker_id uuid, heartbeat_at timestamptz,
 created_at timestamptz not null default now(), completed_at timestamptz
);
create index if not exists trail_jobs_pending on public.analysis_trail_jobs(created_at) where status in ('queued','processing');

create table if not exists public.trail_user_reviews (
 id uuid primary key default gen_random_uuid(),
 run_id uuid not null,
 trail_id uuid not null,
 request_id uuid not null,
 target_kind text not null check(target_kind in ('object','relation','gap')),
 target_id uuid not null,
 action text not null check(action in ('accepted','corrected','rejected','deferred')),
 note text not null default '' check(char_length(note)<=1000),
 created_at timestamptz not null default now(),
 check(action<>'corrected' or note ~ '[^[:space:]]'),
 foreign key(run_id,trail_id) references public.session_trails(run_id,id) on delete cascade,
 unique(trail_id,request_id)
);
create index if not exists trail_user_reviews_version on public.trail_user_reviews(trail_id,created_at,id);

alter table public.session_trails enable row level security;
alter table public.analysis_trail_jobs enable row level security;
alter table public.trail_user_reviews enable row level security;
revoke all on public.session_trails,public.analysis_trail_jobs,public.trail_user_reviews from public,anon,authenticated;
grant select,insert on public.session_trails,public.trail_user_reviews to service_role;
grant select,insert,update on public.analysis_trail_jobs to service_role;

create or replace function public.prm_queue_completed_trail()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.status='complete' and old.status is distinct from 'complete' then
  insert into public.analysis_trail_jobs(run_id) values(new.run_id)
   on conflict(run_id) do update set status='queued',checkpoint=null,error=null,worker_id=null,heartbeat_at=null,
    created_at=now(),completed_at=null;
 end if;
 return new;
end $$;
drop trigger if exists queue_completed_trail on public.analysis_verification_jobs;
create trigger queue_completed_trail after update of status on public.analysis_verification_jobs
 for each row execute function public.prm_queue_completed_trail();

create or replace function public.prm_request_trail(p_run uuid)
returns text language plpgsql security invoker set search_path='' as $$
begin
 perform 1 from public.analysis_verification_jobs where run_id=p_run and status='complete' for share;
 if not found then raise exception '관계 근거 검증을 완료한 뒤 Trail을 만들 수 있어요.'; end if;
 insert into public.analysis_trail_jobs(run_id) values(p_run) on conflict do nothing;
 update public.analysis_trail_jobs set status='queued',error=null,worker_id=null,heartbeat_at=null,completed_at=null
  where run_id=p_run and status='failed';
 return (select status from public.analysis_trail_jobs where run_id=p_run);
end $$;

create or replace function public.prm_claim_trail(p_worker uuid)
returns setof public.analysis_trail_jobs language plpgsql security invoker set search_path='' as $$
declare rid uuid;
begin
 if p_worker is null then raise exception 'Worker ID required'; end if;
 select run_id into rid from public.analysis_trail_jobs
  where status='queued' or (status='processing' and heartbeat_at<now()-interval '10 minutes')
  order by created_at,run_id for update skip locked limit 1;
 if rid is null then return; end if;
 update public.analysis_trail_jobs set status='processing',worker_id=p_worker,heartbeat_at=now(),error=null where run_id=rid;
 return query select * from public.analysis_trail_jobs where run_id=rid;
end $$;

create or replace function public.prm_finish_trail(p_run uuid,p_worker uuid,p_verified_at timestamptz,p_version text,p_content jsonb)
returns uuid language plpgsql security invoker set search_path='' as $$
declare result uuid;
begin
 perform 1 from public.analysis_verification_jobs where run_id=p_run and completed_at=p_verified_at and status='complete' for share;
 if not found then raise exception '근거 검증이 갱신됐어요. 새 Trail이 준비될 때까지 기다려 주세요.'; end if;
 perform 1 from public.analysis_trail_jobs where run_id=p_run and status='processing' and worker_id=p_worker for update;
 if not found then raise exception 'Trail 작업의 실행 권한이 변경됐어요.'; end if;
 if p_version<>'session-trail-v1' or jsonb_typeof(p_content->'items') is distinct from 'array'
    or jsonb_typeof(p_content->'episodes') is distinct from 'array' or jsonb_typeof(p_content->'overview') is distinct from 'array' then
  raise exception 'Trail 결과 형식이 올바르지 않아요.';
 end if;
 insert into public.session_trails(run_id,version,content) values(p_run,p_version,p_content) returning id into result;
 update public.analysis_trail_jobs set status='complete',completed_at=now(),heartbeat_at=now(),error=null where run_id=p_run;
 return result;
end $$;

create or replace function public.prm_review_trail_item(p_run uuid,p_trail uuid,p_request uuid,p_kind text,p_target uuid,p_action text,p_note text)
returns public.trail_user_reviews language plpgsql security invoker set search_path='' as $$
declare entry public.trail_user_reviews; snapshot jsonb; detail text:=btrim(coalesce(p_note,''));
begin
 select content into snapshot from public.session_trails where id=p_trail and run_id=p_run;
 if not found or p_kind is null or p_target is null or not exists(
  select 1 from jsonb_array_elements(snapshot->'items') item where item->>'kind'=p_kind and item->>'id'=p_target::text
 ) then raise exception '해당 Trail에서 검토할 항목을 찾을 수 없어요.'; end if;
 if p_action is null or p_action not in ('accepted','corrected','rejected','deferred')
    or char_length(detail)>1000 or (p_action='corrected' and detail !~ '[^[:space:]]') then
  raise exception '보완 내용을 입력하거나 검토 상태를 다시 선택해 주세요.';
 end if;
 insert into public.trail_user_reviews(run_id,trail_id,request_id,target_kind,target_id,action,note)
 values(p_run,p_trail,p_request,p_kind,p_target,p_action,detail)
 on conflict(trail_id,request_id) do nothing returning * into entry;
 if not found then
  select * into entry from public.trail_user_reviews where trail_id=p_trail and request_id=p_request;
  if (entry.target_kind,entry.target_id,entry.action,entry.note) is distinct from (p_kind,p_target,p_action,detail) then
   raise exception '같은 검토 요청으로 다른 내용을 저장할 수 없어요.';
  end if;
 end if;
 return entry;
end $$;

revoke all on function public.prm_queue_completed_trail(),public.prm_request_trail(uuid),public.prm_claim_trail(uuid),public.prm_finish_trail(uuid,uuid,timestamptz,text,jsonb),public.prm_review_trail_item(uuid,uuid,uuid,text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.prm_queue_completed_trail(),public.prm_request_trail(uuid),public.prm_claim_trail(uuid),public.prm_finish_trail(uuid,uuid,timestamptz,text,jsonb),public.prm_review_trail_item(uuid,uuid,uuid,text,uuid,text,text) to service_role;
notify pgrst, 'reload schema';
commit;
