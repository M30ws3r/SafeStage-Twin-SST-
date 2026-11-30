'use strict';
/**
 * 합성(SYNTHETIC) 샘플 생성기 — 실제 공공데이터가 아님
 * 공공데이터 "한국체육산업개발주식회사_올림픽공원 차량입출차, 공연, 날씨정보 등 연계 데이터"(오픈API, 15164822)의
 * 형태(일자·시간대·입출차·공연·날씨)를 모사한 개발·테스트용 데이터. 값은 seed 고정 난수로 생성되며
 * 분석 결과에는 SYNTHETIC_SAMPLE_DATA 플래그가 붙는다. 실제 수치는 API 활용신청 후 scripts/fetch-public-data.js 로 수집.
 */
const fs = require('node:fs');
const path = require('node:path');
const { makeRng } = require('../server/sim/prng');

const rng = makeRng(15164822);
const records = [];
const start = Date.UTC(2025, 9, 3); // 2025-10-03 (13주)
const perfDays = new Set([3, 4, 5, 11, 12, 18, 19, 25, 26, 31, 32, 39, 40, 46, 47, 53, 54, 60, 61, 67, 68, 74, 75, 81, 82, 88, 89]);
for (let d = 0; d < 91; d += 1) {
  const date = new Date(start + d * 86400000).toISOString().slice(0, 10);
  const perf = perfDays.has(d);
  for (let h = 0; h < 24; h += 1) {
    const base = h >= 7 && h <= 21 ? 60 + 40 * Math.sin(((h - 7) / 14) * Math.PI) : 6;
    const preShow = perf && h >= 15 && h <= 19 ? 260 + 120 * Math.exp(-((h - 17.5) ** 2) / 2) : 0;
    const postShow = perf && h >= 21 && h <= 23 ? 380 * Math.exp(-((h - 21.6) ** 2) / 0.8) : 0;
    records.push({
      date, hour: h,
      carsIn: Math.max(0, Math.round(base + preShow + rng.normal(0, 8))),
      carsOut: Math.max(0, Math.round(base * 0.9 + postShow + rng.normal(0, 8))),
      performance: perf ? 'SAMPLE 대형 콘서트(합성)' : null,
      venue: perf ? 'KSPO DOME' : null,
      tempC: +(8 - d * 0.12 + 6 * Math.sin(((h - 9) / 24) * 2 * Math.PI) + rng.normal(0, 1)).toFixed(1),
      rainMm: rng.next() < 0.06 ? +rng.uniform(0.5, 6).toFixed(1) : 0,
    });
  }
}
const out = {
  datasetId: '15164822',
  datasetName: '한국체육산업개발주식회사_올림픽공원 차량입출차, 공연, 날씨정보 등 연계 데이터 (형식 모사 합성 샘플 — 실제 데이터 아님)',
  isSynthetic: true,
  generatedAt: '2026-11-28T00:00:00+09:00',
  records,
};
const file = path.join(__dirname, '..', 'data', 'samples', 'olympicpark_hourly_SYNTHETIC.json');
fs.writeFileSync(file, JSON.stringify(out));
console.log(`wrote ${records.length} records -> ${path.relative(process.cwd(), file)}`);
