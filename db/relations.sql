-- Apply after db/analysis.sql. The relation and its evidence are stored atomically.
begin;

create unique index if not exists reasoning_objects_run_id_lookup on public.reasoning_objects(run_id,id);

create table if not exists public.reasoning_relations (
 id uuid primary key default gen_random_uuid(),
 run_id uuid not null references public.analysis_runs(id) on delete cascade,
 from_reasoning_id uuid not null,
 to_reasoning_id uuid not null,
 relation_type text not null check(relation_type in ('SUPPORTS','CONTRADICTS','REVISES')),
 explanation text not null check(char_length(btrim(explanation)) between 1 and 500),
 origin text not null default 'manual' check(origin in ('manual','agent')),
 support_status text not null default 'unverified' check(support_status in ('unverified','supported','partial','unsupported')),
 created_at timestamptz not null default now(),
 check(from_reasoning_id <> to_reasoning_id),
 check(relation_type <> 'CONTRADICTS' or from_reasoning_id < to_reasoning_id),
 unique(run_id,id),
 unique(run_id,from_reasoning_id,to_reasoning_id,relation_type),
 foreign key(run_id,from_reasoning_id) references public.reasoning_objects(run_id,id) on delete cascade,
 foreign key(run_id,to_reasoning_id) references public.reasoning_objects(run_id,id) on delete cascade
);
create index if not exists reasoning_relations_to on public.reasoning_relations(run_id,to_reasoning_id);

create table if not exists public.relation_evidence_links (
 id uuid primary key default gen_random_uuid(),
 run_id uuid not null,
 relation_id uuid not null,
 event_id uuid not null,
 field text not null check(field in ('question','response','text','query')),
 quote text not null check(char_length(quote) between 1 and 2000 and quote ~ '[^[:space:]]'),
 start_offset integer,
 end_offset integer,
 content_hash text,
 check((start_offset is null and end_offset is null) or
       (start_offset is not null and end_offset is not null and start_offset >= 0 and end_offset > start_offset)),
 foreign key(run_id,relation_id) references public.reasoning_relations(run_id,id) on delete cascade,
 foreign key(run_id,event_id) references public.analysis_inputs(run_id,event_id) on delete cascade
);
create index if not exists relation_evidence_relation on public.relation_evidence_links(run_id,relation_id);
create index if not exists relation_evidence_event on public.relation_evidence_links(run_id,event_id);

alter table public.reasoning_relations enable row level security;
alter table public.relation_evidence_links enable row level security;
revoke all on public.reasoning_relations,public.relation_evidence_links from public,anon,authenticated;
grant select,insert,delete on public.reasoning_relations to service_role;
grant select,insert on public.relation_evidence_links to service_role;

create or replace function public.prm_add_manual_relation(
 p_run uuid,p_from uuid,p_to uuid,p_type text,p_explanation text,p_event uuid,p_field text,p_quote text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 saved public.reasoning_relations%rowtype;
 evidence public.relation_evidence_links%rowtype;
 snapshot jsonb;
 content jsonb;
 captured text;
 first_match integer;
 quote_length integer;
begin
 if not exists(select 1 from public.analysis_runs where id=p_run and status='complete') then
  raise exception '완료된 분석에서 관계를 추가할 수 있어요.';
 end if;
 if p_from is null or p_to is null or p_from=p_to then
  raise exception '서로 다른 사고 요소를 선택해 주세요.';
 end if;
 if not exists(select 1 from public.reasoning_objects where run_id=p_run and id=p_from)
    or not exists(select 1 from public.reasoning_objects where run_id=p_run and id=p_to) then
  raise exception '같은 분석에 포함된 사고 요소를 선택해 주세요.';
 end if;
 if p_type is null or p_type not in ('SUPPORTS','CONTRADICTS','REVISES') then
  raise exception '지원되는 관계 유형을 선택해 주세요.';
 end if;
 if coalesce(char_length(btrim(p_explanation)),0) not between 1 and 500 then
  raise exception '관계를 설명하는 문장을 1~500자로 입력해 주세요.';
 end if;
 if p_field is null or p_field not in ('question','response','text','query')
    or coalesce(char_length(p_quote),0) not between 1 and 2000 or p_quote !~ '[^[:space:]]' then
  raise exception '원문에서 인용할 문장을 선택해 주세요.';
 end if;
 select i.snapshot into snapshot from public.analysis_inputs i where i.run_id=p_run and i.event_id=p_event;
 content := snapshot #> '{event_contents,content_jsonb}';
 if jsonb_typeof(content)='string' and p_field='text' then captured := content #>> '{}';
 elsif jsonb_typeof(content -> p_field)='string' then captured := content ->> p_field;
 end if;
 first_match := coalesce(strpos(captured,p_quote),0);
 if first_match=0 then raise exception '선택한 분석 원문에서 해당 인용을 찾을 수 없어요.'; end if;

 -- Offsets count Unicode code points. Repeat occurrences have no unique position.
 quote_length := char_length(p_quote);
 if strpos(substr(captured,first_match+1),p_quote)>0 then first_match:=null; end if;
 if p_type='CONTRADICTS' and p_from>p_to then
  insert into public.reasoning_relations(run_id,from_reasoning_id,to_reasoning_id,relation_type,explanation)
  values(p_run,p_to,p_from,p_type,btrim(p_explanation)) returning * into saved;
 else
  insert into public.reasoning_relations(run_id,from_reasoning_id,to_reasoning_id,relation_type,explanation)
  values(p_run,p_from,p_to,p_type,btrim(p_explanation)) returning * into saved;
 end if;
 insert into public.relation_evidence_links(run_id,relation_id,event_id,field,quote,start_offset,end_offset,content_hash)
 values(p_run,saved.id,p_event,p_field,p_quote,first_match-1,first_match-1+quote_length,snapshot #>> '{event_contents,content_hash}')
 returning * into evidence;
 return to_jsonb(saved) || jsonb_build_object('relation_evidence_links',jsonb_build_array(to_jsonb(evidence)));
end $$;

revoke all on function public.prm_add_manual_relation(uuid,uuid,uuid,text,text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.prm_add_manual_relation(uuid,uuid,uuid,text,text,uuid,text,text) to service_role;
notify pgrst, 'reload schema';
commit;
