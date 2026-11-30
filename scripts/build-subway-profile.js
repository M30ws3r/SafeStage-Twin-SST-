'use strict';
/**
 * 실데이터(지하철) → KSPO DOME 주변 역 퇴장 시간대 프로파일 (새 파일)
 *
 * 입력(_work/raw, Git 미포함 — 출처·해시는 _work/raw/MANIFEST.json):
 *  - 서울교통공사_역별 일별 시간대별 승하차인원 정보 (서울 열린데이터광장 OA-12921, 파일데이터) 2025 추출본
 *  - 서울교통공사_9호선 2_3단계 역별일별시간대별승하차인원 (서울 열린데이터광장 OA-22441, 파일데이터) 2025 추출본
 *  - 서울교통공사_1_8호선 개집표기 시설물 현황 (서울 열린데이터광장 OA-13294, 파일데이터) 추출본
 *  - 서울시 역사마스터 정보 (서울 열린데이터광장 OA-21232) — 역 좌표
 * 출력: data/derived/subway_olympicpark_2025.json (요약 통계만, 공공누리 1유형 출처표시)
 *
 * 방법(고정 규칙, 결과를 보고 바꾸지 않음):
 *  - 저녁 퇴장 시간대 = 20~24시 승차(9호선은 '순승차')
 *  - 평상일(quiet day) = 올림픽공원역(5+9호선) 20~24시 승차 합이 "평일 중앙값의 2배" 이하인 날
 *  - 평상 기준선 = 평상일의 역·시간대별 중앙값 (평일/주말 따로, 주말 평상일 8일 미만이면 전체 평상일 사용)
 *  - 급증일(surge day) = 올림픽공원역 20~24시 승차가 기준선 + 1,500명 이상 많은 날
 *  - 급증일 초과 승차(=그날 승차 − 기준선)의 역별 비중 = 퇴장 인파의 역 분담 실측치
 * 한계: 공휴일을 따로 구분하지 않음. 급증 원인이 공연인지는 15164822(오픈API) 공연 정보와 결합해야 확정됨.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const RAW = path.join(ROOT, '_work', 'raw');
const OUT = path.join(ROOT, 'data', 'derived', 'subway_olympicpark_2025.json');

// KSPO DOME 좌표(위키백과 KSPO Dome 문서 표기값) — 거리 계산 기준점
const VENUE_LATLON = { lat: 37.51916, lon: 127.127514, source: 'Wikipedia "KSPO Dome" infobox (37.51916, 127.127514)' };

const STATIONS = {
  O5: { name: '올림픽공원(한국체대)', line: '5호선', code: '2556' },
  O9: { name: '올림픽공원(한국체대)', line: '9호선', code: '4136' },
  M8: { name: '몽촌토성(평화의문)', line: '8호선', code: '2814' },
  H9: { name: '한성백제', line: '9호선', code: '4135' },
  B5: { name: '방이', line: '5호선', code: '2557' },
};
const HOURS = [20, 21, 22, 23];

function readCsv(file) {
  const t = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const lines = t.split(/\r?\n/).filter(Boolean);
  const parse = (l) => {
    const out = []; let cur = ''; let q = false;
    for (const ch of l) {
      if (q) { if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur); return out;
  };
  const [h, ...rows] = lines.map(parse);
  return { h, rows };
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };
const isWeekend = (d) => { const w = new Date(`${d}T00:00:00Z`).getUTCDay(); return w === 0 || w === 6; };
const meters = (a, b) => {
  const R = 6371000; const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad) * R;
  const z = -(b.lat - a.lat) * rad * R; // 남쪽이 +z (3D 뷰 좌표계와 동일: 북쪽 = -z)
  return { x: Math.round(x), z: Math.round(z), dist: Math.round(Math.hypot(x, z)) };
};

function main() {
  const f58 = fs.readdirSync(RAW).find((f) => f.startsWith('OA-12921_2025'));
  const f9 = fs.readdirSync(RAW).find((f) => f.startsWith('OA-22441_2025'));
  const fGate = fs.readdirSync(RAW).find((f) => f.startsWith('OA-13294_'));
  const fMaster = fs.readdirSync(RAW).find((f) => f.startsWith('OA-21232'));
  if (!f58 || !f9) throw new Error('_work/raw 에 지하철 추출본이 없습니다');

  // day -> station -> [20..23시 승차]
  const v = {};
  const a = readCsv(path.join(RAW, f58));
  const codeOf58 = { 2556: 'O5', 2557: 'B5', 2814: 'M8' };
  for (const r of a.rows) {
    if (r[5] !== '승차' || !codeOf58[r[3]]) continue;
    (v[r[1]] ||= {})[codeOf58[r[3]]] = HOURS.map((hh) => Number(r[a.h.indexOf(`${hh}-${hh + 1}시간대`)]));
  }
  const b = readCsv(path.join(RAW, f9));
  const codeOf9 = { 4136: 'O9', 4135: 'H9' };
  for (const r of b.rows) {
    if (r[5] !== '순승차' || !codeOf9[r[3]]) continue;
    (v[r[1]] ||= {})[codeOf9[r[3]]] = HOURS.map((hh) => Number(r[b.h.indexOf(`${String(hh).padStart(2, '0')}시-${String(hh + 1).padStart(2, '0')}시`)]));
  }
  const days = Object.keys(v).filter((d) => Object.keys(STATIONS).every((s) => v[d][s])).sort();
  const sum = (x) => x.reduce((p, c) => p + c, 0);
  const olympic = (d) => sum(v[d].O5) + sum(v[d].O9);

  const weekdayMed = median(days.filter((d) => !isWeekend(d)).map(olympic));
  const quiet = days.filter((d) => olympic(d) <= 2 * weekdayMed);
  const baseline = {};
  for (const type of ['weekday', 'weekend']) {
    let pool = quiet.filter((d) => isWeekend(d) === (type === 'weekend'));
    const fallback = pool.length < 8;
    if (fallback) pool = quiet;
    baseline[type] = { quietDays: pool.length, fallbackToAllQuietDays: fallback, byStation: {} };
    for (const s of Object.keys(STATIONS)) baseline[type].byStation[s] = HOURS.map((_, i) => median(pool.map((d) => v[d][s][i])));
  }

  const surge = [];
  for (const d of days) {
    const base = baseline[isWeekend(d) ? 'weekend' : 'weekday'].byStation;
    const excess = {}; let olyEx = 0;
    for (const s of Object.keys(STATIONS)) {
      excess[s] = HOURS.map((_, i) => Math.max(0, v[d][s][i] - base[s][i]));
      if (s === 'O5' || s === 'O9') olyEx += sum(excess[s]);
    }
    if (olyEx >= 1500) {
      const total = Object.values(excess).reduce((p, e) => p + sum(e), 0);
      const peakIdx = HOURS.map((_, i) => Object.values(excess).reduce((p, e) => p + e[i], 0));
      const pk = peakIdx.indexOf(Math.max(...peakIdx));
      surge.push({ date: d, weekend: isWeekend(d), excessTotal: total, peakHour: `${HOURS[pk]}-${HOURS[pk] + 1}시`, peakHourExcess: peakIdx[pk],
        byStation: Object.fromEntries(Object.entries(excess).map(([s, e]) => [s, sum(e)])) });
    }
  }
  const shareAgg = Object.fromEntries(Object.keys(STATIONS).map((s) => [s, 0]));
  for (const x of surge) for (const s of Object.keys(STATIONS)) shareAgg[s] += x.byStation[s];
  const shareTotal = sum(Object.values(shareAgg));
  const excessShare = Object.fromEntries(Object.entries(shareAgg).map(([s, n]) => [s, +(n / shareTotal).toFixed(3)]));

  // 개찰구 수 (OA-13294) — 9호선은 해당 데이터에 없음
  const gates = {};
  if (fGate) {
    const g = readCsv(path.join(RAW, fGate));
    for (const r of g.rows) {
      const s = { 2556: 'O5', 2557: 'B5', 2814: 'M8' }[r[2]];
      if (!s) continue;
      const nums = r.slice(4).map(Number);
      gates[s] = { total: sum(nums), accessible: Number(r[g.h.indexOf('우대자용개집표기')]), file: fGate };
    }
  }
  // 좌표 (OA-21232)
  const coords = {};
  if (fMaster) {
    const m = readCsv(path.join(RAW, fMaster));
    const idOf = { 2556: 'O5', 4136: 'O9', 2814: 'M8', 4135: 'H9', 2557: 'B5' };
    for (const r of m.rows) {
      const s = idOf[r[0]]; if (!s) continue;
      const p = { lat: Number(r[3]), lon: Number(r[4]) };
      coords[s] = { ...p, ...meters(VENUE_LATLON, p) };
    }
  }

  // 올림픽공원역(5+9호선) 시간당 최대 승차 실적 (18~24시) — 역의 '실측 처리 실적' (실제 용량은 이 값 이상)
  let maxHourly = { date: null, hour: null, boardings: 0 };
  const H2 = [18, 19, 20, 21, 22, 23];
  const hourly = {};
  for (const r of a.rows) if (r[3] === '2556' && r[5] === '승차') for (const hh of H2) hourly[`${r[1]}|${hh}`] = (hourly[`${r[1]}|${hh}`] || 0) + Number(r[a.h.indexOf(`${hh}-${hh + 1}시간대`)]);
  for (const r of b.rows) if (r[3] === '4136' && r[5] === '순승차') for (const hh of H2) hourly[`${r[1]}|${hh}`] = (hourly[`${r[1]}|${hh}`] || 0) + Number(r[b.h.indexOf(`${String(hh).padStart(2, '0')}시-${String(hh + 1).padStart(2, '0')}시`)]);
  for (const [k, n] of Object.entries(hourly)) if (n > maxHourly.boardings) { const [d, hh] = k.split('|'); maxHourly = { date: d, hour: `${hh}-${Number(hh) + 1}시`, boardings: n }; }

  const out = {
    generatedBy: 'scripts/build-subway-profile.js',
    sources: [
      '서울교통공사_역별 일별 시간대별 승하차인원 정보 (서울 열린데이터광장 OA-12921, 파일데이터), 2025',
      '서울교통공사_9호선 2_3단계 역별일별시간대별승하차인원 (서울 열린데이터광장 OA-22441, 파일데이터), 2025',
      '서울교통공사_1_8호선 개집표기 시설물 현황 (서울 열린데이터광장 OA-13294, 파일데이터)',
      '서울시 역사마스터 정보 (서울 열린데이터광장 OA-21232)',
    ],
    license: '공공누리 제1유형(출처표시) — 서울특별시, 서울교통공사',
    venue: VENUE_LATLON,
    stations: Object.fromEntries(Object.entries(STATIONS).map(([s, info]) => [s, { ...info, coord: coords[s] || null, gates: gates[s] || null }])),
    method: {
      window: '20~24시 승차(9호선 순승차)', quietRule: '올림픽공원역(5+9) 20~24시 승차 ≤ 평일 중앙값×2', weekdayMedianOlympic: weekdayMed,
      surgeRule: '올림픽공원역(5+9) 20~24시 초과승차 ≥ 1,500명', holidaysNotSeparated: true,
    },
    days: days.length,
    baseline,
    maxHourlyOlympicBoardings: maxHourly,
    surgeDays: surge.length,
    surgeWeekend: surge.filter((x) => x.weekend).length,
    excessShareByStation: excessShare,
    surgeExcessMedian: median(surge.map((x) => x.excessTotal)),
    surgeExcessMax: Math.max(...surge.map((x) => x.excessTotal)),
    surgePeakHourExcessMedian: median(surge.map((x) => x.peakHourExcess)),
    surgePeakHourMode: Object.entries(surge.reduce((m, x) => ((m[x.peakHour] = (m[x.peakHour] || 0) + 1), m), {})).sort((p, q) => q[1] - p[1])[0]?.[0] ?? null,
    surge,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  return out;
}

if (require.main === module) {
  const o = main();
  console.log(JSON.stringify({ days: o.days, surgeDays: o.surgeDays, surgeWeekend: o.surgeWeekend, excessShareByStation: o.excessShareByStation,
    surgeExcessMedian: o.surgeExcessMedian, surgeExcessMax: o.surgeExcessMax, peakMedian: o.surgePeakHourExcessMedian, peakMode: o.surgePeakHourMode,
    maxHourly: o.maxHourlyOlympicBoardings, stations: o.stations }, null, 1));
}
module.exports = { main };
