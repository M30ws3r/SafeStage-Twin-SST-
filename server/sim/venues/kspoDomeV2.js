'use strict';
/**
 * 공연장 모델 v2: KSPO DOME 형 + 실데이터 보정 외부 동선 (새 파일)
 *
 * v1(kspoDome.js)은 그대로 두고 비교용으로 남긴다. v2 에서 바뀐 점:
 *  1) 지하철 목적지를 실제 좌표로: 서울시 역사마스터 정보(서울 열린데이터광장 OA-21232)의
 *     올림픽공원역(5·9호선) 좌표를 KSPO DOME 기준 미터 좌표로 변환 → 광장~역 보행거리가 실제 직선거리 기반이 됨
 *  2) 지하철 목적지를 실측 분담에 맞춰 단일화: 2025년 급증일 초과 승차의 97.5%가 올림픽공원역(5·9호선)
 *     (서울교통공사 OA-12921·OA-22441, 파일데이터). 몽촌토성·한성백제·방이는 합계 2.6%라 v2 에서 제외하고 한계로 명시
 *  3) 역 처리용량 = 2025년 올림픽공원역(5+9호선) 시간당 최대 승차 실적(실측, 평상시 승객 포함)
 *     · 개찰구 수(OA-13294) × 1대당 처리량(가정)으로 계산한 값은 이보다 훨씬 커서(개찰구는 병목이 아님),
 *       실제 한계는 계단·승강장·열차 수송력으로 보고 '실제로 처리된 최대치'를 보수적 유효용량으로 사용
 *     · 같은 시간대 평상시 승차(실측 기준선)를 빼서 공연 관객이 쓸 수 있는 몫만 남김
 *
 *  4) 지하철 이용 비율 = 15164822(오픈API) 공연관람객수 × 지하철 초과승차 결합 실측치(관객 1만 명 이상 공연일 중앙값)
 *     승용차·버스는 남은 비율을 v1 가정 비(0.27:0.15)로 나눔
 *  5) 버스 목적지 위치 = 서울시 정류장마스터(OA-21231) '올림픽공원역' 정류장(24244·24245) 실제 좌표
 *
 * 여전히 가정인 것: 공연장 내부 형상(개념 모델), 개찰구 1대당 처리량, 9호선 개찰구 수(데이터 없음 → 5호선과 동일 가정),
 *                  주차구역·버스정류장 위치와 처리용량, 역 내부(계단·승강장·열차) 미포함
 */
const fs = require('node:fs');
const path = require('node:path');
const { VENUES } = require('./kspoDome');

const PROFILE = path.join(__dirname, '..', '..', '..', 'data', 'derived', 'subway_olympicpark_2025.json');
const EVENTCAL = path.join(__dirname, '..', '..', '..', 'data', 'derived', 'event_calibration_2025.json');

const ASSUMPTIONS_V2 = Object.freeze({
  perGatePps: { value: 0.42, note: '가정값: 개찰구 1대당 처리량 약 25명/분 (교통카드 태그 기준 보수값, 현장 실측 보정 필요)' },
  o9GatesSameAsO5: { value: true, note: '가정: 9호선 올림픽공원역 개찰구 수는 공개 데이터(OA-13294, 1~8호선)에 없어 5호선과 같다고 둠' },
  exitHour: { value: '21-22시', note: '평상시 승차 기준선을 뺄 때 쓰는 시간대 (2025 급증일 최빈 피크는 20-21시, 퇴장 지속 고려해 21-22시 사용)' },
});

function loadProfile() {
  if (!fs.existsSync(PROFILE)) return null;
  return JSON.parse(fs.readFileSync(PROFILE, 'utf8'));
}

function buildKspoDomeV2() {
  const prof = loadProfile();
  const v1 = VENUES['kspo-dome'];
  if (!prof) return null;
  const nodes = v1.nodes.filter((n) => n.id !== 'D_SUB1' && n.id !== 'D_SUB2').map((n) => ({ ...n }));
  const keepLink = (l) => ![l.a, l.b].some((x) => x === 'D_SUB1' || x === 'D_SUB2');
  const links = v1.links.filter(keepLink).map((l) => ({ ...l }));

  const o5 = prof.stations.O5; const o9 = prof.stations.O9;
  const pos = { x: Math.round((o5.coord.x + o9.coord.x) / 2), z: Math.round((o5.coord.z + o9.coord.z) / 2) };
  const gatesO5 = o5.gates.total - o5.gates.accessible; // 우대용 제외
  const gatesO9 = gatesO5; // 가정 (ASSUMPTIONS_V2.o9GatesSameAsO5)
  const hourIdx = 1; // 21-22시
  const bgPps = (prof.baseline.weekend.byStation.O5[hourIdx] + prof.baseline.weekend.byStation.O9[hourIdx]) / 3600;
  const gateCapPps = +((gatesO5 + gatesO9) * ASSUMPTIONS_V2.perGatePps.value).toFixed(2); // 참고용 상한
  const observedPps = prof.maxHourlyOlympicBoardings.boardings / 3600;
  const cap = +(Math.min(gateCapPps, observedPps) - bgPps).toFixed(2);
  nodes.push({ id: 'D_SUB_OP', kind: 'sink', ...pos, label: '올림픽공원역 (5·9호선)', mode: 'subway', sinkCap: cap });

  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
  const dist = (a, b) => Math.hypot(byId[a].x - byId[b].x, byId[a].z - byId[b].z);
  for (const [a, w] of [['PXS', 7], ['PXE', 7], ['PXN', 6], ['PXW', 5]]) {
    links.push({ id: `path_${a}_D_SUB_OP`, a, b: 'D_SUB_OP', width: w, type: 'walk', length: +dist(a, 'D_SUB_OP').toFixed(1) });
  }

  // 15164822 결합 보정 (있을 때만)
  let modeShareDefault = v1.modeShareDefault;
  let eventCal = null;
  if (fs.existsSync(EVENTCAL)) {
    eventCal = JSON.parse(fs.readFileSync(EVENTCAL, 'utf8'));
    const sub = eventCal.subwayRatio.attendance10kPlus.median;
    const rest = 1 - sub; const c = v1.modeShareDefault.car; const b = v1.modeShareDefault.bus;
    modeShareDefault = { subway: +sub.toFixed(3), car: +((rest * c) / (c + b)).toFixed(3), bus: +((rest * b) / (c + b)).toFixed(3) };
    const opStops = eventCal.busStopsNear.filter((x) => x.name === '올림픽공원역');
    if (opStops.length) {
      const bus = nodes.find((n) => n.id === 'D_BUS');
      bus.x = Math.round(opStops.reduce((p, x) => p + x.x, 0) / opStops.length);
      bus.z = Math.round(opStops.reduce((p, x) => p + x.z, 0) / opStops.length);
      bus.label = `버스정류장 (올림픽공원역, ${opStops.map((x) => x.ars).join('·')})`;
      for (const l of links) if (l.b === 'D_BUS' || l.a === 'D_BUS') l.length = +dist(l.a, l.b).toFixed(1);
    }
  }

  return {
    ...v1,
    modeShareDefault,
    id: 'kspo-dome-v2',
    name: 'KSPO DOME 형 대형 실내공연장 v2 (외부 지하철 동선 실데이터 보정)',
    disclaimer: '공연장 내부는 개념 모델입니다. 지하철역 위치·개찰구 수·평상시 승차는 공공데이터 실측값, 개찰구 처리량·9호선 개찰구 수·주차/버스는 가정값입니다.',
    nodes,
    links,
    calibration: {
      station: { id: 'D_SUB_OP', distanceM: Math.round(Math.hypot(pos.x, pos.z)), gatesO5, gatesO9Assumed: gatesO9, backgroundPps: +bgPps.toFixed(3), gateCapPps, observedMaxHourly: prof.maxHourlyOlympicBoardings, sinkCapPps: cap },
      excessShareByStation: prof.excessShareByStation,
      surgeDays2025: prof.surgeDays,
      surgeExcessMedian: prof.surgeExcessMedian,
      surgePeakHourExcessMedian: prof.surgePeakHourExcessMedian,
      surgePeakHourMode: prof.surgePeakHourMode,
      sources: prof.sources,
      assumptions: ASSUMPTIONS_V2,
      modeShare: modeShareDefault,
      event: eventCal && {
        eventDays: eventCal.eventDays, matchWithSubwaySurge: eventCal.matchWithSubwaySurge, subwayRatio: eventCal.subwayRatio,
        dataQuality: { descriptionFilled: eventCal.dataQuality.descriptionFilled, records: eventCal.dataQuality.records, lowCoverageMonths: eventCal.dataQuality.lowCoverageMonths, note: eventCal.dataQuality.note },
        surgeOnlyInLowCoverageMonths: eventCal.surgeOnlyInLowCoverageMonths,
      },
    },
  };
}

module.exports = { buildKspoDomeV2, ASSUMPTIONS_V2 };
