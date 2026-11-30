'use strict';
/**
 * 공공데이터 무결성·품질 관리
 * - 원본 수집 시 출처 URL·수집시각·SHA-256 해시를 기록하고 원본(raw)은 수정·삭제 불가(DB 트리거)
 * - 스키마 검증(zod): 자료형·범위·필수필드. 실패 시 위험도 산출에서 격리(quarantine) + 관리자 알림 감사로그
 * - 이상치 탐지: (시간대 × 공연일 여부) 층별 로버스트 z-score(중앙값·MAD) |z| > 8 이면 격리
 *   (공연일 저녁 급증은 정상 패턴이므로 같은 층끼리만 비교한다)
 * - 최신성: 데이터 기준시각이 오래되면 STALE 표시 (위험도를 낮추는 근거로 사용 금지)
 * - 가공 데이터는 raw_id·processor_version 으로 계보 관리 → 이전 분석 재현 가능
 */
const { z } = require('zod');
const { sha256Hex } = require('../security/crypto');

const PROCESSOR_VERSION = 'sst-ingest-1.0.0';

/**
 * 정규화 스키마: 공공데이터 "한국체육산업개발주식회사_올림픽공원 차량입출차, 공연, 날씨정보 등 연계 데이터"
 * (오픈API, 15164822) 응답을 내부 표준 레코드로 변환한 형태.
 * ⚠ 원 API 응답 필드명은 활용신청 후 명세서로 확정해야 하며, adapter 의 매핑 표를 그에 맞게 갱신한다.
 */
const HourlyRecord = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  hour: z.number().int().min(0).max(23),
  carsIn: z.number().int().min(0).max(20000),
  carsOut: z.number().int().min(0).max(20000),
  performance: z.string().max(200).nullable(),
  venue: z.string().max(100).nullable(),
  tempC: z.number().min(-40).max(50).nullable(),
  rainMm: z.number().min(0).max(300).nullable(),
}).strict();

const Dataset = z.object({
  datasetId: z.string().regex(/^\d{5,9}$/),
  datasetName: z.string().max(200),
  isSynthetic: z.boolean(),
  generatedAt: z.string(),
  records: z.array(HourlyRecord).min(1).max(100000),
}).strict();

function robustZ(values) {
  const s = [...values].sort((a, b) => a - b);
  const med = s[Math.floor(s.length / 2)];
  const dev = s.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
  const mad = dev[Math.floor(dev.length / 2)] || 1;
  return values.map((v) => (0.6745 * (v - med)) / mad);
}

/**
 * 수집 데이터 검증·저장. 반환: { rawId, ok, quarantined, reasons[], stale }
 */
function ingest(db, audit, { datasetId, sourceUrl, payloadText, now = Date.now(), maxAgeDays = 400 }) {
  const hash = sha256Hex(payloadText);
  let parsed = null;
  const reasons = [];
  try {
    parsed = Dataset.safeParse(JSON.parse(payloadText));
  } catch {
    reasons.push('JSON_PARSE');
  }
  if (parsed && !parsed.success) reasons.push('SCHEMA_INVALID');
  let anomalies = [];
  if (parsed?.success) {
    const strata = new Map();
    parsed.data.records.forEach((r, i) => {
      const k = `${r.hour}|${r.performance ? 1 : 0}`;
      if (!strata.has(k)) strata.set(k, []);
      strata.get(k).push(i);
    });
    for (const idx of strata.values()) {
      if (idx.length < 5) continue; // 표본이 적은 층은 판정 보류
      const z2 = robustZ(idx.map((i) => parsed.data.records[i].carsIn));
      z2.forEach((v, j) => { if (Math.abs(v) > 8) anomalies.push({ i: idx[j], v }); });
    }
    if (anomalies.length > 0) reasons.push('OUTLIER_DETECTED');
  }
  const schemaOk = parsed?.success ? 1 : 0;
  const quarantined = reasons.length > 0 ? 1 : 0;
  const info = db.prepare(`INSERT INTO raw_records (dataset_id, source_url, fetched_at, payload, sha256, schema_ok, quarantined, quarantine_reason)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(datasetId, sourceUrl, now, payloadText, hash, schemaOk, quarantined, reasons.join(',') || null);
  const rawId = Number(info.lastInsertRowid);
  if (quarantined) audit.log(null, 'data.quarantined', `raw:${rawId}`, { datasetId, reasons, outliers: anomalies.length });

  let stale = false;
  if (parsed?.success) {
    const latest = parsed.data.records.reduce((m, r) => (r.date > m ? r.date : m), '0000-00-00');
    stale = (now - Date.parse(`${latest}T00:00:00+09:00`)) / 86400000 > maxAgeDays;
    if (!quarantined) {
      db.prepare('INSERT INTO processed_records (raw_id, processor_version, data_json, created_at) VALUES (?, ?, ?, ?)')
        .run(rawId, PROCESSOR_VERSION, JSON.stringify(summarize(parsed.data)), now);
    }
  }
  return { rawId, sha256: hash, ok: !quarantined, quarantined: Boolean(quarantined), reasons, stale, isSynthetic: parsed?.success ? parsed.data.isSynthetic : null };
}

/** 원본 재검증: 저장된 payload 를 다시 해시해 위·변조 여부 확인 */
function verifyRaw(db, rawId) {
  const r = db.prepare('SELECT payload, sha256 FROM raw_records WHERE id = ?').get(rawId);
  if (!r) return { ok: false, reason: 'NOT_FOUND' };
  return { ok: sha256Hex(r.payload) === r.sha256 };
}

/** 공연일 저녁 시간대 입차 패턴 요약 → 수요 추정 입력 */
function summarize(ds) {
  const perfDays = ds.records.filter((r) => r.performance);
  const byDate = new Map();
  for (const r of perfDays) {
    const d = byDate.get(r.date) || { date: r.date, venue: r.venue, performance: r.performance, carsIn: 0 };
    if (r.hour >= 14 && r.hour <= 20) d.carsIn += r.carsIn; // 공연 전 유입 시간대
    byDate.set(r.date, d);
  }
  return {
    datasetId: ds.datasetId, isSynthetic: ds.isSynthetic,
    performanceDays: [...byDate.values()],
    latestDate: ds.records.reduce((m, r) => (r.date > m ? r.date : m), '0000-00-00'),
  };
}

module.exports = { ingest, verifyRaw, summarize, Dataset, PROCESSOR_VERSION };
