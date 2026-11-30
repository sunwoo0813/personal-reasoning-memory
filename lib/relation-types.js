export const relationLabels = {
 SUPPORTS: '뒷받침함',
 CONTRADICTS: '반박함',
 REVISES: '대체함'
};
export const relationFieldLabels = {question:'내 질문', response:'AI 답변', text:'웹 본문·기록', query:'검색어'};

export function relationSourceFields(snapshot) {
 const content = snapshot?.event_contents?.content_jsonb;
 if (typeof content === 'string') return content.trim() ? [['text',content]] : [];
 return Object.keys(relationFieldLabels).flatMap(field =>
  typeof content?.[field] === 'string' && content[field].trim() ? [[field,content[field]]] : []);
}

// A browser textarea displays CRLF as LF. Keep the original stored line endings in a quote.
export function exactRelationQuote(source, quote) {
 if (!quote.trim()) return '';
 if (source.includes(quote)) return quote;
 if (!quote.includes('\n') || !source.includes('\r')) return '';
 const pattern = quote.split('\n').map(line => line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(?:\r\n|\r|\n)');
 return source.match(new RegExp(pattern))?.[0]||'';
}

export const supportLabels={unverified:'검증 대기',supported:'근거 지지',partial:'부분 지지',unsupported:'근거 부족'};
export const gapLabels={
 MISSING_EVIDENCE:'근거 부족',
 MISSING_RATIONALE:'판단 이유 미확인',
 UNEXPLAINED_CHANGE:'변경 이유 미확인',
 UNRESOLVED_CONTRADICTION:'해소되지 않은 충돌',
 MISSING_DEPENDENCY:'전제 확인 필요'
};
