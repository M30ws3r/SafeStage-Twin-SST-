// SafeStage Twin 공개 정적 데모. 서버·API·계정 없이 미리 계산된 data/scenarios.json 만 읽는다.
// 보안 원칙: innerHTML 미사용(textContent 만), 외부 스크립트·CDN 미사용(CSP script-src 'self'), 저장소(localStorage) 미사용.
import { TwinView } from './view3d.js';

const $ = (id) => document.getElementById(id);
const state = { data: null, sc: null, scenario: 'baseline', playing: false, frame: 0 };
const view = new TwinView($('view3d'));

function el(tag, text, cls) { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; }
function fill(listId, items) { $(listId).replaceChildren(...items.map((t) => el('li', t))); }
const fmtMin = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
const SOURCE_KO = {
  operator: '운영자 입력(판매 좌석)',
  public_data: '공공데이터 추정',
  public_data_synthetic_sample: '공공데이터 형식 합성 샘플 추정',
  assumed_full_capacity: '만석 가정(보수적)',
};

/* GitHub Pages(<user>.github.io/<repo>/)에서 열렸을 때만 저장소 링크를 표시 — 주소를 코드에 하드코딩하지 않음 */
function showRepoLink() {
  const m = /^([a-z0-9-]+)\.github\.io$/i.exec(location.hostname);
  const repo = location.pathname.split('/').filter(Boolean)[0];
  if (!m || !repo || !/^[A-Za-z0-9._-]+$/.test(repo)) return;
  const a = $('repoLink');
  a.href = `https://github.com/${m[1]}/${repo}`;
  a.hidden = false;
}

function kpi(box, title, b) {
  const dl = el('dl');
  const rows = [['최대밀도 P95', `${b.summary.maxDensityP95} 인/㎡`], ['임계노출 P95', `${b.summary.exposurePersonSecP95.toLocaleString()} 인·초`],
    ['퇴장완료 P95', `${b.summary.venueClearMinP95} 분`], ['외부해산 P95', `${b.summary.allClearMinP95} 분`]];
  for (const [k, v] of rows) dl.append(el('dt', k), el('dd', v));
  box.replaceChildren(el('div', title, 'muted'), el('div', b.levelKo, `lv ${b.level}`), dl);
}

function render(sc) {
  state.sc = sc;
  $('scenarioNote').textContent = sc.note;
  kpi($('kpiBase'), '현재 계획', sc.baseline);
  kpi($('kpiImp'), sc.improved ? '개선안' : '개선안 (조치 없음)', sc.improved || sc.baseline);
  fill('bottlenecks', sc.baseline.bottlenecks.map((b) => `${b.label} — 최대 ${b.maxDensityP95}인/㎡ (LOS ${b.losP95})`));
  fill('steps', sc.steps.length
    ? sc.steps.map((s) => `${s.label} · 필요 인력 ${s.staffNeeded}명 · 최대밀도 ${s.before.maxDensityP95}→${s.after.maxDensityP95}`)
    : ['3% 이상 개선되는 조치 없음 (현 계획 유지 기준)']);
  $('explainSrc').textContent = sc.explanation.source === 'template' ? '결정적 템플릿(AI 비활성)' : 'AI 설명(검증 통과)';
  $('explainHead').textContent = sc.explanation.headline;
  fill('explainList', sc.explanation.bullets);
  fill('flags', [
    ...sc.baseline.flags.map((f) => f.ko),
    `관객 수 근거: ${SOURCE_KO[sc.demand.source] || sc.demand.source} (${sc.demand.attendance.toLocaleString()}명)`,
    `상태: ${sc.baseline.statusKo}`,
  ]);
  $('disclaimer').textContent = sc.disclaimer;
  $('btnImp').disabled = !sc.playback.improved;
  setScenario('baseline');
}

function setScenario(s) {
  const sc = state.sc; if (!sc) return;
  state.scenario = s === 'improved' && sc.playback.improved ? 'improved' : 'baseline';
  $('btnBase').classList.toggle('on', state.scenario === 'baseline');
  $('btnImp').classList.toggle('on', state.scenario === 'improved');
  view.setPlayback(sc.playback[state.scenario]);
  $('timeline').max = String(Math.max(0, view.frames - 1));
  state.frame = Math.min(state.frame, view.frames - 1);
  $('timeline').value = String(state.frame);
  tick(state.frame);
}

function tick(k) {
  state.frame = k; view.setFrame(k);
  const pb = state.sc?.playback[state.scenario];
  $('clock').textContent = fmtMin(k * (pb?.sampleEveryS || 10));
  drawChart();
}

/* 통로·계단·게이트 체류 인원 그래프 (프로토타입과 동일 계산) */
const INSIDE = /^(vom|ring|gate_)/;
function insideSeries(pb) {
  if (!pb) return [];
  const ids = Object.keys(pb.series).filter((id) => INSIDE.test(id));
  const n = Math.max(...ids.map((id) => pb.series[id].length));
  return Array.from({ length: n }, (_, k) => ids.reduce((s, id) => s + (pb.series[id][k] ?? 0), 0));
}
function drawChart() {
  const c = $('chart'); const g = c.getContext('2d'); const sc = state.sc;
  g.clearRect(0, 0, c.width, c.height);
  g.fillStyle = '#8b98a7'; g.font = '12px sans-serif'; g.fillText('통로·계단·게이트 체류 인원 (대표 실행)', 10, 16);
  if (!sc) return;
  const sb = insideSeries(sc.playback.baseline); const si = insideSeries(sc.playback.improved);
  const maxY = Math.max(1, ...sb, ...si); const maxX = Math.max(sb.length, si.length, 2);
  const X = (i) => 10 + (i / (maxX - 1)) * (c.width - 20); const Y = (v) => c.height - 12 - (v / maxY) * (c.height - 36);
  const line = (s, color, dash) => { if (!s.length) return; g.strokeStyle = color; g.setLineDash(dash); g.beginPath(); s.forEach((v, i) => (i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v)))); g.stroke(); };
  line(sb, '#e74c3c', state.scenario === 'baseline' ? [] : [4, 4]);
  line(si, '#2ecc71', state.scenario === 'improved' ? [] : [4, 4]);
  g.setLineDash([]); g.strokeStyle = '#e6edf3'; g.beginPath(); g.moveTo(X(state.frame), 22); g.lineTo(X(state.frame), c.height - 10); g.stroke();
  g.fillStyle = '#e74c3c'; g.fillText('현재 계획', c.width - 150, 16); g.fillStyle = '#2ecc71'; g.fillText('개선안', c.width - 70, 16);
}

$('btnBase').addEventListener('click', () => setScenario('baseline'));
$('btnImp').addEventListener('click', () => setScenario('improved'));
$('timeline').addEventListener('input', (e) => tick(Number(e.target.value)));
$('btnPlay').addEventListener('click', () => { state.playing = !state.playing; $('btnPlay').textContent = state.playing ? '❚❚ 정지' : '▶ 재생'; });
setInterval(() => { if (state.playing && view.pb) { const n = (state.frame + 1) % view.frames; $('timeline').value = String(n); tick(n); } }, 120);
$('scenarioSelect').addEventListener('change', (e) => {
  const sc = state.data.scenarios.find((s) => s.id === e.target.value);
  if (sc) { state.frame = 0; render(sc); }
});

(async () => {
  showRepoLink();
  try {
    const res = await fetch('data/scenarios.json', { credentials: 'omit' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.data = data;
    view.setModel(data.model);
    $('scenarioSelect').replaceChildren(...data.scenarios.map((s) => { const o = el('option', s.title); o.value = s.id; return o; }));
    $('dataRef').textContent = `${data.dataNotice} 출처: ${data.publicDataRef}`;
    $('metaLine').textContent = `알고리즘 ${data.algorithmVersion} · seed ${data.seed} · 결과 해시 ${data.scenarios[0].resultHash.slice(0, 12)}… (같은 입력이면 같은 결과)`;
    render(data.scenarios[0]);
  } catch {
    $('loadErr').hidden = false;
  }
})();
