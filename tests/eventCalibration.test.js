'use strict';
const test = require('node:test');
const assert = require('node:assert');
const cal = require('../data/derived/event_calibration_2025.json');
const { buildKspoDomeV2 } = require('../server/sim/venues/kspoDomeV2');

test('15164822 품질 점검: 명세 항목 누락과 저커버리지 월이 기록된다', () => {
  assert.strictEqual(cal.dataQuality.records, 7803);
  assert.strictEqual(cal.dataQuality.titleParsed, cal.dataQuality.records);
  assert.ok(cal.dataQuality.lowCoverageMonths.every((m) => cal.dataQuality.monthlyCoverage[m].coverage < 0.9));
});

test('공연일↔지하철 급증일 결합 결과가 일관적이다', () => {
  const m = cal.matchWithSubwaySurge;
  assert.strictEqual(m.both + m.eventOnly, cal.eventDays);
  assert.ok(m.matchRate > 0 && m.matchRate <= 1);
  const r = cal.subwayRatio.attendance10kPlus;
  assert.ok(r.q25 <= r.median && r.median <= r.q75);
});

test('v2 수단분담: 지하철 = 실측 중앙값, 합계 1', () => {
  const v = buildKspoDomeV2();
  assert.strictEqual(v.modeShareDefault.subway, +cal.subwayRatio.attendance10kPlus.median.toFixed(3));
  const sum = Object.values(v.modeShareDefault).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 0.01);
});
