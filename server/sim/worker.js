'use strict';
/**
 * 분석 워커 (worker_threads): CPU 집약 몬테카를로·개선안 탐색을 메인 이벤트 루프에서 분리해
 * 분석 중에도 상태 확인·공개 안내 API 가 응답하도록 한다(가용성). 입력은 구조화 복제 가능한 순수 데이터만.
 */
const { parentPort, workerData } = require('node:worker_threads');
const { VENUES } = require('./venues/kspoDome');
const { optimize } = require('./optimizer');

const { venueId, plan, ctx, seed } = workerData;
try {
  if (!Object.hasOwn(VENUES, venueId)) throw new Error('unknown venue');
  parentPort.postMessage({ ok: true, value: optimize(VENUES[venueId], plan, ctx, { seed }) });
} catch (e) {
  parentPort.postMessage({ ok: false, error: String(e?.code || 'SIM_ERROR') });
}
