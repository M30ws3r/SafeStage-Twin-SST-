'use strict';
/**
 * 공개 시연용 정적 데모 데이터 생성 v2 (새 파일) — 외부 지하철 동선을 2025년 실데이터로 보정한 공연장 모델 v2 사용
 *  - v1(build-static-demo.js)은 비교용으로 그대로 둔다. 데모 화면 코드(site/js/demo.js)는 수정하지 않고
 *    시나리오 설명·데이터 안내 문구에 실측 근거를 담는다.
 *  - 실측 근거 파일 data/derived/subway_olympicpark_2025.json 은 scripts/build-subway-profile.js 가 만든다.
 *
 * - 프로토타입의 실제 엔진(server/sim/optimizer → engine)과 DTO(server/dto.toOperator)를 그대로 호출해
 *   site/data/scenarios.json 을 만든다. 결과값을 손으로 쓰거나 고치지 않는다(결과 조작 금지).
 * - 입력은 가상 행사 + 합성(SYNTHETIC) 샘플 데이터뿐이다. 계정·비밀번호·키·개인정보·DB 를 포함하지 않는다.
 * - 정적 사이트에는 로그인·승인·감사로그 같은 서버 기능이 없다(README 에 명시). 인증 시스템으로 소개하지 않는다.
 *
 * 실행: node scripts/build-static-demo.js
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { buildKspoDomeV2 } = require('../server/sim/venues/kspoDomeV2');
const { optimize } = require('../server/sim/optimizer');
const { ALGORITHM_VERSION } = require('../server/sim/engine');
const { estimateDemand } = require('../server/data/demand');
const { explain } = require('../server/ai/advisor');
const { toOperator, venueGeometryDetail } = require('../server/dto');
const { stableStringify, DEFAULT_SEED } = require('../server/services/analysis');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'site', 'data');
const venue = buildKspoDomeV2();
if (!venue) { console.error('data/derived/subway_olympicpark_2025.json 이 없습니다. scripts/build-subway-profile.js 를 먼저 실행하세요.'); process.exit(1); }
const cal = venue.calibration;
const fmt = (n) => Math.round(n).toLocaleString('ko-KR');
const REAL = `2025년 실데이터 보정: 지하철 이용 ${(100 * cal.modeShare.subway).toFixed(0)}%(15164822×지하철 승차 결합 실측), 올림픽공원역 유효 처리용량 초당 ${cal.station.sinkCapPps}명(시간당 최대 승차 실적 ${fmt(cal.station.observedMaxHourly.boardings)}명 기준)`;



const SCENARIOS = [
  {
    id: 'base',
    title: '시나리오 A — 기본 운영계획 (관객 15,000명)',
    note: `주출입구 4곳 개방, 보조출입구 2곳 폐쇄, 전 구역 동시 퇴장 · ${REAL}`,
    attendance: 15000, usePublic: false, plan: {},
  },
  {
    id: 'g1-closed',
    title: '시나리오 B — 북측 주출입구 공사로 폐쇄',
    note: '시나리오 A 에서 북측 주출입구(G1)만 닫힌 경우',
    attendance: 15000, usePublic: false, plan: { gates: { G1: { open: false } } },
  },
  {
    id: 'unknown',
    title: '시나리오 C — 관객 수 미확인 (보수적 만석 가정)',
    note: '판매 좌석 수와 공공데이터가 모두 없을 때: 위험을 낮춰 보지 않도록 수용인원(만석)으로 가정',
    attendance: null, usePublic: false, plan: {},
  },
];

(async () => {
  const out = {
    generatedBy: 'scripts/build-static-demo-v2.js',
    algorithmVersion: ALGORITHM_VERSION,
    seed: DEFAULT_SEED,
    dataNotice: `가상 행사의 시뮬레이션 결과입니다(실제 관측값 아님). 공연장 밖 동선은 2025년 공공데이터 실측으로 보정했습니다: ① 15164822(오픈API) 공연일 ${cal.event.eventDays}일 중 ${(100 * cal.event.matchWithSubwaySurge.matchRate).toFixed(0)}%가 지하철 저녁 승차 급증일과 일치 ② 관객 1만 명 이상 공연일의 지하철 이용 비율 중앙값 ${(100 * cal.event.subwayRatio.attendance10kPlus.median).toFixed(0)}%(사분위 ${(100 * cal.event.subwayRatio.attendance10kPlus.q25).toFixed(0)}~${(100 * cal.event.subwayRatio.attendance10kPlus.q75).toFixed(0)}%)를 모델에 반영 ③ 급증 승차의 ${(100 * (cal.excessShareByStation.O5 + cal.excessShareByStation.O9)).toFixed(1)}%가 올림픽공원역(5·9호선) ④ 역 유효 처리용량은 시간당 최대 승차 실적 ${fmt(cal.station.observedMaxHourly.boardings)}명 기준. 데이터 품질 점검: 15164822 응답 ${fmt(cal.event.dataQuality.records)}건 모두 명세상 주차대수·기온 항목(DESCRIPTION)이 비어 있었고 2025년 11~12월은 시간별 기록이 40% 미만이었습니다(공연일과 지하철 급증일이 어긋난 ${cal.event.matchWithSubwaySurge.surgeOnly}일 중 ${cal.event.surgeOnlyInLowCoverageMonths}일이 이 기간 → 공연 기록 누락 가능성). 공연장 내부는 개념 모델이며 개찰구 처리량·주차 처리량은 가정값입니다.`,
    publicDataRef: '15164822(오픈API) 한국체육산업개발주식회사_올림픽공원 차량입출차, 공연, 날씨정보 등 연계 데이터; 서울교통공사 역별 일별 시간대별 승하차인원(OA-12921, 파일데이터); 서울교통공사 9호선 2_3단계 역별일별시간대별승하차인원(OA-22441, 파일데이터); 서울교통공사 1_8호선 개집표기 시설물 현황(OA-13294, 파일데이터); 서울시 역사마스터 정보(OA-21232); 서울시 정류장마스터 정보(OA-21231) — 서울 열린데이터광장 자료는 공공누리 1유형',
    calibration: cal,
    model: venueGeometryDetail(venue),
    scenarios: [],
  };

  for (const s of SCENARIOS) {
    // v2: 15164822 실제 응답에는 차량 입출차(DESCRIPTION)가 비어 있어 '입차 대수 → 관객 수' 추정 경로를 쓰지 않는다(합성 샘플 미사용).
    //     관객 수는 운영자 입력(판매 좌석) 또는 미확인 시 만석 가정. 지하철 이용 비율은 15164822×지하철 결합 실측치를 모델에 반영.
    const demand = s.attendance
      ? { attendance: s.attendance, attendanceSource: 'operator', estimates: [{ source: 'operator', value: s.attendance }], flags: [], assumptions: {} }
      : estimateDemand({ venue, operatorAttendance: null, publicSummary: null, similarDate: null });
    const ctx = { attendance: demand.attendance, attendanceSource: demand.attendanceSource, dataFlags: [...new Set(demand.flags)] };
    const t0 = Date.now();
    const opt = optimize(venue, s.plan, ctx, { seed: DEFAULT_SEED });
    const explanation = await explain(opt, { externalLlm: 'off' });
    const result = {
      baseline: opt.baseline,
      improved: opt.steps.length ? opt.improved : null,
      improvedPlan: opt.steps.length ? opt.improvedPlan : null,
      steps: opt.steps,
      explanation,
      demand,
    };
    const resultHash = crypto.createHash('sha256').update(stableStringify(result)).digest('hex');
    // 서버와 동일한 운영자 DTO 변환을 재사용(정적 데모 전용 필드 가공 없음)
    const dto = toOperator(venue, {
      id: 0, event_id: 0, created_at: Date.UTC(2026, 10, 29), status: 'DRAFT', result_json: JSON.stringify(result),
    });
    // DTO 의 id/eventId(서버 DB 키, 정적 데모에서는 의미 없음)는 빼고 시나리오 id 를 사용
    const { id: _dbId, eventId: _evId, approved: _ap, ...rest } = dto;
    out.scenarios.push({ ...rest, id: s.id, title: s.title, note: s.note, plan: s.plan, resultHash });
    console.log(`${s.id}: ${dto.baseline.levelKo} → ${dto.improved ? dto.improved.levelKo : '(개선 조치 없음)'} · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'scenarios.json'), JSON.stringify(out));
  console.log(`wrote ${path.relative(ROOT, path.join(OUT_DIR, 'scenarios.json'))}`);

  // 프로토타입 화면 자산을 그대로 복사(3D 뷰·스타일 단일 출처 유지). 정적 호스팅용으로 three 경로만 상대경로로 바꾼다.
  const SITE = path.join(ROOT, 'site');
  fs.mkdirSync(path.join(SITE, 'js'), { recursive: true });
  fs.mkdirSync(path.join(SITE, 'vendor', 'three'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'public', 'app.css'), path.join(SITE, 'app.css'));
  const view = fs.readFileSync(path.join(ROOT, 'public', 'js', 'view3d.js'), 'utf8')
    .replace("from '/vendor/three/three.module.js'", "from '../vendor/three/three.module.js'");
  if (!view.includes("'../vendor/three/three.module.js'")) throw new Error('view3d.js three import not found');
  fs.writeFileSync(path.join(SITE, 'js', 'view3d.js'), view);
  const threeDir = path.join(ROOT, 'node_modules', 'three');
  for (const f of ['build/three.module.js', 'build/three.core.js', 'LICENSE']) {
    fs.copyFileSync(path.join(threeDir, f), path.join(SITE, 'vendor', 'three', path.basename(f)));
  }
  console.log('copied app.css, js/view3d.js, vendor/three/*');
})();
