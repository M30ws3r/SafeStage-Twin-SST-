// SafeStage Twin UI. 보안 원칙: innerHTML 미사용(textContent 만), 토큰은 메모리에만 보관(localStorage 미사용)
import { TwinView } from './view3d.js';

const $ = (id) => document.getElementById(id);
const state = { role: null, csrf: null, events: [], analysis: null, scenario: 'baseline', playing: false, frame: 0 };
const view = new TwinView($('view3d'));
const VENUE = 'kspo-dome';

async function api(path, { method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && state.csrf) headers['X-CSRF-Token'] = state.csrf;
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), { status: res.status, data });
  return data;
}

function el(tag, text, cls) { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; }
function fill(listId, items) { const ul = $(listId); ul.replaceChildren(...items.map((t) => (t instanceof Node ? t : el('li', t)))); }
const fmtMin = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

/* ---------- 공개 안내 ---------- */
async function loadPublic() {
  const body = $('publicBody');
  try {
    const d = await api(`/api/public/venues/${VENUE}/advisory`);
    body.replaceChildren();
    if (!d.available) { body.append(el('p', d.message, 'muted'), el('p', d.officialNotice, 'disclaimer')); return; }
    body.append(el('p', `${d.event.title} · 종료 ${d.event.endsAt.replace('T', ' ')}`, 'strong'));
    const zones = el('div', undefined, 'zones');
    for (const z of d.zones) {
      const lv = z.level === '원활' ? 'l0' : z.level === '혼잡' ? 'l1' : 'l2';
      const box = el('div', undefined, `zone ${lv}`); box.append(el('b', z.zone), el('span', z.level)); zones.append(box);
    }
    body.append(zones);
    const ul = el('ul', undefined, 'list'); d.advice.forEach((a) => ul.append(el('li', a))); body.append(ul);
    body.append(el('p', `${d.officialNotice} (분석 시각 ${d.basedOn.analyzedAt.slice(0, 16).replace('T', ' ')} UTC)`, 'disclaimer'));
  } catch {
    body.replaceChildren(el('p', '안내 정보를 불러오지 못했습니다. 현장 안내와 공식 재난안전 안내를 따르십시오.', 'err'));
  }
}

/* ---------- 인증 ---------- */
async function refreshMe() {
  try {
    const me = await api('/api/auth/me');
    state.role = me.user.role; state.csrf = me.csrfToken;
  } catch { state.role = null; state.csrf = null; }
  const names = { operator: '행사 운영자', safety_officer: '안전관리 담당자', admin: '시스템 관리자', citizen: '시민' };
  $('roleBadge').textContent = state.role ? names[state.role] : '시민(공개)';
  $('btnLogin').hidden = Boolean(state.role); $('btnLogout').hidden = !state.role;
  $('opCard').hidden = !['operator', 'safety_officer', 'admin'].includes(state.role);
  $('officerCard').hidden = !['safety_officer', 'admin'].includes(state.role);
  $('adminCard').hidden = state.role !== 'admin';
  const model = await api(`/api/public/venues/${VENUE}/model`);
  if (!view.model) view.setModel(model);
  if (state.role && state.role !== 'citizen') await loadEvents();
  if (['safety_officer', 'admin'].includes(state.role)) await loadQuarantine();
}

$('btnLogin').addEventListener('click', () => { $('loginErr').hidden = true; $('loginDlg').showModal(); });
$('btnDoLogin').addEventListener('click', async () => {
  const f = new FormData($('loginForm'));
  const body = { email: String(f.get('email') || ''), password: String(f.get('password') || '') };
  const otp = String(f.get('otp') || ''); if (otp) body.otp = otp;
  try {
    const r = await api('/api/auth/login', { method: 'POST', body });
    state.csrf = r.csrfToken; $('loginForm').reset(); $('loginDlg').close(); location.reload();
  } catch { $('loginErr').hidden = false; }
});
$('btnLogout').addEventListener('click', async () => { try { await api('/api/auth/logout', { method: 'POST', body: {} }); } finally { location.reload(); } });

/* ---------- 행사·분석 ---------- */
async function loadEvents() {
  const { events } = await api('/api/events');
  state.events = events;
  const sel = $('eventSelect');
  sel.replaceChildren(...events.map((e) => { const o = el('option', `${e.title} (${e.startsAt.replace('T', ' ')})`); o.value = String(e.id); return o; }));
  if (events.length) await loadLatestAnalysis(events[0].id);
}
$('eventSelect').addEventListener('change', (e) => loadLatestAnalysis(Number(e.target.value)));

async function loadLatestAnalysis(eventId) {
  const d = await api(`/api/events/${eventId}`);
  if (d.analyses.length) renderAnalysis(await api(`/api/events/${eventId}/analyses/${d.analyses[0].id}`));
  else $('resultBox').hidden = true;
}

$('btnAnalyze').addEventListener('click', async () => {
  const id = Number($('eventSelect').value); if (!id) return;
  $('btnAnalyze').disabled = true; $('busy').hidden = false;
  try { renderAnalysis(await api(`/api/events/${id}/analyze`, { method: 'POST', body: {} })); }
  catch (e) { alert(e.status === 429 ? '요청이 많습니다. 잠시 후 다시 시도하세요.' : '분석을 실행하지 못했습니다.'); }
  finally { $('btnAnalyze').disabled = false; $('busy').hidden = true; }
});

function kpi(box, title, b) {
  const dl = el('dl');
  const rows = [['최대밀도 P95', `${b.summary.maxDensityP95} 인/㎡`], ['임계노출 P95', `${b.summary.exposurePersonSecP95.toLocaleString()} 인·초`],
    ['퇴장완료 P95', `${b.summary.venueClearMinP95} 분`], ['외부해산 P95', `${b.summary.allClearMinP95} 분`]];
  for (const [k, v] of rows) dl.append(el('dt', k), el('dd', v));
  box.replaceChildren(el('div', title, 'muted'), el('div', b.levelKo, `lv ${b.level}`), dl);
}

function renderAnalysis(a) {
  state.analysis = a;
  $('resultBox').hidden = false;
  kpi($('kpiBase'), '현재 계획', a.baseline);
  kpi($('kpiImp'), '개선안', a.improved || a.baseline);
  fill('bottlenecks', a.baseline.bottlenecks.map((b) => `${b.label} — 최대 ${b.maxDensityP95}인/㎡ (LOS ${b.losP95})`));
  fill('steps', a.steps.length ? a.steps.map((s) => `${s.label} · 필요 인력 ${s.staffNeeded}명 · 최대밀도 ${s.before.maxDensityP95}→${s.after.maxDensityP95}`) : ['3% 이상 개선되는 조치 없음 (현 계획 유지 기준)']);
  $('explainSrc').textContent = a.explanation.source === 'template' ? '결정적 템플릿(AI 비활성)' : 'AI 설명(검증 통과)';
  $('explainHead').textContent = a.explanation.headline;
  fill('explainList', a.explanation.bullets);
  const flags = [...a.baseline.flags.map((f) => f.ko), `관객 수 근거: ${a.demand.source} (${a.demand.attendance.toLocaleString()}명)`, `상태: ${a.baseline.statusKo}`, a.approved ? '승인됨(공개 안내 반영)' : '미승인(공개 안내 미반영)'];
  fill('flags', flags);
  $('disclaimer').textContent = a.disclaimer;
  if (a.detail) {
    const rows = [...a.detail.baselineLinks].filter((l) => !l.closed).sort((x, y) => y.maxDensityP95 - x.maxDensityP95).slice(0, 8);
    $('detailRows').replaceChildren(...rows.map((l) => { const tr = el('tr'); tr.append(el('td', l.label), el('td', String(l.maxDensityP95)), el('td', l.losP95), el('td', String(l.secondsCriticalP95))); return tr; }));
  }
  $('playbar').hidden = false; $('chart').hidden = false;
  setScenario('baseline');
}

function setScenario(s) {
  const a = state.analysis; if (!a) return;
  state.scenario = s === 'improved' && a.playback.improved ? 'improved' : 'baseline';
  $('btnBase').classList.toggle('on', state.scenario === 'baseline');
  $('btnImp').classList.toggle('on', state.scenario === 'improved');
  view.setPlayback(a.playback[state.scenario]);
  $('timeline').max = String(Math.max(0, view.frames - 1));
  state.frame = 0; $('timeline').value = '0'; tick(0);
  drawChart();
}
$('btnBase').addEventListener('click', () => setScenario('baseline'));
$('btnImp').addEventListener('click', () => setScenario('improved'));
$('timeline').addEventListener('input', (e) => tick(Number(e.target.value)));
$('btnPlay').addEventListener('click', () => { state.playing = !state.playing; $('btnPlay').textContent = state.playing ? '❚❚ 정지' : '▶ 재생'; });
setInterval(() => { if (state.playing && view.pb) { const n = (state.frame + 1) % view.frames; $('timeline').value = String(n); tick(n); } }, 120);

function tick(k) {
  state.frame = k; view.setFrame(k);
  const pb = state.analysis?.playback[state.scenario];
  $('clock').textContent = fmtMin(k * (pb?.sampleEveryS || 10));
  drawChart();
}

/* ---------- 내부 잔류 인원 그래프 ---------- */
const INSIDE = /^(vom|ring|gate_)/;
function insideSeries(pb) {
  if (!pb) return [];
  const ids = Object.keys(pb.series).filter((id) => INSIDE.test(id));
  const n = Math.max(...ids.map((id) => pb.series[id].length));
  return Array.from({ length: n }, (_, k) => ids.reduce((s, id) => s + (pb.series[id][k] ?? 0), 0));
}
function drawChart() {
  const c = $('chart'); const g = c.getContext('2d'); const a = state.analysis;
  g.clearRect(0, 0, c.width, c.height);
  g.fillStyle = '#8b98a7'; g.font = '12px sans-serif'; g.fillText('통로·계단·게이트 체류 인원 (대표 실행)', 10, 16);
  if (!a) return;
  const sb = insideSeries(a.playback.baseline); const si = insideSeries(a.playback.improved);
  const maxY = Math.max(1, ...sb, ...si); const maxX = Math.max(sb.length, si.length, 2);
  const X = (i) => 10 + (i / (maxX - 1)) * (c.width - 20); const Y = (v) => c.height - 12 - (v / maxY) * (c.height - 36);
  const line = (s, color, dash) => { if (!s.length) return; g.strokeStyle = color; g.setLineDash(dash); g.beginPath(); s.forEach((v, i) => (i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v)))); g.stroke(); };
  line(sb, '#e74c3c', state.scenario === 'baseline' ? [] : [4, 4]);
  line(si, '#2ecc71', state.scenario === 'improved' ? [] : [4, 4]);
  g.setLineDash([]); g.strokeStyle = '#e6edf3'; g.beginPath(); g.moveTo(X(state.frame), 22); g.lineTo(X(state.frame), c.height - 10); g.stroke();
  g.fillStyle = '#e74c3c'; g.fillText('현재 계획', c.width - 150, 16); g.fillStyle = '#2ecc71'; g.fillText('개선안', c.width - 70, 16);
}

/* ---------- 안전관리·관리자 ---------- */
async function loadQuarantine() {
  try {
    const { records } = await api('/api/officer/quarantine');
    fill('quarantine', records.length ? records.map((r) => `#${r.id} 데이터 ${r.datasetId} · ${r.reasons.join(', ')} · ${r.fetchedAt.slice(0, 16)}`) : ['격리된 데이터 없음']);
  } catch { fill('quarantine', ['조회 실패']); }
}
$('btnReproduce').addEventListener('click', async () => {
  const a = state.analysis; if (!a) return;
  try {
    const r = await api(`/api/events/${a.eventId}/analyses/${a.id}/reproduce`, { method: 'POST', body: {} });
    $('officerMsg').textContent = r.reproducible ? `재현 성공: 결과 해시 일치 (${r.recomputedResultHash.slice(0, 12)}…, ${r.algorithmVersion})` : '재현 실패: 입력 또는 결과 해시 불일치 — 데이터·알고리즘 변경 여부 확인 필요';
  } catch { $('officerMsg').textContent = '재현 검증을 실행하지 못했습니다.'; }
});
$('btnApprove').addEventListener('click', async () => {
  const a = state.analysis; if (!a) return;
  if (!confirm('이 분석을 승인하면 시민 공개 안내(구역 단위)에 반영됩니다. 승인하시겠습니까?')) return;
  try { await api(`/api/events/${a.eventId}/analyses/${a.id}/approve`, { method: 'POST', body: {} }); $('officerMsg').textContent = '승인 완료 — 공개 안내에 반영되었습니다.'; loadPublic(); loadLatestAnalysis(a.eventId); }
  catch (e) { $('officerMsg').textContent = e.status === 409 ? '이미 승인되었거나 승인할 수 없는 상태입니다.' : '승인 실패'; }
});
$('btnIngest').addEventListener('click', async () => {
  try { const r = await api('/api/admin/data/ingest-sample', { method: 'POST', body: {} }); $('adminMsg').textContent = `원본 #${r.rawId} 저장 · ${r.ok ? '검증 통과' : `격리(${r.reasons.join(', ')})`} · 합성 샘플=${r.isSynthetic}`; loadQuarantine(); }
  catch { $('adminMsg').textContent = '수집 실패'; }
});
$('btnAudit').addEventListener('click', async () => {
  try { const r = await api('/api/admin/audit/verify'); $('adminMsg').textContent = r.ok ? '감사로그 해시체인 무결성 확인' : `감사로그 체인 손상 감지 (#${r.brokenAt})`; }
  catch { $('adminMsg').textContent = '검증 실패'; }
});

loadPublic();
refreshMe();
