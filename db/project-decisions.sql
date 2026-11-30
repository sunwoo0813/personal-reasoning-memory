-- Apply after db/session-trail.sql.
begin;
create table if not exists public.project_decision_changes (
 id uuid primary key default gen_random_uuid(),
 project_id uuid not null references public.projects(id) on delete cascade,
 from_trail_id uuid not null references public.session_trails(id) on delete cascade,
 from_object_id uuid not null references public.reasoning_objects(id) on delete cascade,
 to_trail_id uuid not null references public.session_trails(id) on delete cascade,
 to_object_id uuid not null references public.reasoning_objects(id) on delete cascade,
 type text not null check(type in ('REVISES','RESOLVES')),
 note text not null check(char_length(btrim(note)) between 1 and 500),
 created_at timestamptz not null default now(),
 check(from_trail_id<>to_trail_id and from_object_id<>to_object_id),
 unique(project_id,to_trail_id,to_object_id,type)
);
create index if not exists project_decision_changes_recent on public.project_decision_changes(project_id,created_at,id);
alter table public.project_decision_changes enable row level security;
revoke all on public.project_decision_changes from public,anon,authenticated;
grant select,insert,delete on public.project_decision_changes to service_role;

-- Keep the most recent Trail with a review of a relevant object. A newly generated,
-- unreviewed Trail does not invalidate the last explicit project judgement.
create or replace function public.prm_project_decision_inputs(p_project uuid)
returns table(session_id uuid,started_at timestamptz,trail_id uuid,run_id uuid,content jsonb,reviews jsonb,positions jsonb)
language sql stable security invoker set search_path='' as $$
 select s.id,s.started_at,t.id,coalesce(t.run_id,a.id),
  coalesce(t.content,jsonb_build_object('episodes',coalesce(fallback.episodes,'[]'::jsonb),'items',coalesce(fallback.items,'[]'::jsonb))),
  coalesce(rv.entries,'[]'::jsonb),coalesce(pos.items,'{}'::jsonb)
 from public.sessions s
 left join lateral (
  select st.* from public.session_trails st join public.analysis_runs ar on ar.id=st.run_id
  where ar.session_id=s.id and ar.status='complete' and exists(
   select 1 from public.trail_user_reviews ur join public.reasoning_objects o on o.id=ur.target_id and o.run_id=ar.id
   where ur.trail_id=st.id and ur.target_kind='object' and o.type in ('hypothesis','decision','open_question')
  ) order by st.created_at desc, st.id desc limit 1
 ) t on true
 left join lateral (
  select ar.id from public.analysis_runs ar where ar.session_id=s.id and ar.status='complete'
  order by ar.created_at desc,ar.id desc limit 1
 ) a on t.id is null
 left join lateral (
  select (select jsonb_agg(jsonb_build_object('id',e.id,'sequence',e.sequence,'title',e.title) order by e.sequence)
    from public.episodes e where e.run_id=a.id) as episodes,
   (select jsonb_agg(jsonb_build_object('id',o.id,'episode',o.episode_id,'kind','object','type',o.type,'speaker',o.speaker,
    'text',o.text,'sources',refs.items) order by o.id) from public.reasoning_objects o
    join lateral(select jsonb_agg(jsonb_build_object('event_id',l.event_id,'field',l.field,'quote',l.quote)
      order by ai.position,l.id) as items from public.object_evidence_links l
      join public.analysis_inputs ai on ai.run_id=l.run_id and ai.event_id=l.event_id where l.object_id=o.id and l.field='question') refs
     on refs.items is not null
    where o.run_id=a.id and o.speaker='user' and o.type in ('question','hypothesis','decision','open_question')) as items
 ) fallback on t.id is null
 left join lateral (
  select jsonb_agg(to_jsonb(last_review)) as entries from (
   select distinct on (u.target_kind,u.target_id) u.target_kind,u.target_id,u.action,u.note
   from public.trail_user_reviews u where u.trail_id=t.id
   order by u.target_kind,u.target_id,u.created_at desc,u.id desc
  ) last_review
 ) rv on true
 left join lateral (
  select jsonb_object_agg(x.id,x.position) as items from (
   select l.object_id as id,min(i.position) as position from public.object_evidence_links l
   join public.analysis_inputs i on i.run_id=l.run_id and i.event_id=l.event_id
   where l.run_id=coalesce(t.run_id,a.id) group by l.object_id
  ) x
 ) pos on true
 where s.project_id=p_project and s.recording_status='closed' and s.sync_status='synced'
 order by s.started_at,s.id
$$;

create or replace function public.prm_add_project_decision_change(
 p_project uuid,p_from_trail uuid,p_from_object uuid,p_to_trail uuid,p_to_object uuid,p_type text,p_note text
) returns uuid language plpgsql security invoker set search_path='' as $$
declare old_session public.sessions%rowtype; new_session public.sessions%rowtype; result uuid; reason text:=btrim(p_note);
begin
 if p_type is null or p_type not in ('REVISES','RESOLVES') or coalesce(char_length(reason),0) not between 1 and 500 or reason !~ '[^[:space:]]' then
  raise exception '변경 종류와 사후 설명을 입력해 주세요.';
 end if;
 select s.* into new_session from public.sessions s join public.analysis_runs r on r.session_id=s.id
  join public.session_trails t on t.run_id=r.id
  join public.reasoning_objects o on o.run_id=r.id and o.id=p_from_object and o.type='decision' and o.speaker='user'
  where t.id=p_from_trail and s.project_id=p_project and r.status='complete'
   and s.recording_status='closed' and s.sync_status='synced'
   and exists(select 1 from public.object_evidence_links l where l.run_id=r.id and l.object_id=o.id and l.field='question')
   and exists(select 1 from jsonb_array_elements(t.content->'items') x where x->>'kind'='object' and x->>'id'=o.id::text)
   and (select u.action from public.trail_user_reviews u where u.trail_id=t.id and u.target_id=o.id and u.target_kind='object'
        order by u.created_at desc,u.id desc limit 1) in ('accepted','corrected');
 select s.* into old_session from public.sessions s join public.analysis_runs r on r.session_id=s.id
  join public.session_trails t on t.run_id=r.id
  join public.reasoning_objects o on o.run_id=r.id and o.id=p_to_object and o.speaker='user'
  where t.id=p_to_trail and s.project_id=p_project and r.status='complete'
   and s.recording_status='closed' and s.sync_status='synced'
   and (p_type='REVISES' and o.type in ('hypothesis','decision') or p_type='RESOLVES' and o.type='open_question')
   and exists(select 1 from public.object_evidence_links l where l.run_id=r.id and l.object_id=o.id and l.field='question')
   and exists(select 1 from jsonb_array_elements(t.content->'items') x where x->>'kind'='object' and x->>'id'=o.id::text)
   and (select u.action from public.trail_user_reviews u where u.trail_id=t.id and u.target_id=o.id and u.target_kind='object'
        order by u.created_at desc,u.id desc limit 1) in ('accepted','corrected');
 if old_session.id is null or new_session.id is null or old_session.id=new_session.id or old_session.started_at>=new_session.started_at then
  raise exception '같은 프로젝트에서 검토한 이전 기록과 이후 결정을 선택해 주세요.';
 end if;
 insert into public.project_decision_changes(project_id,from_trail_id,from_object_id,to_trail_id,to_object_id,type,note)
 values(p_project,p_from_trail,p_from_object,p_to_trail,p_to_object,p_type,reason) returning id into result;
 return result;
end $$;

revoke all on function public.prm_project_decision_inputs(uuid),public.prm_add_project_decision_change(uuid,uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.prm_project_decision_inputs(uuid),public.prm_add_project_decision_change(uuid,uuid,uuid,uuid,uuid,text,text) to service_role;
notify pgrst, 'reload schema';
commit;
