'use strict';
/** 정량 위험도 엔진 검증: 결정성(재현), 보존, 기본도, 판정 규칙, 개선안 탐색 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { VENUES } = require('../server/sim/venues/kspoDome');
const { analyze, weidmann, losOf, releaseCdf } = require('../server/sim/engine');
const { optimize } = require('../server/sim/optimizer');

const V = VENUES['kspo-dome'];
const ctx = (attendance, flags = []) => ({ attendance, attendanceSource: 'operator', dataFlags: flags });

test('Weidmann 기본도: 밀도 증가 시 속도 단조 감소, 정지 대신 극저속', () => {
  let prev = Infinity;
  for (let rho = 0.1; rho <= 5.4; rho += 0.1) { const v = weidmann(rho, 1.34); assert.ok(v <= prev + 1e-9); prev = v; }
  assert.ok(weidmann(6, 1.34) > 0);
});

test('Fruin LOS 경계와 출발 분포 CDF', () => {
  assert.equal(losOf(0.2), 'A'); assert.equal(losOf(1.0), 'D'); assert.equal(losOf(2.0), 'E'); assert.equal(losOf(3), 'F');
  assert.equal(releaseCdf(0, 0, 600), 0); assert.equal(releaseCdf(700, 0, 600), 1);
  assert.ok(Math.abs(releaseCdf(300, 0, 600) - 0.5) < 0.2);
});

test('결정성: 같은 seed → 같은 결과, 다른 seed → 다른 표본', () => {
  const a = analyze(V, {}, ctx(12000), { runs: 4, seed: 7, record: false });
  const b = analyze(V, {}, ctx(12000), { runs: 4, seed: 7, record: false });
  const c = analyze(V, {}, ctx(12000), { runs: 4, seed: 8, record: false });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.summary, c.summary);
});

test('보존: 정상 규모에서 시뮬레이션 내 전원 해산, 인원 감소 없음', () => {
  const r = analyze(V, {}, ctx(6000), { runs: 3, record: false });
  assert.ok(!r.flags.includes('SIMULATION_HORIZON_EXCEEDED'));
  assert.ok(r.summary.allClearMinP95 < 90);
});

test('판정: 출입구를 1개만 열면 위험도가 상승 (민감도 검증)', () => {
  const rank = { NORMAL: 0, CAUTION: 1, HIGH: 2, CRITICAL: 3 };
  const open = analyze(V, {}, ctx(15000), { runs: 4, record: false });
  const one = analyze(V, { gates: { G2: { open: false }, G3: { open: false }, G4: { open: false } } }, ctx(15000), { runs: 4, record: false });
  assert.ok(one.summary.maxDensityP95 >= open.summary.maxDensityP95);
  assert.ok(rank[one.level] >= rank[open.level]);
});

test('데이터 상태: 관객 수 미확인 → 만석 가정 상태, 무결성 실패 → 확인 필요 상태', () => {
  assert.equal(analyze(V, {}, ctx(15000, ['ATTENDANCE_UNKNOWN']), { runs: 2, record: false }).status, 'ASSUMED_FULL_CAPACITY');
  assert.equal(analyze(V, {}, ctx(15000, ['DATA_INTEGRITY_FAILED']), { runs: 2, record: false }).status, 'NEEDS_VERIFICATION');
});

test('개선안 탐색: 목적함수 비증가, 조치별 전후 지표·필요 인력 기록', () => {
  const o = optimize(V, {}, ctx(15000), { searchRuns: 4, finalRuns: 6 });
  assert.ok(o.improved.summary.objective <= o.baseline.summary.objective);
  for (const s of o.steps) { assert.ok(s.label && Number.isInteger(s.staffNeeded)); assert.ok(s.after.maxDensityP95 <= s.before.maxDensityP95 + 0.5); }
});
