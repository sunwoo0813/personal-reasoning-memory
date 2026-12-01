import { createClient } from '@supabase/supabase-js';
export function checkDatabaseError(error) {
  if (!error) return;
  if (/^(?:TypeError:\s*)?(?:fetch failed|Failed to fetch)$/i.test(error.message)) {
    const unavailable = new Error('Supabase 데이터베이스에 연결할 수 없습니다. .env.local의 SUPABASE_URL과 프로젝트 실행 상태를 확인하세요.');
    unavailable.status = 503;
    throw unavailable;
  }
  throw new Error(error.message);
}
export function database() {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error('Supabase 연결 설정이 없습니다. .env.local을 확인하세요.');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
export function requireAppOrigin(request) {
  const host = request.headers.get('host') || '';
  const origin = request.headers.get('origin');
  const port = process.env.PRM_PORT || '3000';
  const write = !['GET','HEAD'].includes(request.method);
  const hosted = process.env.VERCEL === '1' && ['production','preview'].includes(process.env.VERCEL_ENV);
  // Hosted access is gated by Vercel Authentication. Match the exact deployment
  // host and reject cross-origin writes before opening the database connection.
  const hosts = hosted
    ? [process.env.VERCEL_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL].filter(Boolean)
    : [`localhost:${port}`, `127.0.0.1:${port}`];
  const scheme = hosted ? 'https' : 'http';
  if (!hosts.includes(host)) throw new Error('허용된 앱 주소에서 접속해 주세요.');
  if (hosted ? ((origin || write) && origin !== `https://${host}`) : (origin && !hosts.some(value => origin === `${scheme}://${value}`))) {
    throw new Error('허용되지 않은 출처입니다.');
  }
  if (write && (request.headers.get('content-type') || '').split(';')[0] !== 'application/json') throw new Error('JSON 요청이 필요합니다.');
}
