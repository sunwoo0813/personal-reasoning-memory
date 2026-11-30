-- Two synthetic, pre-analyzed sessions for the capstone demo. Requires analysis.sql and summary.sql.
-- Reapplying while the demo project already exists leaves its sessions untouched.
do $$
declare
 demo constant uuid := 'dbb60201-0000-4000-8000-000000000001';
 device constant uuid := 'dbb60201-0000-4000-8000-000000000002';
 worker constant uuid := 'dbb60201-0000-4000-8000-000000000003';
 sid uuid; rid uuid; eid uuid; client_id uuid; item jsonb; objects jsonb;
 decision_ids uuid[]; question_ids uuid[]; happened timestamptz;
 i integer;
begin
 insert into public.projects (id, title, objective)
 values (demo, '[시연 예시] 캠퍼스 혼잡도 지도', '학생들이 강의 사이에 빈 자리를 더 쉽게 찾게 한다.')
 on conflict (id) do nothing;
 if not found then return; end if;

 for i in 1..2 loop
  happened := now() - make_interval(days => 3 - i);
  item := case i
   when 1 then '{"title":"실시간 혼잡도 확인","type":"hypothesis","judgment":"처음에는 학생이 직접 혼잡도를 입력하는 지도를 고려했다.","question_quote":"학생들이 직접 혼잡도를 입력하면 설치 없이 시작할 수 있을 것 같아.","answer":"제보가 적은 시간에도 정보가 충분한지 검토해 보세요."}'::jsonb
   else '{"title":"첫 버전에서 보여줄 정보","type":"decision","judgment":"첫 버전은 시간대별 예상 혼잡도를 보여주기로 했다.","question_quote":"실시간 제보는 참여가 적으면 정보가 비어. 첫 버전은 시간대별 예상 혼잡도를 보여주자.","answer":"우선 도서관 한 곳에서 예측과 실제 관찰이 얼마나 일치하는지 비교할 수 있습니다."}'::jsonb
  end;
  insert into public.sessions (project_id, device_id, started_at) values (demo, device, happened) returning id into sid;
  client_id := gen_random_uuid();
  perform public.prm_store_event(sid, jsonb_build_object(
   'device_id', device, 'client_event_id', client_id, 'client_seq', 1,
   'event_type', 'llm_exchange', 'started_at', happened, 'ended_at', happened + interval '1 minute',
   'source', 'chatgpt', 'capture_status', 'complete', 'metadata', jsonb_build_object('completion_observed', true),
   'content', jsonb_build_object('question', (item->>'question_quote') ||
    case when i=2 then E'\n예상치가 실제 혼잡도와 얼마나 맞는지는 아직 확인하지 못했어.' else '' end, 'response', item->>'answer')
  ));
  update public.sessions set recording_status='closing' where id=sid;
  if not public.prm_close_session(sid, array[client_id], 1) then raise exception 'Demo session did not close'; end if;
  update public.sessions set ended_at=happened + interval '2 minutes' where id=sid;
  select id into eid from public.events where session_id=sid;
  rid := public.prm_create_analysis_run(sid, 'synthetic-demo');
  update public.analysis_runs set status='processing', worker_id=worker, started_at=happened where id=rid;

  objects := jsonb_build_array(jsonb_build_object(
   'type', item->>'type', 'speaker', 'user', 'text', item->>'judgment',
   'evidence', jsonb_build_array(jsonb_build_object('event_id', eid, 'field', 'question', 'quote', item->>'question_quote'))
  ));
  if i=2 then
   objects := objects || jsonb_build_array(jsonb_build_object(
    'type', 'open_question', 'speaker', 'user', 'text', '예상치가 실제 혼잡도와 얼마나 일치하는가?',
    'evidence', jsonb_build_array(jsonb_build_object('event_id', eid, 'field', 'question',
     'quote', '예상치가 실제 혼잡도와 얼마나 맞는지는 아직 확인하지 못했어.'))
   ));
  end if;
  perform public.prm_finish_analysis_run(rid, worker, jsonb_build_object(
   'pipeline_version', 'extraction-v1',
   'episodes', jsonb_build_array(jsonb_build_object('title', item->>'title',
    'goal', '캠퍼스 혼잡도를 알려줄 첫 버전 설계', 'boundary_reason', '이 세션은 한 가지 조사 목적에 집중했다.',
    'event_ids', jsonb_build_array(eid), 'objects', objects))
  ));
  select array_agg(id) filter (where type in ('hypothesis','decision')),
         array_agg(id) filter (where type='open_question')
  into decision_ids, question_ids from public.reasoning_objects where run_id=rid;
  update public.analysis_summary_jobs set status='complete', completed_at=now(), result=jsonb_build_object(
   'overview', jsonb_build_array(jsonb_build_object('text', item->>'judgment', 'object_ids', decision_ids)),
   'topics', jsonb_build_array(jsonb_build_object('text', item->>'title', 'object_ids', decision_ids)),
   'decisions', case when i=2 then jsonb_build_array(jsonb_build_object('text', item->>'judgment', 'object_ids', decision_ids)) else '[]'::jsonb end,
   'open_questions', case when i=2 then jsonb_build_array(jsonb_build_object('text', '예상치가 실제 혼잡도와 얼마나 일치하는가?', 'object_ids', question_ids)) else '[]'::jsonb end,
   'suggestions', case when i=2 then jsonb_build_array(jsonb_build_object('text', '도서관 한 곳에서 시간대별 예상치와 실제 관찰을 비교해 보세요.', 'object_ids', question_ids)) else '[]'::jsonb end
  ) where run_id=rid;
 end loop;
end $$;
