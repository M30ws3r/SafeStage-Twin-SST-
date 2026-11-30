'use strict';
/**
 * 운영계획 개선안 자동 탐색 (SafeStage Twin 핵심 차별 기능)
 *
 * 기존 기술이 "현재 밀집도 감지·경보" 또는 "대피경로 표시"에 머무는 것과 달리,
 * 본 모듈은 행사 전 운영계획(출입구 개방·배정, 구역별 퇴장 시차, 대기공간)을 후보 조치로 변형하고
 * 동일 난수(공통 난수법, Common Random Numbers)로 몬테카를로 재평가하여 위험 감소량을 정량 비교한다.
 *
 * - 탐색: 탐욕적(greedy) 최대 3단계, 각 단계에서 목적함수 J 를 3% 이상 줄이는 최선 조치를 채택
 *   J = 임계밀도 노출(인·초, P95) + 2000·max(0, 최대밀도P95 − 2.17) + 0.5·퇴장완료시간(초, P95)
 * - 산출: 조치별 전/후 지표, 추가 인력·시간 비용, 재현 정보(seed, 알고리즘 버전)
 * - AI 는 이 결과를 "설명"만 하며 조치를 생성·변경하지 않는다.
 */
const { analyze } = require('./engine');

const clone = (o) => JSON.parse(JSON.stringify(o));

function candidates(venue, plan, lastResult) {
  const out = [];
  const gatesState = Object.fromEntries(venue.gates.map((g) => [g.id, plan.gates?.[g.id]?.open ?? g.defaultOpen]));

  // 1) 폐쇄된 보조 출입구 개방
  for (const g of venue.gates) {
    if (!gatesState[g.id]) {
      out.push({
        id: `open:${g.id}`, kind: 'OPEN_GATE', label: `${g.label} 개방`, staff: 2,
        apply: (p) => { p.gates = { ...(p.gates || {}), [g.id]: { ...(p.gates?.[g.id] || {}), open: true } }; },
      });
    }
  }
  // 2) 병목 게이트 유효폭 확대 (가변 출입문·펜스 재배치, 시설 최대폭 이내)
  const gateLinks = lastResult.links.filter((l) => l.id.startsWith('gate_') && !l.closed).sort((a, b) => b.maxDensityP95 - a.maxDensityP95);
  for (const gl of gateLinks.slice(0, 2)) {
    const gid = gl.id.slice(5);
    const def = venue.gates.find((g) => g.id === gid);
    const cur = plan.gates?.[gid]?.widthM ?? def.width;
    if (cur < def.maxWidth) {
      out.push({
        id: `widen:${gid}`, kind: 'WIDEN_GATE', label: `${def.label} 유효폭 ${cur}m → ${def.maxWidth}m`, staff: 1,
        apply: (p) => { p.gates = { ...(p.gates || {}), [gid]: { ...(p.gates?.[gid] || {}), open: true, widthM: def.maxWidth } }; },
      });
    }
  }
  // 3) 구역별 시차 퇴장 (2파·3파)
  const stands = venue.nodes.filter((n) => n.kind === 'source' && n.id.startsWith('S')).map((n) => n.id);
  const floors = venue.nodes.filter((n) => n.kind === 'source' && n.id.startsWith('F')).map((n) => n.id);
  if (!plan.release?.waves?.length) {
    out.push({
      id: 'stagger:2', kind: 'STAGGER', label: '2단계 시차 퇴장 (스탠드 짝/홀 구역 4분 간격, 플로어 마지막)', staff: 4, addedMin: 4,
      apply: (p) => { p.release = { waves: [{ sections: stands.filter((_, i) => i % 2 === 1), offsetMin: 4 }, { sections: floors, offsetMin: 6 }] }; },
    });
    out.push({
      id: 'stagger:3', kind: 'STAGGER', label: '3단계 시차 퇴장 (스탠드 상단→하단→플로어, 3분 간격)', staff: 6, addedMin: 6,
      apply: (p) => { p.release = { waves: [{ sections: stands.filter((_, i) => i % 2 === 1), offsetMin: 3 }, { sections: floors, offsetMin: 6 }] }; },
    });
  }
  // 4) 출입구 재배정: 부하/용량 비 균형 (가장 붐비는 게이트에서 인접 게이트로 1개 구역 이동)
  const assign = lastResult.gateAssignment;
  const load = {};
  const srcCap = Object.fromEntries(venue.nodes.filter((n) => n.kind === 'source').map((n) => [n.id, n.capacity]));
  for (const [s, g] of Object.entries(assign)) load[g] = (load[g] || 0) + srcCap[s];
  const widthOf = (gid) => (plan.gates?.[gid]?.widthM ?? venue.gates.find((g) => g.id === gid).width);
  const openGates = Object.keys(load).concat(venue.gates.filter((g) => gatesState[g.id] && !load[g.id]).map((g) => g.id));
  const ratio = (g) => (load[g] || 0) / widthOf(g);
  const hot = [...new Set(openGates)].sort((a, b) => ratio(b) - ratio(a))[0];
  const cold = [...new Set(openGates)].sort((a, b) => ratio(a) - ratio(b))[0];
  if (hot && cold && hot !== cold) {
    const movable = Object.entries(assign).filter(([, g]) => g === hot).map(([s]) => s);
    for (const s of movable.slice(0, 2)) {
      out.push({
        id: `reassign:${s}:${cold}`, kind: 'REASSIGN', label: `${s} 구역 퇴장 출입구 ${hot} → ${cold} 재배정 (안내 사인·인력 유도)`, staff: 2,
        apply: (p) => { p.sectionGate = { ...assign, ...(p.sectionGate || {}), [s]: cold }; },
      });
    }
  }
  // 5) 광장 임시 대기구역 확보 (대중교통 처리용량 초과 시 광장 적체 완화)
  const plazaHot = lastResult.links.filter((l) => l.id.startsWith('plaza') && l.maxDensityP95 > 1.08);
  for (const pl of plazaHot.slice(0, 1)) {
    const k = pl.id.slice(5);
    out.push({
      id: `holding:${k}`, kind: 'HOLDING_AREA', label: `${k} 광장 임시 대기구역 +1,200㎡ (펜스 재배치)`, staff: 3,
      apply: (p) => { p.holdingAreaM2 = { ...(p.holdingAreaM2 || {}), [k]: 1200 }; },
    });
  }
  return out;
}

function optimize(venue, plan, ctx, { seed = 20261128, searchRuns = 8, finalRuns = 20, maxSteps = 3 } = {}) {
  let current = clone(plan);
  const baseline = analyze(venue, current, ctx, { runs: finalRuns, seed, record: true });
  let curEval = analyze(venue, current, ctx, { runs: searchRuns, seed, record: false });
  const steps = [];
  for (let step = 0; step < maxSteps; step += 1) {
    let best = null;
    for (const c of candidates(venue, current, curEval)) {
      const p = clone(current);
      c.apply(p);
      let ev;
      try { ev = analyze(venue, p, ctx, { runs: searchRuns, seed, record: false }); } catch { continue; }
      if (!best || ev.summary.objective < best.ev.summary.objective) best = { c, p, ev };
    }
    if (!best || best.ev.summary.objective > curEval.summary.objective * 0.97) break;
    steps.push({
      action: best.c.id, kind: best.c.kind, label: best.c.label, staffNeeded: best.c.staff, addedMin: best.c.addedMin || 0,
      before: pick(curEval.summary), after: pick(best.ev.summary),
    });
    current = best.p;
    curEval = best.ev;
  }
  const improved = steps.length ? analyze(venue, current, ctx, { runs: finalRuns, seed, record: true }) : baseline;
  return { baseline, improved, improvedPlan: current, steps };
}

const pick = (s) => ({ maxDensityP95: s.maxDensityP95, exposurePersonSecP95: s.exposurePersonSecP95, venueClearMinP95: s.venueClearMinP95 });

module.exports = { optimize, candidates };
