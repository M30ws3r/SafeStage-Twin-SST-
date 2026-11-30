'use strict';
/**
 * 응답 DTO 분리 (공개용 / 행사 운영자용 / 안전관리 담당자용)
 *
 * 원칙: 화면에서 숨기는 방식 금지. 권한이 없는 필드는 서버가 애초에 응답에 넣지 않는다(허용목록 방식 복사).
 *  - 공개(시민): 구역(4방위) 단위 혼잡 수준, 권장 이동 방향, 공식 안내 문구, 데이터 기준시각
 *                → 링크별 밀도·게이트 폭·인력 배치·병목 위치·상세 대응계획 미포함
 *  - 운영자: 자기 기관 행사의 요약 지표, 병목 구간(이름), 개선 조치·필요 인력, 설명, 데이터 상태
 *  - 안전관리 담당자: 운영자 항목 + 링크별 상세 지표, 가정값, 재현 정보(해시·seed·버전), 계획 원문
 */
const LEVEL_KO = { NORMAL: '정상', CAUTION: '주의', HIGH: '위험', CRITICAL: '매우 위험' };
const STATUS_KO = {
  ANALYZED: '분석 완료',
  ASSUMED_FULL_CAPACITY: '관객 수 미확인 → 만석 가정(보수적)',
  NEEDS_VERIFICATION: '데이터 무결성 확인 필요',
  INSUFFICIENT_DATA: '정보 부족',
};
const FLAG_KO = {
  SYNTHETIC_SAMPLE_DATA: '합성 샘플 데이터 사용(실제 관측 아님)',
  PUBLIC_DATA_UNAVAILABLE: '공공데이터 미수신',
  ATTENDANCE_UNKNOWN: '관객 수 미확인',
  DATA_STALE: '데이터 최신성 기준 초과',
  DATA_INTEGRITY_FAILED: '데이터 무결성 검증 실패(격리됨)',
  SIMULATION_HORIZON_EXCEEDED: '시뮬레이션 시간 내 해산 미완료',
};

function nodeMap(venue) { return Object.fromEntries(venue.nodes.map((n) => [n.id, n])); }

function linkLabel(venue, id) {
  const N = nodeMap(venue);
  let m;
  if ((m = id.match(/^vom(\d)$/))) return `스탠드 ${Number(m[1]) + 1}구역 계단 출구`;
  if (id === 'vomFN') return '플로어 북측 출구 통로';
  if (id === 'vomFS') return '플로어 남측 출구 통로';
  if ((m = id.match(/^ring(\d)$/))) return `콘코스 ${Number(m[1]) + 1}↔${((Number(m[1]) + 1) % 8) + 1} 순환통로`;
  if ((m = id.match(/^gate_(G\d)$/))) return N[m[1]]?.label || m[1];
  if ((m = id.match(/^apron_(G\d)$/))) return `${N[m[1]]?.label || m[1]} 앞 진입로`;
  if ((m = id.match(/^plaza([NESW])$/))) return `${m[1]} 광장`;
  if ((m = id.match(/^path_PX([NESW])_(\w+)$/))) return `${m[1]} 광장 → ${N[m[2]]?.label || m[2]} 보행로`;
  return id;
}

const ZONE_KO = { N: '북측', E: '동측', S: '남측', W: '서측' };
function zoneOfLink(venue, link) {
  const N = nodeMap(venue);
  const a = N[link.a]; const b = N[link.b];
  const x = (a.x + b.x) / 2; const z = (a.z + b.z) / 2;
  const deg = (Math.atan2(x, -z) * 180) / Math.PI;
  const d = (deg + 360) % 360;
  if (d >= 315 || d < 45) return 'N';
  if (d < 135) return 'E';
  if (d < 225) return 'S';
  return 'W';
}
const crowdLevel = (rho) => (rho > 2.17 ? '매우 혼잡' : rho > 1.08 ? '혼잡' : '원활');

/** 공개 DTO: 승인된 분석만 사용. 미승인·없음이면 '정보 없음'(안전 상태로 표시하지 않음) */
function toPublic(venue, event, analysis) {
  const base = {
    venue: venue.name,
    officialNotice: '현장 안내요원과 공식 재난안전 안내를 우선 따르십시오. 본 정보는 사전 시뮬레이션 기반 참고 정보입니다.',
  };
  if (!event || !analysis) {
    return { ...base, available: false, message: '승인된 사전 분석 정보가 없습니다. 혼잡 여부를 판단할 수 없으니 현장 안내를 확인하십시오.' };
  }
  const result = JSON.parse(analysis.result_json);
  const used = result.improved || result.baseline;
  const L = Object.fromEntries(venue.links.map((l) => [l.id, l]));
  const zones = { N: 0, E: 0, S: 0, W: 0 };
  for (const lm of used.links) {
    // 외부 보행로·광장만 공개(내부 통로·계단·게이트 상세는 비공개)
    if (!/^(plaza|path_)/.test(lm.id) || lm.closed) continue;
    const z = zoneOfLink(venue, L[lm.id]);
    zones[z] = Math.max(zones[z], lm.maxDensityP95);
  }
  const ordered = Object.entries(zones).sort((a, b) => a[1] - b[1]);
  return {
    ...base,
    available: true,
    event: { title: event.title, endsAt: event.ends_at },
    basedOn: { analyzedAt: new Date(analysis.created_at).toISOString(), approved: true, simulation: true },
    zones: Object.entries(zones).map(([k, v]) => ({ zone: ZONE_KO[k], level: crowdLevel(v) })),
    advice: [
      `공연 종료 직후 ${ZONE_KO[ordered[ordered.length - 1][0]]} 방향이 가장 붐빌 것으로 예상됩니다.`,
      `상대적으로 여유가 예상되는 방향: ${ZONE_KO[ordered[0][0]]}, ${ZONE_KO[ordered[1][0]]}.`,
      '휠체어·유모차 이용자는 계단 대신 안내요원에게 엘리베이터·경사로 동선을 문의하십시오.',
    ],
  };
}

function summaryBlock(venue, r) {
  return {
    level: r.level, levelKo: LEVEL_KO[r.level], status: r.status, statusKo: STATUS_KO[r.status] || r.status,
    flags: r.flags.map((f) => ({ code: f, ko: FLAG_KO[f] || f })),
    summary: r.summary,
    bottlenecks: r.bottlenecks.map((b) => ({ ...b, label: linkLabel(venue, b.id) })),
  };
}

/** 재생용: 대표 실행 시계열 + 시나리오별 유효폭·폐쇄 여부 (밀도 = 인원 / (폭×길이)) */
function withWidths(rep, links) {
  if (!rep) return null;
  return { ...rep, widths: Object.fromEntries(links.map((l) => [l.id, [l.width, l.closed]])) };
}

/** 운영자 DTO */
function toOperator(venue, analysis) {
  const r = JSON.parse(analysis.result_json);
  return {
    id: analysis.id, eventId: analysis.event_id, createdAt: new Date(analysis.created_at).toISOString(),
    approved: analysis.status === 'APPROVED',
    baseline: summaryBlock(venue, r.baseline),
    improved: r.improved ? summaryBlock(venue, r.improved) : null,
    steps: r.steps,
    explanation: r.explanation,
    demand: { attendance: r.demand.attendance, source: r.demand.attendanceSource, flags: r.demand.flags },
    // 3D 재생용: 링크별 인원 시계열(대표 실행). 내부 통로 밀도는 운영자 본인 행사이므로 제공
    playback: {
      baseline: withWidths(r.baseline.representative, r.baseline.links),
      improved: r.improved ? withWidths(r.improved.representative, r.improved.links) : null,
    },
    disclaimer: '시뮬레이션 결과이며 실제 관측값이 아닙니다. 공식 대피·통제·행사 변경은 권한 있는 담당자의 승인이 필요합니다.',
  };
}

/** 안전관리 담당자 DTO (상세) */
function toOfficer(venue, analysis, event) {
  const r = JSON.parse(analysis.result_json);
  const withLabels = (links) => links.map((l) => ({ ...l, label: linkLabel(venue, l.id) }));
  return {
    ...toOperator(venue, analysis),
    detail: {
      baselineLinks: withLabels(r.baseline.links),
      improvedLinks: r.improved ? withLabels(r.improved.links) : null,
      thresholds: r.baseline.thresholds,
      assumptions: r.demand.assumptions,
      estimates: r.demand.estimates,
      plan: JSON.parse(event.plan_json),
      improvedPlan: r.improvedPlan,
      reproducibility: {
        algorithmVersion: analysis.algorithm_version, seed: analysis.seed,
        inputHash: analysis.input_hash, resultHash: analysis.result_hash,
      },
    },
  };
}

/** 3D 모델(공개 가능 수준): 노드 위치·종류, 링크 연결. 폭·최대폭·용량 등 운영 상세는 제외 */
function venueGeometryPublic(venue) {
  return {
    id: venue.id, name: venue.name, disclaimer: venue.disclaimer,
    nodes: venue.nodes.map((n) => ({ id: n.id, kind: n.kind, x: n.x, z: n.z, label: n.label })),
    links: venue.links.map((l) => ({ id: l.id, a: l.a, b: l.b, type: l.type })),
  };
}

/** 권한자용 3D 모델: 폭·길이 포함 (밀도 → 시각화 폭) */
function venueGeometryDetail(venue) {
  const g = venueGeometryPublic(venue);
  g.links = venue.links.map((l) => ({ id: l.id, a: l.a, b: l.b, type: l.type, width: l.width, length: l.length, label: linkLabel(venue, l.id) }));
  g.gates = venue.gates;
  return g;
}

function toEventDto(e) {
  return { id: e.id, venueId: e.venue_id, title: e.title, startsAt: e.starts_at, endsAt: e.ends_at, expectedAttendance: e.expected_attendance };
}

module.exports = { toPublic, toOperator, toOfficer, toEventDto, venueGeometryPublic, venueGeometryDetail, linkLabel, LEVEL_KO };
