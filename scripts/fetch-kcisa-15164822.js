'use strict';
/**
 * 15164822(오픈API) 한국체육산업개발주식회사_올림픽공원 차량입출차, 공연, 날씨정보 등 연계 데이터
 *  - 문화공공데이터광장 제공 주소: https://api.kcisa.kr/openapi/API_CPM_009/request
 *  - 기존 scripts/fetch-public-data.js 는 data.go.kr 전용이라 그대로 두고, 이 API 전용으로 새로 만든 파일이다.
 *
 * 실행(사용자 PC, SST 폴더에서):
 *   1) .env 파일에 한 줄 추가:  KCISA_SERVICE_KEY=발급받은키      (.env 는 .gitignore 로 Git 에 올라가지 않음)
 *   2) node --env-file=.env scripts/fetch-kcisa-15164822.js
 *
 * 보안: 호스트 허용목록(api.kcisa.kr) + HTTPS 고정, 리다이렉트 거부, 시간·크기 제한, 키는 화면·파일·로그에 남기지 않음
 * 무결성: 응답 원문을 페이지별로 그대로 저장하고 SHA-256 을 manifest 에 기록. 값은 고치지 않는다(파싱 결과는 별도 CSV).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const BASE = 'https://api.kcisa.kr/openapi/API_CPM_009/request';
const ALLOWED_HOST = 'api.kcisa.kr';
const ROWS = 1000;
const MAX_PAGES = 50;            // 안전 상한 (샘플 기준 약 7,800건)
const MAX_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const PAGE_GAP_MS = 6_000;       // 제공기관 제한: 5초에 1회 (HTTP 429 응답 메시지로 확인) → 6초 간격
const RETRY_429 = [10_000, 20_000, 40_000];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, '_work', 'raw', 'kcisa_15164822');
const FIELDS = ['TITLE', 'URL', 'LOCAL_ID', 'ISSUED_DATE', 'DESCRIPTION', 'COLLECTED_DATE', 'REG_DT'];

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const redact = (s, key) => (key ? String(s).split(key).join('REDACTED').split(encodeURIComponent(key)).join('REDACTED') : String(s));

/** JSON 응답에서 레코드 배열 찾기 (구조가 바뀌어도 FIELDS 를 가진 객체 배열을 찾아냄) */
function findItemsJson(node) {
  if (Array.isArray(node)) {
    if (node.length && node.every((x) => x && typeof x === 'object' && ('LOCAL_ID' in x || 'TITLE' in x))) return node;
    for (const x of node) { const r = findItemsJson(x); if (r) return r; }
  } else if (node && typeof node === 'object') {
    if ('LOCAL_ID' in node && 'DESCRIPTION' in node) return [node];
    for (const v of Object.values(node)) { const r = findItemsJson(v); if (r) return r; }
  }
  return null;
}
function findJson(node, key) {
  if (node && typeof node === 'object') {
    if (key in node && typeof node[key] !== 'object') return node[key];
    for (const v of Object.values(node)) { const r = findJson(v, key); if (r !== undefined) return r; }
  }
  return undefined;
}
/** XML 응답 파서(의존성 없이 필요한 태그만) */
const unxml = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
function parseXml(text) {
  const items = [...text.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
    const o = {};
    for (const f of FIELDS) { const v = new RegExp(`<${f}>([\\s\\S]*?)</${f}>`).exec(m[1]); o[f] = v ? unxml(v[1]) : ''; }
    return o;
  });
  const tag = (t) => { const m = new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(text); return m ? unxml(m[1]) : undefined; };
  return { items, resultCode: tag('resultCode'), resultMsg: tag('resultMsg'), totalCount: tag('totalCount') };
}
function parseBody(text) {
  const t = text.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    const j = JSON.parse(t);
    return { items: findItemsJson(j) || [], resultCode: findJson(j, 'resultCode'), resultMsg: findJson(j, 'resultMsg'), totalCount: findJson(j, 'totalCount') };
  }
  return parseXml(t);
}

async function getPage(key, pageNo) {
  const u = new URL(BASE);
  u.searchParams.set('serviceKey', key);
  u.searchParams.set('numOfRows', String(ROWS));
  u.searchParams.set('pageNo', String(pageNo));
  if (u.protocol !== 'https:' || u.hostname !== ALLOWED_HOST) throw new Error('host not allowed');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(u, { headers: { Accept: 'application/json' }, redirect: 'error', signal: ctrl.signal });
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('response too large');
    return { status: res.status, contentType: res.headers.get('content-type') || '', buf };
  } finally { clearTimeout(timer); }
}

const csvCell = (v) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

(async () => {
  const key = (process.env.KCISA_SERVICE_KEY || '').trim();
  if (!key) {
    console.error('KCISA_SERVICE_KEY 가 없습니다. SST 폴더의 .env 에 KCISA_SERVICE_KEY=발급키 를 넣고\n  node --env-file=.env scripts/fetch-kcisa-15164822.js\n로 실행하세요.');
    process.exit(2);
  }
  fs.mkdirSync(OUT, { recursive: true });
  const manifest = { dataset: '15164822(오픈API) 한국체육산업개발주식회사_올림픽공원 차량입출차, 공연, 날씨정보 등 연계 데이터', endpoint: BASE, fetchedAt: new Date().toISOString(), pages: [] };
  const all = [];
  let total = null;
  try {
    for (let p = 1; p <= MAX_PAGES; p++) {
      if (p > 1) await sleep(PAGE_GAP_MS);
      let r = await getPage(key, p);
      for (const wait of RETRY_429) {
        if (r.status !== 429) break;
        console.log(`page ${p}: 호출 제한(429) — ${wait / 1000}초 후 재시도`);
        await sleep(wait);
        r = await getPage(key, p);
      }
      const text = r.buf.toString('utf8');
      if (text.includes(key)) throw new Error('response echoes key; not saved');
      const ext = /json/i.test(r.contentType) || /^\s*[{[]/.test(text) ? 'json' : 'xml';
      const file = `page_${String(p).padStart(3, '0')}.${ext}`;
      fs.writeFileSync(path.join(OUT, file), r.buf);
      const parsed = parseBody(text);
      manifest.pages.push({ pageNo: p, file, httpStatus: r.status, bytes: r.buf.length, sha256: sha256(r.buf), resultCode: parsed.resultCode ?? null, items: parsed.items.length });
      console.log(`page ${p}: HTTP ${r.status}, ${parsed.items.length}건, resultCode=${parsed.resultCode ?? '-'}`);
      if (r.status !== 200 || (parsed.resultCode && !['0000', '00'].includes(String(parsed.resultCode)))) {
        console.error(`중단: ${parsed.resultMsg || 'HTTP ' + r.status}`);
        break;
      }
      if (total === null && parsed.totalCount !== undefined) total = Number(parsed.totalCount);
      all.push(...parsed.items);
      if (parsed.items.length < ROWS || (total !== null && all.length >= total)) break;
    }
  } catch (e) {
    console.error('수집 실패:', redact(e.message, key));
  }
  manifest.totalCountReported = total;
  manifest.itemsCollected = all.length;
  fs.writeFileSync(path.join(OUT, 'MANIFEST.json'), JSON.stringify(manifest, null, 2));
  if (all.length) {
    const csv = [FIELDS.join(',')].concat(all.map((o) => FIELDS.map((f) => csvCell(o[f])).join(','))).join('\n') + '\n';
    fs.writeFileSync(path.join(OUT, 'records.csv'), csv);
    manifest.recordsCsvSha256 = sha256(csv);
    fs.writeFileSync(path.join(OUT, 'MANIFEST.json'), JSON.stringify(manifest, null, 2));
  }
  console.log(`\n완료: ${all.length}건 (보고된 전체 ${total ?? '알수없음'}건) → _work/raw/kcisa_15164822/`);
  console.log('키는 어떤 파일에도 저장하지 않았습니다. 이 폴더 경로만 Claude 에게 알려 주세요.');
})();
