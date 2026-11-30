'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildKspoDomeV2 } = require('../server/sim/venues/kspoDomeV2');
const { VENUES } = require('../server/sim/venues/kspoDome');
const profile = require('../data/derived/subway_olympicpark_2025.json');

test('v2: 실측 프로파일이 있으면 지하철 목적지가 올림픽공원역 하나로 보정된다', () => {
  const v = buildKspoDomeV2();
  assert.ok(v);
  const subway = v.nodes.filter((n) => n.kind === 'sink' && n.mode === 'subway');
  assert.deepStrictEqual(subway.map((n) => n.id), ['D_SUB_OP']);
  assert.ok(v.links.every((l) => l.a !== 'D_SUB2' && l.b !== 'D_SUB2'));
});

test('v2: 역 유효용량 = min(개찰구 상한, 실측 최대 승차) − 평상시 승차, 양수', () => {
  const c = buildKspoDomeV2().calibration.station;
  const expected = Math.min(c.gateCapPps, profile.maxHourlyOlympicBoardings.boardings / 3600) - c.backgroundPps;
  assert.ok(Math.abs(c.sinkCapPps - expected) < 0.01);
  assert.ok(c.sinkCapPps > 0);
});

test('v2: 역까지 거리는 좌표 기반(300~600m)이고 v1 은 변경되지 않는다', () => {
  const c = buildKspoDomeV2().calibration.station;
  assert.ok(c.distanceM > 300 && c.distanceM < 600);
  assert.ok(VENUES['kspo-dome'].nodes.some((n) => n.id === 'D_SUB2'));
});

test('실측 프로파일: 역별 초과승차 비중 합이 1', () => {
  const s = Object.values(profile.excessShareByStation).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(s - 1) < 0.01);
});
