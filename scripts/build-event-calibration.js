'use strict';
/**
 * 실데이터 결합 보정 (새 파일)
 *  15164822(오픈API) 한국체육산업개발주식회사_올림픽공원 차량입출차, 공연, 날씨정보 등 연계 데이터 (2025, 시간별 7,803건)
 *   × 서울교통공사 지하철 승하차(OA-12921·OA-22441, 파일데이터) 급증일 분석(data/derived/subway_olympicpark_2025.json)
 *   × 서울시 정류장마스터 정보(OA-21231) KSPO DOME 반경 700m 정류장
 *
 * 산출: data/derived/event_calibration_2025.json
 *  - 공연일 ↔ 지하철 급증일 일치율
 *  - 지하철 이용 비율 실측 = 그날 지하철 초과승차(20~24시, 주변 5개 역) ÷ 그날 공연관람객수(시간별 값 중 최대)
 *  - 데이터 품질 점검 결과 (명세와 실제 응답의 차이, 월별 결측)
 * 고정 규칙: 비율은 중앙값·사분위만 사용(평균 미사용), 관람객 1만 명 이상 공연일을 대형 공연 기준으로 별도 산출.
 * 한계: 공연관람객수는 같은 시간대 올림픽공원 내 공연 합계로 보이며(공연명이 쉼표로 묶여 있음), 공연장별 분리는 불가.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const RAW = path.join(ROOT, '_work', 'raw');
const OUT = path.join(ROOT, 'data', 'derived', 'event_calibration_2025.json');
const VENUE = { lat: 37.51916, lon: 127.127514 };

function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i += 1; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const [h, ...rest] = rows.filter((r) => r.length > 1);
  return rest.map((r) => Object.fromEntries(h.map((k, i) => [k.replace(/^﻿/, ''), r[i] ?? ''])));
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const quant = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(p * (s.length - 1))] : null; };
const r3 = (x) => (x == null ? null : +x.toFixed(3));
const local = (p) => {
  const R = 6371000; const k = Math.PI / 180;
  const x = (p.lon - VENUE.lon) * k * Math.cos(((p.lat + VENUE.lat) / 2) * k) * R; const z = -(p.lat - VENUE.lat) * k * R;
  return { x: Math.round(x), z: Math.round(z), dist: Math.round(Math.hypot(x, z)) };
};

function main() {
  const recs = parseCsv(fs.readFileSync(path.join(RAW, 'kcisa_15164822', 'records.csv'), 'utf8'));
  const subway = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'derived', 'subway_olympicpark_2025.json'), 'utf8'));

  // 1) 데이터 품질 점검
  const re = /^공연명:([\s\S]*),공연관람객수:(\d+)\s*$/;
  const monthly = {};
  let titleParsed = 0; let descFilled = 0;
  const day = {};
  for (const r of recs) {
    const m = re.exec(r.TITLE || '');
    if (r.DESCRIPTION) descFilled += 1;
    const mon = (r.ISSUED_DATE || '').slice(0, 7); monthly[mon] = (monthly[mon] || 0) + 1;
    if (!m) continue;
    titleParsed += 1;
    const n = Number(m[2]); const d = r.ISSUED_DATE.slice(0, 10); const hh = Number(r.ISSUED_DATE.slice(11, 13));
    if (n > 0) { const x = (day[d] ||= { attendance: 0, hours: [] }); x.attendance = Math.max(x.attendance, n); x.hours.push(hh); }
  }
  const daysInMonth = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  const coverage = Object.fromEntries(Object.entries(monthly).sort().map(([ym, n]) => [ym, { records: n, expectedHourly: daysInMonth(ym) * 24, coverage: r3(n / (daysInMonth(ym) * 24)) }]));
  const lowCoverage = Object.entries(coverage).filter(([, v]) => v.coverage < 0.9).map(([k]) => k);

  // 2) 공연일 ↔ 지하철 급증일
  const surge = Object.fromEntries(subway.surge.map((s) => [s.date, s]));
  const eventDays = Object.keys(day).sort();
  const both = eventDays.filter((d) => surge[d]);
  const eventOnly = eventDays.filter((d) => !surge[d]);
  const surgeOnly = Object.keys(surge).filter((d) => !day[d]).sort();
  const ratios = both.map((d) => surge[d].excessTotal / day[d].attendance);
  const big = both.filter((d) => day[d].attendance >= 10000);
  const ratiosBig = big.map((d) => surge[d].excessTotal / day[d].attendance);
  const endHour = {};
  for (const d of eventDays) { const e = Math.max(...day[d].hours) + 1; endHour[e] = (endHour[e] || 0) + 1; }

  // 3) 주변 버스정류장 (OA-21231)
  const busFile = fs.readdirSync(RAW).find((f) => f.startsWith('OA-21231_'));
  const stops = busFile ? parseCsv(fs.readFileSync(path.join(RAW, busFile), 'utf8')).map((s) => ({
    id: s['정류장_ID'], name: s['정류장_명칭'], ars: s['정류장_번호'], lat: Number(s['위도']), lon: Number(s['경도']),
  })).map((s) => ({ ...s, ...local(s) })).sort((a, b) => a.dist - b.dist) : [];

  const out = {
    generatedBy: 'scripts/build-event-calibration.js',
    sources: [
      '15164822(오픈API) 한국체육산업개발주식회사_올림픽공원 차량입출차, 공연, 날씨정보 등 연계 데이터 — 문화공공데이터광장 api.kcisa.kr/openapi/API_CPM_009, 2025년 7,803건',
      ...subway.sources,
      '서울시 정류장마스터 정보 (서울 열린데이터광장 OA-21231)',
    ],
    dataQuality: {
      records: recs.length,
      titleParsed,
      descriptionFilled: descFilled,
      note: descFilled === 0
        ? 'API 명세·샘플에는 DESCRIPTION 에 주차대수·방문객·기온·강수량·습도가 있으나, 실제 응답 7,803건 모두 DESCRIPTION 이 비어 있음 → 차량 입출차·날씨 값은 이 API 로는 확보 불가(공연명·공연관람객수만 TITLE 에 존재)'
        : null,
      monthlyCoverage: coverage,
      lowCoverageMonths: lowCoverage,
    },
    eventDays: eventDays.length,
    matchWithSubwaySurge: { both: both.length, eventOnly: eventOnly.length, surgeOnly: surgeOnly.length, matchRate: r3(both.length / eventDays.length) },
    surgeOnlyInLowCoverageMonths: surgeOnly.filter((d) => lowCoverage.includes(d.slice(0, 7))).length,
    subwayRatio: {
      definition: '지하철 초과승차(20~24시, 올림픽공원·몽촌토성·한성백제·방이) ÷ 공연관람객수(그날 시간별 최대)',
      all: { n: ratios.length, median: r3(median(ratios)), q25: r3(quant(ratios, 0.25)), q75: r3(quant(ratios, 0.75)) },
      attendance10kPlus: { n: ratiosBig.length, median: r3(median(ratiosBig)), q25: r3(quant(ratiosBig, 0.25)), q75: r3(quant(ratiosBig, 0.75)) },
    },
    eventEndHourDistribution: endHour,
    busStopsNear: stops.slice(0, 8),
    days: eventDays.map((d) => ({ date: d, attendance: day[d].attendance, endHour: Math.max(...day[d].hours) + 1, subwayExcess: surge[d]?.excessTotal ?? null })),
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  return out;
}

if (require.main === module) {
  const o = main();
  const { days, busStopsNear, ...head } = o;
  console.log(JSON.stringify({ ...head, busStopsNear: busStopsNear.slice(0, 4).map((s) => `${s.name}(${s.ars}) ${s.dist}m`) }, null, 1));
}
module.exports = { main };
