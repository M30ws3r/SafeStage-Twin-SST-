'use strict';
/**
 * 분석 실행·저장·재현 서비스
 * - 입력(공연장, 운영계획, 수요 추정, 데이터 상태, seed, 알고리즘 버전)을 정규화 JSON 으로 해시 → input_hash
 * - 결과를 정규화 JSON 으로 해시 → result_hash. 동일 입력 재실행 시 해시 일치 여부로 재현성 검증
 * - 무결성 검증에 실패한 원본은 산출에서 제외(격리)하고 상태를 NEEDS_VERIFICATION 으로 표시(위험도 하향 금지)
 * - 동시 분석 1건 제한(자원 고갈 방지). 운영에서는 작업 큐 + worker_threads 로 분리 권장(SECURITY_LIMITATIONS 참조)
 */
const { sha256Hex } = require('../security/crypto');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { ALGORITHM_VERSION } = require('../sim/engine');
const { estimateDemand } = require('../data/demand');
const { verifyRaw } = require('../data/integrity');
const { explain } = require('../ai/advisor');

const DEFAULT_SEED = 20261128;
const ANALYSIS_TIMEOUT_MS = 60_000;

/** 워커 스레드에서 개선안 탐색 실행 (시간 초과 시 강제 종료 → 503, 장애를 정상으로 표시하지 않음) */
function optimizeInWorker(venueId, plan, ctx, seed) {
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, '..', 'sim', 'worker.js'), { workerData: { venueId, plan, ctx, seed }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const timer = setTimeout(() => { w.terminate(); reject(Object.assign(new Error('analysis timeout'), { status: 503, code: 'ANALYSIS_TIMEOUT' })); }, ANALYSIS_TIMEOUT_MS);
    w.once('message', (m) => { clearTimeout(timer); w.terminate(); if (m.ok) resolve(m.value); else reject(Object.assign(new Error('simulation failed'), { status: 422, code: m.error })); });
    w.once('error', (e) => { clearTimeout(timer); reject(e); });
  });
}
const STALE_DAYS = 400;

function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
}

/** 최신 공공데이터 요약을 읽되, 원본 해시를 재검증하고 실패 시 격리 상태로 처리 */
function loadPublicSummary(db, now = Date.now()) {
  const flags = [];
  const latestRaw = db.prepare('SELECT id, quarantined FROM raw_records WHERE dataset_id = ? ORDER BY id DESC LIMIT 1').get('15164822');
  if (latestRaw && latestRaw.quarantined) flags.push('DATA_INTEGRITY_FAILED');
  const row = db.prepare(`SELECT p.raw_id, p.data_json FROM processed_records p JOIN raw_records r ON r.id = p.raw_id
                          WHERE r.dataset_id = ? AND r.quarantined = 0 ORDER BY p.id DESC LIMIT 1`).get('15164822');
  if (!row) return { summary: null, flags, rawId: null };
  if (!verifyRaw(db, row.raw_id).ok) {
    flags.push('DATA_INTEGRITY_FAILED');
    return { summary: null, flags, rawId: row.raw_id };
  }
  const summary = JSON.parse(row.data_json);
  const ageDays = (now - Date.parse(`${summary.latestDate}T00:00:00+09:00`)) / 86400000;
  if (ageDays > STALE_DAYS) flags.push('DATA_STALE');
  return { summary, flags, rawId: row.raw_id };
}

function createAnalysisService({ db, audit, venues, config }) {
  let busy = false;
  const q = {
    insert: db.prepare(`INSERT INTO analyses (event_id, algorithm_version, seed, input_hash, input_json, result_hash, status, result_json, created_by, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  };

  async function compute(event, seed, pub) {
    const venue = venues[event.venue_id];
    const plan = JSON.parse(event.plan_json);
    const demand = estimateDemand({
      venue,
      operatorAttendance: event.expected_attendance ?? null,
      publicSummary: pub.summary,
      similarDate: event.starts_at.slice(0, 10),
    });
    const dataFlags = [...new Set([...demand.flags, ...pub.flags])];
    const ctx = { attendance: demand.attendance, attendanceSource: demand.attendanceSource, dataFlags };
    const input = { venueId: venue.id, plan, ctx, seed, algorithmVersion: ALGORITHM_VERSION, publicRawId: pub.rawId };
    const opt = await optimizeInWorker(venue.id, plan, ctx, seed);
    const explanation = await explain(opt, { externalLlm: config.AI_EXTERNAL_LLM });
    const result = {
      baseline: opt.baseline,
      improved: opt.steps.length ? opt.improved : null,
      improvedPlan: opt.steps.length ? opt.improvedPlan : null,
      steps: opt.steps,
      explanation,
      demand,
    };
    return { input, result, inputHash: sha256Hex(stableStringify(input)), resultHash: sha256Hex(stableStringify(result)) };
  }

  async function run(event, actorId, { seed = DEFAULT_SEED } = {}) {
    if (busy) throw Object.assign(new Error('analysis busy'), { status: 429, code: 'ANALYSIS_BUSY' });
    busy = true;
    try {
      const pub = loadPublicSummary(db);
      const c = await compute(event, seed, pub);
      const status = c.result.baseline.status === 'NEEDS_VERIFICATION' ? 'NEEDS_VERIFICATION' : 'DRAFT';
      const info = q.insert.run(event.id, ALGORITHM_VERSION, seed, c.inputHash, JSON.stringify(c.input), c.resultHash, status, JSON.stringify(c.result), actorId, Date.now());
      const id = Number(info.lastInsertRowid);
      audit.log(actorId, 'analysis.run', `analysis:${id}`, { eventId: event.id, inputHash: c.inputHash, resultHash: c.resultHash, level: c.result.baseline.level });
      return id;
    } finally {
      busy = false;
    }
  }

  /** 원본 ID 로 당시 공공데이터 요약을 다시 읽는다(해시 재검증 포함) */
  function loadSummaryByRawId(rawId) {
    if (!rawId) return { summary: null, flags: [], rawId: null };
    if (!verifyRaw(db, rawId).ok) return { summary: null, flags: ['DATA_INTEGRITY_FAILED'], rawId };
    const row = db.prepare('SELECT data_json FROM processed_records WHERE raw_id = ? ORDER BY id DESC LIMIT 1').get(rawId);
    return { summary: row ? JSON.parse(row.data_json) : null, flags: [], rawId };
  }

  /** 재현: 저장된 입력(seed·원본 ID·데이터 상태)으로 재계산해 입력·결과 해시를 모두 비교 */
  async function reproduce(event, analysis, actorId) {
    if (busy) throw Object.assign(new Error('analysis busy'), { status: 429, code: 'ANALYSIS_BUSY' });
    busy = true;
    try {
      const storedInput = JSON.parse(analysis.input_json);
      const pub = loadSummaryByRawId(storedInput.publicRawId);
      // 당시 데이터 상태 플래그(격리·최신성)는 입력의 일부이므로 그대로 복원한다
      pub.flags = [...new Set([...pub.flags, ...storedInput.ctx.dataFlags.filter((f) => f === 'DATA_STALE' || f === 'DATA_INTEGRITY_FAILED')])];
      const c = await compute(event, analysis.seed, pub);
      const ok = c.inputHash === analysis.input_hash && c.resultHash === analysis.result_hash;
      audit.log(actorId, 'analysis.reproduce', `analysis:${analysis.id}`, { ok });
      return {
        reproducible: ok,
        inputHashMatch: c.inputHash === analysis.input_hash,
        resultHashMatch: c.resultHash === analysis.result_hash,
        storedResultHash: analysis.result_hash, recomputedResultHash: c.resultHash, algorithmVersion: ALGORITHM_VERSION,
      };
    } finally {
      busy = false;
    }
  }

  return { run, reproduce };
}

module.exports = { createAnalysisService, stableStringify, loadPublicSummary, DEFAULT_SEED };
