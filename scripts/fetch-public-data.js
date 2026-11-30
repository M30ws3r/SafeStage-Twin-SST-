'use strict';
/**
 * 공공데이터 수집 (관리자 수동 실행)
 *   대상: 한국체육산업개발주식회사_올림픽공원 차량입출차, 공연, 날씨정보 등 연계 데이터 (오픈API, 15164822)
 *   준비: data.go.kr 활용신청 → 발급 인증키를 DATA_GO_KR_SERVICE_KEY(.env, 서버 전용)에 저장
 *         상세 명세서의 요청 경로·응답 필드명을 확인해 아래 API_PATH 와 server/data/adapter 매핑을 확정
 *
 * 보안: URL 허용목록·HTTPS 강제·DNS 고정·리다이렉트 재검증·크기/시간 제한(publicData.safeGet), 키 로그 미출력
 * 무결성: 수신 원문은 그대로 해시·저장(append-only)하고, 정규화·스키마 검증 실패 시 격리
 */
const { loadConfig } = require('../server/config');
const { openDb } = require('../server/db');
const { createAudit } = require('../server/security/audit');
const { safeGet, buildDataGoKrUrl } = require('../server/data/publicData');

// ⚠ 명세서 확인 후 확정 필요 (현재 값은 자리표시자)
const API_PATH = process.env.SST_API_PATH_15164822 || '';

(async () => {
  const config = loadConfig();
  if (!config.DATA_GO_KR_SERVICE_KEY || !API_PATH) {
    console.error('DATA_GO_KR_SERVICE_KEY 와 SST_API_PATH_15164822(명세서상 요청 경로)를 설정하세요. 수집하지 않고 종료합니다.');
    process.exit(2);
  }
  const db = openDb(config.DB_FILE);
  const audit = createAudit(db, config.AUDIT_HMAC_KEY);
  const url = buildDataGoKrUrl(API_PATH, { pageNo: 1, numOfRows: 1000, type: 'json' }, config.DATA_GO_KR_SERVICE_KEY);
  try {
    const res = await safeGet(url);
    const ct = String(res.headers['content-type'] || '');
    if (!/json|xml/.test(ct)) throw new Error('unexpected content-type');
    // 원문은 인증키가 제거된 URL 과 함께 저장
    const safeUrl = url.replace(/serviceKey=[^&]+/, 'serviceKey=REDACTED');
    db.prepare(`INSERT INTO raw_records (dataset_id, source_url, fetched_at, payload, sha256, schema_ok, quarantined, quarantine_reason)
                VALUES (?, ?, ?, ?, ?, 0, 1, 'ADAPTER_PENDING')`)
      .run('15164822', safeUrl, Date.now(), res.body, require('node:crypto').createHash('sha256').update(res.body).digest('hex'));
    audit.log(null, 'data.fetch', 'dataset:15164822', { bytes: res.body.length, status: 'stored_quarantined_until_adapter_confirmed' });
    console.log('원문 저장 완료(필드 매핑 확정 전까지 격리 상태).');
  } catch (e) {
    audit.log(null, 'data.fetch_failed', 'dataset:15164822', { reason: e.code || 'ERROR' });
    console.error('수집 실패: 기존 데이터와 "정보 부족" 상태로 계속 운영합니다.');
    process.exit(1);
  }
})();
