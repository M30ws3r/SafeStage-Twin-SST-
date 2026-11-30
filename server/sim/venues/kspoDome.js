'use strict';
/**
 * 공연장 개념 모델: "KSPO DOME 형" 대형 실내 공연장 (약 15,000석)
 *
 * ⚠ 실측 도면이 아닌 개념(스키매틱) 네트워크 모델이다.
 *   - 좌석구역·통로·콘코스·게이트·광장·외부 이동경로를 노드-링크로 단순화
 *   - 운영 단계에서는 공공데이터 "한국체육산업개발주식회사_올림픽공원 공연장 실감형 콘텐츠"(파일데이터, 15127487,
 *     KSPO DOME 등 SKP/DAE/E57)와 시설 도면으로 폭·길이를 보정해야 한다.
 *   - 주차구역 명칭(동2문/남2문/북2문)은 공공데이터 "실시간 주차현황"(오픈API, 15168686)의 구역 체계를 따른다.
 *     좌표 위치는 시각화용 개략값이다.
 */
const R_SEAT = 45;
const R_CONC = 72;
const R_GATE = 88;
const R_PLAZA = 125;

const polar = (r, deg) => {
  const a = (deg * Math.PI) / 180;
  return { x: +(r * Math.sin(a)).toFixed(2), z: +(-r * Math.cos(a)).toFixed(2) };
};
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function buildKspoDome() {
  const nodes = [];
  const links = [];
  const add = (id, kind, pos, extra = {}) => nodes.push({ id, kind, ...pos, ...extra });

  // 좌석구역 S0..S7 (스탠드), 플로어 FN/FS
  const standCap = 1600;
  for (let i = 0; i < 8; i += 1) {
    add(`S${i}`, 'source', polar(R_SEAT, i * 45), { label: `스탠드 ${i + 1}구역`, capacity: standCap });
    add(`C${i}`, 'concourse', polar(R_CONC, i * 45), { label: `콘코스 ${i + 1}` });
  }
  add('FN', 'source', { x: 0, z: -14 }, { label: '플로어 북측', capacity: 1100 });
  add('FS', 'source', { x: 0, z: 14 }, { label: '플로어 남측', capacity: 1100 });

  // 게이트: 주출입구 4개 + 보조 2개 (보조는 기본 폐쇄 → 운영계획에서 개방 여부 결정)
  const gates = [
    { id: 'G1', at: 0, label: '북측 주출입구', width: 8, maxWidth: 12, defaultOpen: true },
    { id: 'G2', at: 2, label: '동측 주출입구', width: 8, maxWidth: 12, defaultOpen: true },
    { id: 'G3', at: 4, label: '남측 주출입구', width: 8, maxWidth: 12, defaultOpen: true },
    { id: 'G4', at: 6, label: '서측 주출입구', width: 6, maxWidth: 10, defaultOpen: true },
    { id: 'G5', at: 1, label: '북동 보조출입구', width: 4, maxWidth: 6, defaultOpen: false },
    { id: 'G6', at: 5, label: '남서 보조출입구', width: 4, maxWidth: 6, defaultOpen: false },
  ];
  const plazaOf = { G1: 'N', G5: 'N', G2: 'E', G3: 'S', G6: 'W', G4: 'W' };
  for (const g of gates) add(g.id, 'gate', polar(R_GATE, g.at * 45), { label: g.label });
  const plazas = { N: 0, E: 90, S: 180, W: 270 };
  for (const [k, deg] of Object.entries(plazas)) {
    add(`PL${k}`, 'plaza', polar(R_PLAZA - 15, deg), { label: `${k} 광장 진입` });
    add(`PX${k}`, 'plaza', polar(R_PLAZA + 25, deg), { label: `${k} 광장 출구` });
  }

  // 목적지(싱크): 대중교통·주차장. 처리용량(인/초)은 가정값이며 운영 시 실측으로 보정
  const dests = [
    { id: 'D_SUB1', label: '지하철역 A (5·9호선 방면)', mode: 'subway', pos: { x: 260, z: -210 }, cap: 2.6 },
    { id: 'D_SUB2', label: '지하철역 B (8호선 방면)', mode: 'subway', pos: { x: -320, z: 40 }, cap: 2.2 },
    { id: 'D_PARK_E', label: '동2문 주차구역', mode: 'car', pos: { x: 300, z: 90 }, cap: 3.0 },
    { id: 'D_PARK_S', label: '남2문 주차구역', mode: 'car', pos: { x: 20, z: 300 }, cap: 3.0 },
    { id: 'D_PARK_N', label: '북2문 주차구역', mode: 'car', pos: { x: -60, z: -310 }, cap: 3.0 },
    { id: 'D_BUS', label: '버스정류장', mode: 'bus', pos: { x: 210, z: 230 }, cap: 1.6 },
  ];
  for (const d of dests) add(d.id, 'sink', d.pos, { label: d.label, mode: d.mode, sinkCap: d.cap });

  const pos = Object.fromEntries(nodes.map((n) => [n.id, n]));
  const link = (id, a, b, width, type, length) =>
    links.push({ id, a, b, width, type, length: +(length ?? dist(pos[a], pos[b])).toFixed(1) });

  for (let i = 0; i < 8; i += 1) {
    link(`vom${i}`, `S${i}`, `C${i}`, 3.0, 'stair', 14);
    link(`ring${i}`, `C${i}`, `C${(i + 1) % 8}`, 8, 'walk');
  }
  link('vomFN', 'FN', 'C0', 4.5, 'walk', 40);
  link('vomFS', 'FS', 'C4', 4.5, 'walk', 40);
  for (const g of gates) {
    link(`gate_${g.id}`, `C${g.at}`, g.id, g.width, 'door', 6);
    link(`apron_${g.id}`, g.id, `PL${plazaOf[g.id]}`, 12, 'walk');
  }
  for (const k of Object.keys(plazas)) link(`plaza${k}`, `PL${k}`, `PX${k}`, 36, 'walk', 40);
  // 광장 출구 → 목적지 (주변 보행로)
  const paths = [
    ['PXN', 'D_SUB1', 7], ['PXN', 'D_PARK_N', 8], ['PXE', 'D_SUB1', 7], ['PXE', 'D_PARK_E', 8],
    ['PXE', 'D_BUS', 6], ['PXS', 'D_PARK_S', 8], ['PXS', 'D_BUS', 6], ['PXW', 'D_SUB2', 7],
    ['PXW', 'D_PARK_N', 6], ['PXS', 'D_SUB2', 5],
  ];
  for (const [a, b, w] of paths) link(`path_${a}_${b}`, a, b, w, 'walk');

  return {
    id: 'kspo-dome',
    name: 'KSPO DOME 형 대형 실내공연장 (개념 모델)',
    disclaimer: '실측 도면이 아닌 개념 모델입니다. 실제 적용 전 시설 도면·실감형 콘텐츠(15127487) 기반 보정이 필요합니다.',
    capacity: 8 * standCap + 2 * 1100,
    nodes,
    links,
    gates: gates.map(({ id, label, width, maxWidth, defaultOpen }) => ({ id, label, width, maxWidth, defaultOpen, plaza: plazaOf[id] })),
    modeShareDefault: { subway: 0.58, car: 0.27, bus: 0.15 },
  };
}

const VENUES = Object.freeze({ 'kspo-dome': buildKspoDome() });

module.exports = { VENUES };
