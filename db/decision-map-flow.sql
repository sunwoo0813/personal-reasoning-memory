-- Apply after db/project-decisions.sql.
begin;
create table if not exists public.project_decision_flow_links (
 id uuid primary key default gen_random_uuid(),
 project_id uuid not null references public.projects(id) on delete cascade,
 from_object_id uuid not null references public.reasoning_objects(id) on delete cascade,
 to_object_id uuid not null references public.reasoning_objects(id) on delete cascade,
 type text not null check (type in ('BRANCH','RETURNS')),
 note text not null check (char_length(btrim(note)) between 1 and 500),
 created_at timestamptz not null default now(),
 check (from_object_id <> to_object_id),
 unique (project_id, from_object_id, to_object_id, type)
);
create unique index if not exists project_decision_flow_one_branch_parent
 on public.project_decision_flow_links (project_id,to_object_id) where type='BRANCH';
create index if not exists project_decision_flow_order
 on public.project_decision_flow_links (project_id,created_at,id);
alter table public.project_decision_flow_links enable row level security;
revoke all on public.project_decision_flow_links from public,anon,authenticated;
grant select,insert,delete on public.project_decision_flow_links to service_role;
notify pgrst, 'reload schema';
commit;
