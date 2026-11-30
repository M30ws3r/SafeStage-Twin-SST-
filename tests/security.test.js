'use strict';
/**
 * 웹·API 보안 테스트 (실제 HTTPS 서버 대상)
 * 대응: 인증 우회, 권한 상승(BFLA), IDOR/BOLA, CSRF, CORS, Mass Assignment, 입력 검증, Path Traversal,
 *       오류 정보 노출, 속도 제한, 민감정보 노출, 위험정보 공개 수준
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, request, client, setupUsers } = require('./helpers');
const { loadConfig } = require('../server/config');

const EVENT = {
  venueId: 'kspo-dome', title: '테스트 콘서트', startsAt: '2026-12-20T18:00', endsAt: '2026-12-20T20:30',
  expectedAttendance: 15000, plan: {},
};
const noTechLeak = (text) => !/(at\s+\S+\s\(|\/home\/|\\Users\\|SQLITE|node_modules|Error:)/.test(text);

test('보안: HTTPS·보안 헤더·CORS', async (t) => {
  const s = await startServer();
  t.after(() => s.close());

  await t.test('HTTPS 응답에 HSTS·CSP·nosniff·frame-ancestors, X-Powered-By 없음', async () => {
    const r = await request(s.port, { path: '/api/health' });
    assert.equal(r.status, 200);
    assert.match(r.headers['strict-transport-security'], /max-age=31536000/);
    const csp = r.headers['content-security-policy'];
    assert.match(csp, /script-src 'self'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['x-powered-by'], undefined);
  });

  await t.test('CORS: https://myapp.com 만 허용 + credentials, 와일드카드 없음', async () => {
    const ok = await request(s.port, { method: 'OPTIONS', path: '/api/events', headers: { origin: 'https://myapp.com', 'access-control-request-method': 'POST' } });
    assert.equal(ok.headers['access-control-allow-origin'], 'https://myapp.com');
    assert.equal(ok.headers['access-control-allow-credentials'], 'true');
    for (const o of ['https://evil.example', 'http://myapp.com', 'https://myapp.com.evil.example', 'null']) {
      const r = await request(s.port, { method: 'OPTIONS', path: '/api/events', headers: { origin: o, 'access-control-request-method': 'POST' } });
      assert.equal(r.headers['access-control-allow-origin'], undefined, o);
    }
  });

  await t.test('설정: CORS_ORIGIN 와일드카드·http·경로 포함은 기동 거부', () => {
    for (const bad of ['*', 'http://myapp.com', 'https://myapp.com/path', 'https://*.myapp.com']) {
      assert.throws(() => loadConfig({ NODE_ENV: 'test', CORS_ORIGIN: bad }), /CORS_ORIGIN/);
    }
  });

  await t.test('설정: 운영 환경에서 비밀키 없으면 기동 거부', () => {
    assert.throws(() => loadConfig({ NODE_ENV: 'production' }), /Missing required secrets/);
  });
});

test('보안: 인증·세션·CSRF', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const { users } = await setupUsers(s);

  await t.test('잘못된 비밀번호·없는 계정·형식 오류·SQLi 페이로드 모두 동일한 401', async () => {
    const c = client(s.port);
    const cases = [
      [users.opA.email, 'wrong-password-123'],
      ['nobody@example.invalid', 'whatever-password'],
      ["' OR '1'='1' --", 'x'],
      [{ $ne: null }, 'x'],
    ];
    for (const [email, password] of cases) {
      const r = await c.login(email, password);
      assert.equal(r.status, 401);
      assert.deepEqual(r.json, { error: 'INVALID_CREDENTIALS' });
    }
  });

  await t.test('세션 쿠키: __Host- 접두사, Secure, HttpOnly, SameSite=Strict', async () => {
    const c = client(s.port);
    const r = await c.login(users.officer.email, users.officer.password);
    assert.equal(r.status, 200);
    const sc = r.headers['set-cookie'][0];
    assert.match(sc, /^__Host-sst_sid=/);
    assert.match(sc, /Secure/); assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/); assert.match(sc, /Path=\//);
    assert.ok(!('password' in r.json) && !('email' in r.json.user));
  });

  await t.test('CSRF 토큰 누락·불일치 → 403, 허용되지 않은 Origin → 403', async () => {
    const c = client(s.port);
    await c.login(users.opA.email, users.opA.password);
    assert.equal((await c.post('/api/events', EVENT, { withCsrf: false })).status, 403);
    assert.equal((await c.post('/api/events', EVENT, { originOverride: 'https://evil.example' })).status, 403);
    assert.equal((await c.post('/api/auth/logout', {}, { originOverride: 'https://evil.example' })).status, 403);
  });

  await t.test('위조 세션 토큰은 무시 → 401', async () => {
    const r = await request(s.port, { path: '/api/auth/me', headers: { cookie: `__Host-sst_sid=${'A'.repeat(43)}` } });
    assert.equal(r.status, 401);
  });

  await t.test('비밀번호는 bcrypt, 이메일·이름은 평문 저장 안 함', () => {
    const rows = s.db.prepare('SELECT * FROM users').all();
    for (const row of rows) {
      assert.match(row.password_hash, /^\$2[aby]\$1\d\$/);
      assert.ok(!JSON.stringify(row).includes('@example.invalid'), '이메일 평문 발견');
      assert.match(row.email_enc, /^enc1\.v1\./);
    }
  });

  await t.test('연속 5회 실패 → 계정 잠금(올바른 비밀번호도 거부)', async () => {
    const c = client(s.port);
    for (let i = 0; i < 5; i += 1) await c.login(users.admin.email, 'definitely-wrong-pw');
    const r = await c.login(users.admin.email, users.admin.password);
    assert.equal(r.status, 401);
  });
});

test('보안: 인가(BFLA·BOLA)·Mass Assignment·입력 검증', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const { orgA, users } = await setupUsers(s);
  const opA = client(s.port); await opA.login(users.opA.email, users.opA.password);
  const opB = client(s.port); await opB.login(users.opB.email, users.opB.password);
  const officer = client(s.port); await officer.login(users.officer.email, users.officer.password);
  const created = await opA.post('/api/events', EVENT);
  assert.equal(created.status, 201);
  const eid = created.json.event.id;

  await t.test('비로그인 → 401, 운영자의 관리자·안전관리 기능 호출 → 403', async () => {
    assert.equal((await request(s.port, { path: '/api/events' })).status, 401);
    assert.equal((await opA.get('/api/admin/audit/verify')).status, 403);
    assert.equal((await opA.get('/api/officer/quarantine')).status, 403);
    assert.equal((await opA.post(`/api/events/${eid}/analyses/1/approve`)).status, 403);
    assert.equal((await opA.post('/api/admin/data/ingest-sample')).status, 403);
  });

  await t.test('IDOR/BOLA: 다른 기관 운영자는 행사 조회·분석 불가 (404, 존재 비노출)', async () => {
    assert.equal((await opB.get(`/api/events/${eid}`)).status, 404);
    assert.equal((await opB.post(`/api/events/${eid}/analyze`)).status, 404);
    assert.equal((await opB.get(`/api/events/${eid}/analyses/1`)).status, 404);
    const list = await opB.get('/api/events');
    assert.equal(list.json.events.length, 0);
  });

  await t.test('Mass Assignment: org_id·created_by 등 미정의 필드 → 400, 기관은 세션에서 결정', async () => {
    const r = await opB.post('/api/events', { ...EVENT, org_id: orgA, created_by: 1, role: 'admin' });
    assert.equal(r.status, 400);
    const ok = await opB.post('/api/events', EVENT);
    const row = s.db.prepare('SELECT org_id FROM events WHERE id = ?').get(ok.json.event.id);
    assert.equal(row.org_id, users.opB.org);
  });

  await t.test('입력 정제: 제목의 꺾쇠·제어문자 제거, 시설 최대폭 초과·게이트 전부 폐쇄 거부', async () => {
    const r = await opA.post('/api/events', { ...EVENT, title: '<script>alert(1)</script>\u0000공연' });
    assert.equal(r.status, 201);
    assert.ok(!/[<>\u0000]/.test(r.json.event.title));
    const wide = await opA.post('/api/events', { ...EVENT, plan: { gates: { G1: { widthM: 19 } } } });
    assert.equal(wide.status, 400);
    const allClosed = { G1: { open: false }, G2: { open: false }, G3: { open: false }, G4: { open: false }, G5: { open: false }, G6: { open: false } };
    assert.equal((await opA.post('/api/events', { ...EVENT, plan: { gates: allClosed } })).status, 400);
  });

  await t.test('경로 파라미터 검증: 숫자 아님·인코딩 우회 → 400', async () => {
    for (const p of ['/api/events/abc', '/api/events/1%2e%2e', '/api/events/-1', '/api/events/1e3']) {
      const r = await opA.get(p);
      assert.ok([400, 404].includes(r.status), `${p} -> ${r.status}`);
    }
  });

  await t.test('Path Traversal: 정적 경로로 서버 파일·.env 접근 불가', async () => {
    for (const p of ['/../server/config.js', '/%2e%2e/package.json', '/.env', '/%2e%2e%2f.env', '/vendor/three/../../../package.json']) {
      const r = await request(s.port, { path: p });
      assert.ok(r.status === 404 || r.status === 403 || r.status === 400, `${p} -> ${r.status}`);
      assert.ok(!r.text.includes('DATA_KEYS') && !r.text.includes('"dependencies"'));
    }
  });

  await t.test('본문 과대(413)·잘못된 JSON(400)·오류 응답에 기술정보 없음', async () => {
    const big = await opA.post('/api/events', { ...EVENT, title: 'x'.repeat(70 * 1024) });
    assert.equal(big.status, 413);
    const bad = await request(s.port, { method: 'POST', path: '/api/auth/login', headers: { origin: 'https://localhost:8443' }, raw: '{"email":' });
    assert.equal(bad.status, 400);
    assert.ok(noTechLeak(bad.text));
    assert.ok(noTechLeak(big.text));
  });

  await t.test('위험정보 공개 수준: 공개 API 에 링크·폭·병목·인력 정보 없음, 승인 전 정보 없음', async () => {
    const an = await opA.post(`/api/events/${eid}/analyze`);
    assert.equal(an.status, 201);
    assert.equal(an.json.detail, undefined, '운영자 응답에 상세(detail) 포함 금지');
    const pub1 = await request(s.port, { path: '/api/public/venues/kspo-dome/advisory' });
    assert.equal(pub1.json.available, false);
    const ap = await officer.post(`/api/events/${eid}/analyses/${an.json.id}/approve`);
    assert.equal(ap.status, 200);
    const pub2 = await request(s.port, { path: '/api/public/venues/kspo-dome/advisory' });
    assert.equal(pub2.json.available, true);
    const txt = pub2.text;
    for (const k of ['"links"', 'width', 'staff', 'bottleneck', 'exposure', 'gate_', 'vom', 'plan', 'seed', 'Hash']) assert.ok(!txt.includes(k), `공개 응답에 ${k}`);
    const model = await request(s.port, { path: '/api/public/venues/kspo-dome/model' });
    assert.ok(!model.text.includes('width') && !model.text.includes('maxWidth'));
    const det = await officer.get(`/api/events/${eid}/analyses/${an.json.id}`);
    assert.ok(det.json.detail.reproducibility.resultHash);
  });

  await t.test('감사로그: 관리자만 검증 가능, 해시체인 정상', async () => {
    const admin = client(s.port); await admin.login(users.admin.email, users.admin.password);
    const r = await admin.get('/api/admin/audit/verify');
    assert.deepEqual(r.json, { ok: true });
  });
});

test('보안: 속도 제한 (API 호출 제한)', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  await t.test('로그인 실패 10회 초과 → 429', async () => {
    const c = client(s.port);
    let last;
    for (let i = 0; i < 12; i += 1) last = await c.login('nobody@example.invalid', 'wrong-password-xx');
    assert.equal(last.status, 429);
  });
  await t.test('일반 API 분당 한도 초과 → 429', async () => {
    const s2 = await startServer({ RATE_LIMIT_PER_MIN: '10' });
    let last;
    for (let i = 0; i < 12; i += 1) last = await request(s2.port, { path: '/api/health' });
    assert.equal(last.status, 429);
    await s2.close();
  });
});

test('보안: 프로토콜 수준 공격·프로토타입 키·MFA', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const { users } = await setupUsers(s);
  const tls = require('node:tls');
  const { devCert } = require('./helpers');

  await t.test('HTTP Request Smuggling: Content-Length + Transfer-Encoding 동시 → 400 거부', async () => {
    const raw = await new Promise((resolve, reject) => {
      const sock = tls.connect({ host: '127.0.0.1', port: s.port, ca: devCert().ca, servername: 'localhost' }, () => {
        sock.write('POST /api/auth/login HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 4\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\nGET /api/admin/audit/verify HTTP/1.1\r\nHost: localhost\r\n\r\n');
      });
      let buf = '';
      sock.on('data', (d) => { buf += d; });
      sock.on('end', () => resolve(buf));
      sock.on('error', reject);
      setTimeout(() => { sock.destroy(); resolve(buf); }, 1500);
    });
    assert.match(raw, /^HTTP\/1\.1 400/);
    assert.ok(!raw.includes('"ok"'), '밀반입 요청이 처리되지 않아야 함');
  });

  await t.test('프로토타입 키(__proto__/constructor) 로 공연장 조회 시 500 이 아닌 400', async () => {
    const op = client(s.port); await op.login(users.opA.email, users.opA.password);
    for (const v of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      const r = await op.post('/api/events', { ...EVENT, venueId: v });
      assert.equal(r.status, 400, v);
    }
    const r2 = await op.post('/api/events', JSON.parse('{"venueId":"kspo-dome","title":"t t","startsAt":"2026-12-20T18:00","endsAt":"2026-12-20T20:30","expectedAttendance":1,"plan":{"__proto__":{"admin":true}}}'));
    assert.equal(r2.status, 400);
    assert.equal({}.admin, undefined);
  });

  await t.test('MFA: 등록된 계정은 OTP 없거나 틀리면 거부, 올바른 OTP 로만 로그인', async () => {
    const { generateSecret, hotp } = require('../server/security/totp');
    const secret = generateSecret();
    s.db.prepare('UPDATE users SET mfa_enabled = 1, mfa_secret_enc = ? WHERE id = ?').run(s.fieldCrypto.encrypt(secret, 'users.mfa_secret'), users.officer.id);
    const c = client(s.port);
    assert.equal((await c.login(users.officer.email, users.officer.password)).status, 401);
    assert.equal((await c.login(users.officer.email, users.officer.password, '000000')).status, 401);
    const otp = hotp(secret, Math.floor(Date.now() / 30000));
    assert.equal((await c.login(users.officer.email, users.officer.password, otp)).status, 200);
  });
});
