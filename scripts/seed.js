'use strict';
/**
 * 개발용 초기 데이터: 기관 2곳, 계정 3개(운영자·안전관리자·관리자), 샘플 행사 1건
 * - 비밀번호는 실행할 때마다 무작위 생성하여 이 터미널에 한 번만 표시한다(저장소·파일에 남기지 않음).
 * - 이메일은 example.invalid 도메인(예약 도메인) 사용 → 실제 개인정보 아님
 */
const crypto = require('node:crypto');
const { loadConfig } = require('../server/config');
const { createApp } = require('../server/app');

(async () => {
  const config = loadConfig();
  const silent = { warn: () => {}, error: console.error, log: console.log };
  const { db, auth } = createApp(config, { logger: silent });
  const insOrg = db.prepare('INSERT OR IGNORE INTO orgs (name) VALUES (?)');
  insOrg.run('SAMPLE 공연기획사 A');
  insOrg.run('SAMPLE 공연기획사 B');
  const orgA = db.prepare('SELECT id FROM orgs WHERE name = ?').get('SAMPLE 공연기획사 A').id;
  const pw = () => crypto.randomBytes(12).toString('base64url') + 'aA1!';
  const users = [
    { email: 'operator@example.invalid', role: 'operator', orgId: orgA },
    { email: 'officer@example.invalid', role: 'safety_officer', orgId: null },
    { email: 'admin@example.invalid', role: 'admin', orgId: null },
  ];
  console.log('\n[개발용 계정] 아래 비밀번호는 지금 한 번만 표시됩니다.');
  for (const u of users) {
    const password = pw();
    try {
      await auth.createUser({ ...u, name: null, password });
      console.log(`  ${u.role.padEnd(15)} ${u.email}  ${password}`);
    } catch {
      console.log(`  ${u.role.padEnd(15)} ${u.email}  (이미 존재 - 건너뜀)`);
    }
  }
  const opId = db.prepare('SELECT id FROM users WHERE role = ? LIMIT 1').get('operator').id;
  const exists = db.prepare('SELECT COUNT(*) AS n FROM events').get().n;
  if (!exists) {
    db.prepare(`INSERT INTO events (org_id, venue_id, title, starts_at, ends_at, expected_attendance, plan_json, created_by, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(orgA, 'kspo-dome', 'SAMPLE 연말 콘서트 (가상 행사)', '2026-12-20T18:00', '2026-12-20T20:30', 15000, '{}', opId, Date.now());
  }
  console.log('\n샘플 행사 등록 완료. `npm start` 후 https://localhost:8443 접속\n');
})();
