'use strict';
/**
 * 개발용 자체서명 TLS 인증서 생성 (localhost 전용, 운영 사용 금지)
 * - OpenSSL CLI 필요 (Windows: Git for Windows 에 포함된 openssl 사용 가능). 셸을 거치지 않고 execFileSync 로 고정 인자 실행.
 * - 산출물: certs/dev-key.pem, certs/dev-cert.pem (.gitignore 대상)
 * - 운영: 공인 CA(예: Let's Encrypt) 인증서를 비밀 저장소/마운트로 주입하거나 TLS 종단 프록시 사용
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'certs');
fs.mkdirSync(dir, { recursive: true });
const key = path.join(dir, 'dev-key.pem');
const cert = path.join(dir, 'dev-cert.pem');
try {
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', key, '-out', cert, '-days', '30', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
  ], { stdio: 'ignore' });
  if (process.platform !== 'win32') fs.chmodSync(key, 0o600);
  console.log('개발용 인증서 생성 완료: certs/dev-cert.pem, certs/dev-key.pem (30일, localhost 전용)');
} catch {
  console.error('openssl 실행 실패: OpenSSL 설치(또는 Git Bash) 후 다시 실행하세요.');
  process.exit(1);
}
