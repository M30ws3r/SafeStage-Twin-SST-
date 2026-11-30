'use strict';
/**
 * 관리자·안전관리 담당자 MFA(TOTP) 등록 — 서버 운영자가 서버 콘솔에서만 실행 (웹 노출 없음)
 * 사용: npm run mfa:enroll -- <email>
 * - TOTP 비밀값은 AES-256-GCM 으로 암호화 저장, otpauth URI 는 이 콘솔에 한 번만 표시
 * - 운영(production)에서 MFA 미등록 관리자 계정은 로그인 불가
 */
const { loadConfig } = require('../server/config');
const { openDb } = require('../server/db');
const { createFieldCrypto } = require('../server/security/crypto');
const { generateSecret } = require('../server/security/totp');

const email = process.argv[2];
if (!email) { console.error('사용법: npm run mfa:enroll -- <email>'); process.exit(2); }
const config = loadConfig();
const db = openDb(config.DB_FILE);
const fc = createFieldCrypto(config);
const u = db.prepare('SELECT id, role FROM users WHERE email_bidx = ?').get(fc.blindIndex(email, 'users.email'));
if (!u) { console.error('계정을 찾을 수 없습니다.'); process.exit(1); }
const secret = generateSecret();
db.prepare('UPDATE users SET mfa_enabled = 1, mfa_secret_enc = ? WHERE id = ?').run(fc.encrypt(secret, 'users.mfa_secret'), u.id);
console.log('인증 앱에 아래 URI(또는 비밀값)를 등록하세요. 이 화면을 닫으면 다시 표시되지 않습니다.');
console.log(`otpauth://totp/SafeStageTwin:${encodeURIComponent(email)}?secret=${secret}&issuer=SafeStageTwin&digits=6&period=30`);
