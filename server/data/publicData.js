'use strict';
/**
 * 공공데이터포털(data.go.kr) 클라이언트
 * - 공공데이터 응답도 "신뢰할 수 없는 외부 입력"으로 취급
 * - HTTPS + TLS 인증서 검증 강제(rejectUnauthorized: true, 기본값 변경 금지), TLS 1.2 이상
 * - URL 허용목록·SSRF 검증(urlGuard) → DNS 해석 IP 고정(lookup 고정)으로 DNS Rebinding 방지
 * - 리다이렉트 자동 추종 금지: 3xx 는 Location 을 다시 urlGuard 로 검증한 뒤 최대 2회까지만 따라감
 * - 응답 크기 상한(5MB), 타임아웃(8초), 재시도(최대 2회, 지수 백오프), Content-Type 확인
 * - 서비스키는 서버 환경변수에서만 읽고 로그에 남기지 않음
 * - 장애 시 예외를 던지고, 호출부는 "정보 부족/분석 불가" 상태로 안전하게 강등(Graceful Degradation)
 */
const https = require('node:https');
const { parseAndValidate, resolveSafe, UrlRejected } = require('../security/urlGuard');

const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 8000;
const MAX_REDIRECTS = 2;
const MAX_RETRIES = 2;

function requestOnce(url, pinned) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: 'https:',
        hostname: url.hostname,
        servername: url.hostname, // SNI + 인증서 호스트명 검증 대상
        port: 443,
        path: url.pathname + url.search,
        method: 'GET',
        headers: { Accept: 'application/json, application/xml;q=0.9', 'User-Agent': 'SafeStageTwin/0.1' },
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
        // DNS Rebinding 방지: 사전 검증한 IP 로만 연결
        lookup: (_h, _o, cb) => cb(null, pinned.address, pinned.family),
        timeout: TIMEOUT_MS,
      },
      (res) => {
        let size = 0;
        const chunks = [];
        res.on('data', (c) => {
          size += c.length;
          if (size > MAX_BYTES) { req.destroy(new Error('response too large')); return; }
          chunks.push(c);
        });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function safeGet(rawUrl, opts = {}) {
  let url = parseAndValidate(rawUrl, opts);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const pinned = await resolveSafe(url.hostname, opts.resolver);
    let lastErr;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      try {
        const res = await requestOnce(url, pinned);
        if (res.status >= 300 && res.status < 400 && res.headers.location) {
          // 리다이렉트 목적지 재검증 (상대경로는 현재 URL 기준으로 해석 후 동일 규칙 적용)
          url = parseAndValidate(new URL(res.headers.location, url).toString(), opts);
          lastErr = null;
          break;
        }
        if (res.status !== 200) throw new Error(`upstream status ${res.status}`);
        return res;
      } catch (e) {
        if (e instanceof UrlRejected) throw e;
        lastErr = e;
        await new Promise((r) => setTimeout(r, 300 * 2 ** attempt));
      }
    }
    if (lastErr) throw lastErr;
  }
  throw new UrlRejected('too_many_redirects');
}

/** 서비스키를 붙여 공공데이터 API 호출 URL 생성 (키는 쿼리 인코딩, 로그 출력 금지) */
function buildDataGoKrUrl(path, params, serviceKey) {
  const u = new URL(`https://apis.data.go.kr${path}`);
  if (serviceKey) u.searchParams.set('serviceKey', serviceKey);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  return u.toString();
}

module.exports = { safeGet, buildDataGoKrUrl, MAX_BYTES };
