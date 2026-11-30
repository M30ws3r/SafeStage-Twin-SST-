'use strict';
/**
 * SafeStage Twin 정량 위험도 산출 엔진 (ALGORITHM_VERSION 참고)
 *
 * 모델: 노드-링크 보행 네트워크 위의 거시·중시적 흐름 모델 (Cell-Transmission 방식)
 *  - 링크 밀도 ρ = 점유인원 / (폭 × 길이)
 *  - 보행속도 v(ρ): Weidmann(1993) 기본도  v = v0·(1 − exp(−1.913·(1/ρ − 1/ρmax))), ρmax = 5.4 인/㎡
 *  - 링크 유출용량 Q = Js × 폭  (평지·출입문 1.33 인/m/s ≈ 80 인/m/분, 계단 1.10 인/m/s ≈ 66 인/m/분)
 *  - 하류 수용량 = 잔여 저장공간(ρmax·면적 − 점유) 과 유입용량 중 작은 값, 합류부는 비례 배분
 *  - 몬테카를로: 관객 수·보행속도·퇴장 분산·대중교통 처리용량·수단분담을 seed 고정 난수로 표본추출
 *
 * 출력 지표: 링크별 최대밀도/Fruin LOS/임계밀도(≥4 인/㎡) 노출(인·초)/최대 유량, 퇴장 완료시간 등
 * 판정: 데이터가 부족하면 위험도를 낮추지 않고 "보수적 가정(만석)" 또는 "정보 부족" 상태를 명시한다.
 *
 * 모든 결과는 (입력 해시, seed, 알고리즘 버전)으로 재현 가능하다.
 */
const { makeRng } = require('./prng');

const ALGORITHM_VERSION = 'sst-flow-1.0.0';
const RHO_MAX = 5.4;
const JS = { walk: 1.33, door: 1.33, stair: 1.1 };
const SPEED_FACTOR = { walk: 1, door: 1, stair: 0.75 };
const DT = 2; // 초
const HORIZON_S = 90 * 60;
const SAMPLE_EVERY_S = 10;

// Fruin(1971) 보행로 서비스수준 경계 (인/㎡)
const LOS_BOUNDS = [
  ['A', 0.31], ['B', 0.43], ['C', 0.72], ['D', 1.08], ['E', 2.17], ['F', Infinity],
];
const losOf = (rho) => LOS_BOUNDS.find(([, ub]) => rho <= ub)[0];
const CRITICAL_DENSITY = 4.0; // 고위험 밀집 임계 (Still, 2014 등 전문가 권고 범위의 보수값)
const SEVERE_DENSITY = 5.0;

function weidmann(rho, v0) {
  if (rho <= 0.01) return v0;
  if (rho >= RHO_MAX) return 0.08; // 완전 정지 대신 극저속 크리핑 (교착 방지)
  return Math.max(0.08, v0 * (1 - Math.exp(-1.913 * (1 / rho - 1 / RHO_MAX))));
}

/** 기본도(유량-밀도) 표: q(ρ) = ρ·v(ρ). 임계밀도 ρc 와 최대 비유량 qmax 를 수치적으로 구한다 */
function fundamentalDiagram(v0) {
  let qmax = 0; let rhoC = 0;
  for (let rho = 0.05; rho <= RHO_MAX; rho += 0.01) {
    const q = rho * weidmann(rho, v0);
    if (q > qmax) { qmax = q; rhoC = rho; }
  }
  return { qmax, rhoC };
}

/* ---------------- 그래프 유틸 ---------------- */
function buildGraph(venue, plan) {
  const linkIdx = new Map();
  const links = venue.links.map((l, i) => {
    linkIdx.set(l.id, i);
    let width = l.width;
    let closed = false;
    if (l.id.startsWith('gate_')) {
      const gid = l.id.slice(5);
      const gp = plan.gates?.[gid];
      const gdef = venue.gates.find((g) => g.id === gid);
      const open = gp?.open ?? gdef.defaultOpen;
      closed = !open;
      if (gp?.widthM) width = Math.min(gp.widthM, gdef.maxWidth);
    }
    if (l.id.startsWith('plaza') && plan.holdingAreaM2?.[l.id.slice(5)]) {
      // 임시 대기구역 추가 확보 → 광장 유효면적 증가 (폭으로 환산)
      width += plan.holdingAreaM2[l.id.slice(5)] / l.length;
    }
    return { ...l, width, closed, area: Math.max(1, width * l.length) };
  });
  const adj = new Map(venue.nodes.map((n) => [n.id, []]));
  links.forEach((l, i) => {
    if (l.closed) return;
    adj.get(l.a).push({ to: l.b, li: i, w: l.length });
    adj.get(l.b).push({ to: l.a, li: i, w: l.length });
  });
  return { links, linkIdx, adj };
}

function shortestPath(adj, from, to, banned = new Set()) {
  const dist = new Map([[from, 0]]);
  const prev = new Map();
  const visited = new Set();
  const pq = [[0, from]];
  while (pq.length) {
    pq.sort((a, b) => a[0] - b[0]);
    const [d, u] = pq.shift();
    if (visited.has(u)) continue;
    visited.add(u);
    if (u === to) break;
    for (const e of adj.get(u) || []) {
      if (banned.has(e.to) && e.to !== to) continue;
      const nd = d + e.w;
      if (nd < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, nd); prev.set(e.to, { node: u, li: e.li }); pq.push([nd, e.to]); }
    }
  }
  if (!prev.has(to) && from !== to) return null;
  const path = [];
  let cur = to;
  while (cur !== from) { const p = prev.get(cur); path.unshift(p.li); cur = p.node; }
  return { links: path, length: dist.get(to) };
}

/** 출입구 배정: 계획에 명시되면 그대로, 없으면 열린 게이트 중 최단거리 */
function assignGates(venue, graph, plan) {
  const openGates = venue.gates.filter((g) => !graph.links[graph.linkIdx.get(`gate_${g.id}`)].closed).map((g) => g.id);
  if (!openGates.length) throw Object.assign(new Error('no open gate'), { code: 'NO_OPEN_GATE' });
  const sources = venue.nodes.filter((n) => n.kind === 'source');
  const gateNodes = new Set(venue.gates.map((g) => g.id));
  const out = {};
  for (const s of sources) {
    const wanted = plan.sectionGate?.[s.id];
    if (wanted && openGates.includes(wanted)) { out[s.id] = wanted; continue; }
    let best = null;
    for (const g of openGates) {
      const sp = shortestPath(graph.adj, s.id, g, new Set([...gateNodes].filter((x) => x !== g)));
      if (sp && (!best || sp.length < best.len)) best = { g, len: sp.length };
    }
    out[s.id] = best.g;
  }
  return out;
}

/** 경로(route) 생성: 좌석구역 → 배정 게이트 → 광장 → 수단별 목적지 */
function buildRoutes(venue, graph, plan, gateOf, modeShare) {
  const gateNodes = new Set(venue.gates.map((g) => g.id));
  const sinks = venue.nodes.filter((n) => n.kind === 'sink');
  const routes = [];
  for (const s of venue.nodes.filter((n) => n.kind === 'source')) {
    const g = gateOf[s.id];
    const inner = shortestPath(graph.adj, s.id, g, new Set([...gateNodes].filter((x) => x !== g)));
    for (const [mode, share] of Object.entries(modeShare)) {
      const cands = sinks.filter((d) => d.mode === mode);
      // 해당 수단 목적지 중 게이트에서 가장 가까운 곳 (게이트 재진입 금지)
      let best = null;
      for (const d of cands) {
        const outer = shortestPath(graph.adj, g, d.id, new Set([...gateNodes, ...venue.nodes.filter((n) => n.kind === 'concourse').map((n) => n.id)]));
        if (outer && (!best || outer.length < best.outer.length)) best = { d, outer };
      }
      if (!inner || !best) continue;
      routes.push({ source: s.id, gate: g, mode, dest: best.d.id, share, links: [...inner.links, ...best.outer.links] });
    }
  }
  return routes;
}

/** 출발(퇴장 시작) 누적분포: 삼각분포 [o, o+spread], 최빈값 o+0.3·spread */
function releaseCdf(t, offset, spread) {
  const a = offset; const c = offset + 0.3 * spread; const b = offset + spread;
  if (t <= a) return 0;
  if (t >= b) return 1;
  if (t <= c) return ((t - a) ** 2) / ((b - a) * (c - a));
  return 1 - ((b - t) ** 2) / ((b - a) * (b - c));
}

/* ---------------- 단일 실행 ---------------- */
function runOnce(venue, plan, params, { record = false } = {}) {
  const graph = buildGraph(venue, plan);
  const gateOf = assignGates(venue, graph, plan);
  const routes = buildRoutes(venue, graph, plan, gateOf, params.modeShare);
  const L = graph.links;
  const nL = L.length;
  const sinkCap = Object.fromEntries(venue.nodes.filter((n) => n.kind === 'sink').map((n) => [n.id, n.sinkCap * params.sinkFactor]));

  // 좌석구역 인원 (관객수 × 구역 비중)
  const sources = venue.nodes.filter((n) => n.kind === 'source');
  const capTotal = sources.reduce((s, n) => s + n.capacity, 0);
  const pop = Object.fromEntries(sources.map((n) => [n.id, (n.capacity / capTotal) * params.attendance]));
  const offsetOf = {};
  for (const n of sources) offsetOf[n.id] = 0;
  for (const w of plan.release?.waves ?? []) for (const s of w.sections) if (s in offsetOf) offsetOf[s] = w.offsetMin * 60;

  const R = routes.length;
  const occ = routes.map((r) => new Float64Array(r.links.length));
  const pending = routes.map(() => 0);
  const released = routes.map(() => 0);
  const routePop = routes.map((r) => pop[r.source] * r.share);
  const total = new Float64Array(nL);

  const maxRho = new Float64Array(nL);
  const tCrit = new Float64Array(nL);
  const exposure = new Float64Array(nL);
  const maxFlowPm = new Float64Array(nL); // 인/m/분
  const series = record ? L.map(() => []) : null;
  const gateLinkSet = new Set(venue.gates.map((g) => graph.linkIdx.get(`gate_${g.id}`)));

  let throughGates = 0;
  let arrived = 0;
  const totalPop = routePop.reduce((a, b) => a + b, 0);
  let tVenueClear = null;
  let tAllClear = null;

  // 링크별 처리용량: 설계 비유량(Js)과 기본도 최대유량 중 작은 값 (CTM 수요-공급 함수)
  const fd = fundamentalDiagram(params.v0);
  const capPerS = L.map((l) => Math.min(JS[l.type], fd.qmax * SPEED_FACTOR[l.type]) * l.width);
  const supplyPerS = (l, rho) => (rho <= fd.rhoC ? capPerS[l]
    : Math.max(0.05, rho * weidmann(rho, params.v0) * SPEED_FACTOR[L[l].type] * L[l].width));

  const sendD = routes.map((r) => new Float64Array(r.links.length));
  const wishIn = new Float64Array(nL);
  const sendTot = new Float64Array(nL);
  const sinkWish = {};
  const flowOut = new Float64Array(nL);

  for (let t = 0; t <= HORIZON_S; t += DT) {
    // 1) 출발 대기열 갱신
    for (let r = 0; r < R; r += 1) {
      const rt = routes[r];
      const target = routePop[r] * releaseCdf(t + DT, offsetOf[rt.source], params.spreadS);
      const add = target - released[r];
      if (add > 0) { pending[r] += add; released[r] = target; }
    }
    // 2) 송출 수요 계산
    wishIn.fill(0); sendTot.fill(0); flowOut.fill(0);
    for (const k of Object.keys(sinkWish)) sinkWish[k] = 0;
    const speed = new Float64Array(nL);
    for (let l = 0; l < nL; l += 1) {
      const rho = total[l] / L[l].area;
      speed[l] = weidmann(rho, params.v0) * SPEED_FACTOR[L[l].type];
    }
    for (let r = 0; r < R; r += 1) {
      const rt = routes[r];
      for (let k = 0; k < rt.links.length; k += 1) {
        const l = rt.links[k];
        const d = occ[r][k] * Math.min(1, (speed[l] * DT) / L[l].length);
        sendD[r][k] = d;
        sendTot[l] += d;
      }
    }
    const outScale = new Float64Array(nL);
    for (let l = 0; l < nL; l += 1) {
      const cap = capPerS[l] * DT;
      outScale[l] = sendTot[l] > cap ? cap / sendTot[l] : 1;
    }
    // 3) 하류 유입 희망량 집계 (출발 대기열 포함)
    for (let r = 0; r < R; r += 1) {
      const rt = routes[r];
      if (pending[r] > 0) wishIn[rt.links[0]] += pending[r];
      for (let k = 0; k < rt.links.length; k += 1) {
        const l = rt.links[k];
        const d = sendD[r][k] * outScale[l];
        if (k + 1 < rt.links.length) wishIn[rt.links[k + 1]] += d;
        else sinkWish[rt.dest] = (sinkWish[rt.dest] || 0) + d;
      }
    }
    const inScale = new Float64Array(nL);
    for (let l = 0; l < nL; l += 1) {
      const space = Math.max(0, RHO_MAX * L[l].area - total[l]);
      const recv = Math.min(space, supplyPerS(l, total[l] / L[l].area) * DT);
      inScale[l] = wishIn[l] > recv ? recv / wishIn[l] : 1;
    }
    const sinkScale = {};
    for (const [d, w] of Object.entries(sinkWish)) {
      const cap = sinkCap[d] * DT;
      sinkScale[d] = w > cap ? cap / w : 1;
    }
    // 4) 동시 이동 적용
    for (let r = 0; r < R; r += 1) {
      const rt = routes[r];
      const n = rt.links.length;
      // 뒤에서부터 적용해도 스냅샷 값(sendD)을 쓰므로 순서 무관
      for (let k = n - 1; k >= 0; k -= 1) {
        const l = rt.links[k];
        const d = sendD[r][k] * outScale[l];
        const mv = k + 1 < n ? d * inScale[rt.links[k + 1]] : d * sinkScale[rt.dest];
        if (mv <= 0) continue;
        occ[r][k] -= mv; total[l] -= mv; flowOut[l] += mv;
        if (k + 1 < n) { occ[r][k + 1] += mv; total[rt.links[k + 1]] += mv; } else arrived += mv;
        if (gateLinkSet.has(l)) throughGates += mv;
      }
      if (pending[r] > 0) {
        const mv = pending[r] * inScale[rt.links[0]];
        pending[r] -= mv; occ[r][0] += mv; total[rt.links[0]] += mv;
      }
    }
    // 5) 지표 기록
    for (let l = 0; l < nL; l += 1) {
      const rho = total[l] / L[l].area;
      if (rho > maxRho[l]) maxRho[l] = rho;
      if (rho >= CRITICAL_DENSITY) { tCrit[l] += DT; exposure[l] += total[l] * DT; }
      const fpm = (flowOut[l] / DT / L[l].width) * 60;
      if (fpm > maxFlowPm[l]) maxFlowPm[l] = fpm;
      if (record && t % SAMPLE_EVERY_S === 0) series[l].push(Math.round(total[l]));
    }
    if (tVenueClear === null && throughGates >= 0.99 * totalPop) tVenueClear = t;
    if (tAllClear === null && arrived >= 0.99 * totalPop) { tAllClear = t; if (!record) break; }
    if (record && tAllClear !== null && t >= tAllClear + 60) break;
  }

  const linkMetrics = L.map((l, i) => ({
    id: l.id, type: l.type, width: +l.width.toFixed(2), closed: l.closed,
    maxDensity: +maxRho[i].toFixed(3), los: losOf(maxRho[i]),
    secondsCritical: tCrit[i], exposurePersonSec: Math.round(exposure[i]), maxFlowPerMinPerM: +maxFlowPm[i].toFixed(1),
  }));
  return {
    linkMetrics,
    gateOf,
    totalPop: Math.round(totalPop),
    venueClearS: tVenueClear ?? HORIZON_S,
    allClearS: tAllClear ?? HORIZON_S,
    unfinished: tAllClear === null,
    series,
    sampleEveryS: SAMPLE_EVERY_S,
  };
}

/* ---------------- 몬테카를로 ---------------- */
function sampleParams(rng, venue, ctx) {
  const ms = ctx.modeShare || venue.modeShareDefault;
  const sub = Math.min(0.8, Math.max(0.2, ms.subway + rng.uniform(-0.06, 0.06)));
  const car = Math.min(0.6, Math.max(0.05, ms.car + rng.uniform(-0.05, 0.05)));
  const bus = Math.max(0.03, 1 - sub - car);
  const norm = sub + car + bus;
  return {
    attendance: ctx.attendance * rng.uniform(0.97, 1.04),
    v0: Math.min(1.5, Math.max(1.1, rng.normal(1.34, 0.08))),
    spreadS: rng.uniform(5, 10) * 60,
    sinkFactor: rng.uniform(0.85, 1.1),
    modeShare: { subway: sub / norm, car: car / norm, bus: bus / norm },
  };
}

const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
};

/**
 * 위험도 산출 (몬테카를로 N회)
 * @param ctx { attendance, attendanceSource, modeShare?, dataFlags[] }
 */
function analyze(venue, plan, ctx, { runs = 20, seed = 20261128, record = true } = {}) {
  const per = [];
  for (let i = 0; i < runs; i += 1) {
    const rng = makeRng(seed + i * 7919);
    per.push(runOnce(venue, plan, sampleParams(rng, venue, ctx)));
  }
  const nL = per[0].linkMetrics.length;
  const links = [];
  for (let l = 0; l < nL; l += 1) {
    const md = per.map((p) => p.linkMetrics[l].maxDensity);
    const ex = per.map((p) => p.linkMetrics[l].exposurePersonSec);
    const base = per[0].linkMetrics[l];
    const p95 = pct(md, 0.95);
    links.push({
      id: base.id, type: base.type, width: base.width, closed: base.closed,
      maxDensityP50: +pct(md, 0.5).toFixed(2), maxDensityP95: +p95.toFixed(2), losP95: losOf(p95),
      exposureP95: Math.round(pct(ex, 0.95)),
      secondsCriticalP95: pct(per.map((p) => p.linkMetrics[l].secondsCritical), 0.95),
      maxFlowPerMinPerM: Math.max(...per.map((p) => p.linkMetrics[l].maxFlowPerMinPerM)),
    });
  }
  const maxDensP95 = Math.max(...links.map((x) => x.maxDensityP95));
  const exposureP95 = links.reduce((s, x) => s + x.exposureP95, 0);
  const venueClearP95 = pct(per.map((p) => p.venueClearS), 0.95);
  const allClearP95 = pct(per.map((p) => p.allClearS), 0.95);
  const bottlenecks = [...links].filter((x) => !x.closed).sort((a, b) => b.maxDensityP95 - a.maxDensityP95).slice(0, 5);

  let level;
  if (maxDensP95 >= SEVERE_DENSITY || exposureP95 > 200000) level = 'CRITICAL';
  else if (maxDensP95 >= CRITICAL_DENSITY) level = 'HIGH';
  else if (maxDensP95 > 2.17) level = 'CAUTION';
  else level = 'NORMAL';

  // 데이터 상태에 따른 판정 보정: 절대 위험도를 낮추지 않음
  const flags = [...(ctx.dataFlags || [])];
  let status = 'ANALYZED';
  if (flags.includes('ATTENDANCE_UNKNOWN')) status = 'ASSUMED_FULL_CAPACITY';
  if (flags.includes('DATA_INTEGRITY_FAILED')) status = 'NEEDS_VERIFICATION';
  if (per.some((p) => p.unfinished)) { flags.push('SIMULATION_HORIZON_EXCEEDED'); if (level !== 'CRITICAL') level = 'HIGH'; }

  const objective = exposureP95 + 2000 * Math.max(0, maxDensP95 - 2.17) + 0.5 * venueClearP95;

  // 시각화용 대표 실행: 최대밀도가 P95 값에 가장 가까운 표본(보수적 시나리오)을 재실행해 시계열 기록
  let representative = null;
  if (record) {
    const peaks = per.map((p) => Math.max(...p.linkMetrics.map((m) => m.maxDensity)));
    const target = pct(peaks, 0.95);
    let bi = 0;
    peaks.forEach((v, i) => { if (Math.abs(v - target) < Math.abs(peaks[bi] - target)) bi = i; });
    const rep = runOnce(venue, plan, sampleParams(makeRng(seed + bi * 7919), venue, ctx), { record: true });
    representative = { run: bi, basis: 'P95_NEAREST', sampleEveryS: rep.sampleEveryS, series: Object.fromEntries(rep.linkMetrics.map((m, i) => [m.id, rep.series[i]])), gateOf: rep.gateOf };
  }

  return {
    algorithmVersion: ALGORITHM_VERSION,
    seed, runs,
    level, status, flags,
    summary: {
      attendance: Math.round(ctx.attendance), attendanceSource: ctx.attendanceSource,
      maxDensityP95: +maxDensP95.toFixed(2), exposurePersonSecP95: exposureP95,
      venueClearMinP95: +(venueClearP95 / 60).toFixed(1), allClearMinP95: +(allClearP95 / 60).toFixed(1),
      objective: +objective.toFixed(1),
    },
    bottlenecks: bottlenecks.map((b) => ({ id: b.id, maxDensityP95: b.maxDensityP95, losP95: b.losP95, secondsCriticalP95: b.secondsCriticalP95 })),
    links,
    gateAssignment: per[0].gateOf,
    representative,
    thresholds: { losBounds: LOS_BOUNDS.slice(0, 5), criticalDensity: CRITICAL_DENSITY, severeDensity: SEVERE_DENSITY },
  };
}

module.exports = { analyze, runOnce, releaseCdf, weidmann, losOf, ALGORITHM_VERSION, CRITICAL_DENSITY, SEVERE_DENSITY };
