'use strict';
/**
 * HTTPS 전용 서버 진입점
 * - 평문 HTTP 리스너를 열지 않는다. (HTTP → HTTPS 리다이렉트도 두지 않음: 다운그레이드·오픈리다이렉트 표면 제거)
 * - TLS 1.2 이상, 인증서·키는 파일 경로(환경변수)로만 주입. 개발용 인증서는 `npm run dev:certs` 로 생성
 * - TLS 종단이 앞단 프록시(로드밸런서)인 운영 환경에서는 TRUST_PROXY=1 + 프록시에서 HTTPS 강제
 */
const fs = require('node:fs');
const https = require('node:https');
const { loadConfig } = require('./config');
const { createApp } = require('./app');

function main() {
  const config = loadConfig();
  const { app } = createApp(config);
  if (!config.TLS_CERT_FILE || !config.TLS_KEY_FILE) {
    if (config.TRUST_PROXY === '1') {
      // 프록시 뒤 내부망 전용: 루프백에서만 수신 (외부 평문 노출 금지)
      const http = require('node:http');
      http.createServer(app).listen(config.PORT, '127.0.0.1', () => console.log(`[sst] behind TLS proxy on 127.0.0.1:${config.PORT}`));
      return;
    }
    console.error('[sst] TLS_CERT_FILE/TLS_KEY_FILE 가 필요합니다. 개발 환경은 `npm run dev:certs` 실행 후 .env 를 확인하세요.');
    process.exit(1);
  }
  const server = https.createServer({
    cert: fs.readFileSync(config.TLS_CERT_FILE),
    key: fs.readFileSync(config.TLS_KEY_FILE),
    minVersion: 'TLSv1.2',
  }, app);
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 50;
  server.listen(config.PORT, config.HOST, () => console.log(`[sst] https://${config.HOST}:${config.PORT}`));
}

if (require.main === module) main();
module.exports = { main };
