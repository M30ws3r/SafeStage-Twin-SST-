'use strict';
/** 테스트 공통: 임시 TLS 인증서로 실제 HTTPS 서버를 띄우고, 쿠키를 보관하는 간단한 클라이언트 제공 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { execFileSync } = require('node:child_process');
const { loadConfig } = require('../server/config');
const { createApp } = require('../server/app');
const { openDb } = require('../server/db');

let certCache = null;
function devCert() {
  if (certCache) return certCache;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sst-cert-'));
  const key = path.join(dir, 'k.pem'); const cert = path.join(dir, 'c.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  certCache = { key, cert, ca: fs.readFileSync(cert) };
  return certCache;
}

const k32 = () => crypto.randomBytes(32).toString('base64');
const randomPassword = () => `${crypto.randomBytes(12).toString('base64url')}aA1!`;

function testConfig(extra = {}) {
  const c = devCert();
  return loadConfig({
    NODE_ENV: 'test', TLS_CERT_FILE: c.cert, TLS_KEY_FILE: c.key, DB_FILE: ':memory:',
    DATA_KEYS: `v1:${k32()}`, DATA_KEY_ACTIVE: 'v1', BLIND_INDEX_KEY: k32(), AUDIT_HMAC_KEY: k32(),
    BCRYPT_COST: '10', APP_ORIGIN: 'https://localhost:8443', CORS_ORIGIN: 'https://myapp.com', RATE_LIMIT_PER_MIN: '1000', ...extra,
  });
}

async function startServer(extra = {}) {
  const config = testConfig(extra);
  const silent = { warn() {}, error() {}, log() {} };
  const db = openDb(':memory:');
  const ctx = createApp(config, { logger: silent, db });
  const c = devCert();
  const server = https.createServer({ key: fs.readFileSync(c.key), cert: fs.readFileSync(c.cert), minVersion: 'TLSv1.2' }, ctx.app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return { ...ctx, config, server, port, close: () => new Promise((r) => server.close(r)) };
}

/** HTTPS 요청 (인증서 검증 활성: 테스트 CA 를 신뢰) */
function request(port, { method = 'GET', path: p = '/', headers = {}, body, raw } = {}) {
  return new Promise((resolve, reject) => {
    const data = raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined;
    const h = { ...headers };
    if (data !== undefined && !h['content-type']) h['content-type'] = 'application/json';
    if (data !== undefined) h['content-length'] = Buffer.byteLength(data);
    const req = https.request({ host: '127.0.0.1', port, method, path: p, headers: h, ca: devCert().ca, servername: 'localhost', rejectUnauthorized: true }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

/** 로그인 세션을 유지하는 클라이언트 */
function client(port, origin = 'https://localhost:8443') {
  let cookie = null; let csrf = null;
  return {
    async login(email, password, otp) {
      const r = await request(port, { method: 'POST', path: '/api/auth/login', headers: { origin }, body: otp ? { email, password, otp } : { email, password } });
      const sc = r.headers['set-cookie'];
      if (sc) cookie = sc[0].split(';')[0];
      csrf = r.json?.csrfToken ?? null;
      return r;
    },
    get(p) { return request(port, { path: p, headers: cookie ? { cookie } : {} }); },
    post(p, body = {}, { withCsrf = true, originOverride } = {}) {
      const h = { origin: originOverride ?? origin };
      if (cookie) h.cookie = cookie;
      if (withCsrf && csrf) h['x-csrf-token'] = csrf;
      return request(port, { method: 'POST', path: p, headers: h, body });
    },
    get cookie() { return cookie; },
  };
}

/** 기관·계정 생성 (비밀번호는 무작위, 반환값으로만 전달) */
async function setupUsers(ctx) {
  const ins = ctx.db.prepare('INSERT INTO orgs (name) VALUES (?)');
  const orgA = Number(ins.run('ORG-A').lastInsertRowid);
  const orgB = Number(ins.run('ORG-B').lastInsertRowid);
  const u = {};
  for (const [key, role, org] of [['opA', 'operator', orgA], ['opB', 'operator', orgB], ['officer', 'safety_officer', null], ['admin', 'admin', null]]) {
    const email = `${key.toLowerCase()}@example.invalid`;
    const password = randomPassword();
    const id = await ctx.auth.createUser({ email, name: `테스트 ${key}`, password, role, orgId: org });
    u[key] = { email, password, id, org };
  }
  return { orgA, orgB, users: u };
}

module.exports = { startServer, request, client, setupUsers, testConfig, randomPassword, devCert };
