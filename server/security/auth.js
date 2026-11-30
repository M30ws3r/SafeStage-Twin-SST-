'use strict';
/**
 * 인증·세션 관리
 * - 비밀번호: bcrypt (cost 기본 12), 72바이트 초과 입력은 거부 (bcrypt 절단 문제 방지)
 * - 세션: 256bit 난수 불투명 토큰, DB 에는 SHA-256 해시만 저장 (DB 유출 시 세션 탈취 방지)
 * - 쿠키: __Host- 접두사 + Secure + HttpOnly + SameSite=Strict + Path=/
 * - CSRF: 세션별 동기화 토큰을 X-CSRF-Token 헤더로 검증 (상태변경 요청 전부)
 * - 계정 잠금: 연속 5회 실패 시 15분 잠금, 사용자 존재 여부를 응답으로 구분하지 않음
 */
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { verifyTotp } = require('./totp');

const COOKIE = '__Host-sst_sid';
const MAX_FAILED = 5;
const LOCK_MS = 15 * 60 * 1000;
// 존재하지 않는 계정에도 동일한 bcrypt 비용을 소모시켜 타이밍 기반 계정 열거를 줄인다.
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer-not-a-password', 10);

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function createAuth({ db, fieldCrypto, config, audit }) {
  const q = {
    userByBidx: db.prepare('SELECT * FROM users WHERE email_bidx = ?'),
    userById: db.prepare('SELECT id, role, org_id, mfa_enabled FROM users WHERE id = ?'),
    insertUser: db.prepare(`INSERT INTO users (email_bidx, email_enc, name_enc, password_hash, role, org_id, created_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?)`),
    fail: db.prepare('UPDATE users SET failed_logins = failed_logins + 1, locked_until = CASE WHEN failed_logins + 1 >= ? THEN ? ELSE locked_until END WHERE id = ?'),
    ok: db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?'),
    insSession: db.prepare('INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)'),
    getSession: db.prepare('SELECT * FROM sessions WHERE token_hash = ?'),
    delSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    purge: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
  };

  function assertPasswordPolicy(pw) {
    const bytes = Buffer.byteLength(pw, 'utf8');
    if (bytes < 12 || bytes > 72) throw Object.assign(new Error('weak password'), { status: 400, code: 'PASSWORD_POLICY' });
  }

  async function createUser({ email, name, password, role, orgId = null }) {
    assertPasswordPolicy(password);
    const hash = await bcrypt.hash(password, config.BCRYPT_COST);
    const bidx = fieldCrypto.blindIndex(email, 'users.email');
    const info = q.insertUser.run(
      bidx,
      fieldCrypto.encrypt(email, 'users.email'),
      name ? fieldCrypto.encrypt(name, 'users.name') : null,
      hash, role, orgId, Date.now()
    );
    return Number(info.lastInsertRowid);
  }

  async function login(email, password, ip, otp) {
    const user = q.userByBidx.get(fieldCrypto.blindIndex(email, 'users.email'));
    const now = Date.now();
    if (!user) {
      await bcrypt.compare(password, DUMMY_HASH);
      audit.log(null, 'auth.login_failed', null, { reason: 'unknown', ip });
      return null;
    }
    if (user.locked_until && user.locked_until > now) {
      await bcrypt.compare(password, DUMMY_HASH);
      audit.log(user.id, 'auth.login_locked', null, { ip });
      return null;
    }
    const ok = Buffer.byteLength(password, 'utf8') <= 72 && (await bcrypt.compare(password, user.password_hash));
    if (!ok) {
      q.fail.run(MAX_FAILED, now + LOCK_MS, user.id);
      audit.log(user.id, 'auth.login_failed', null, { reason: 'password', ip });
      return null;
    }
    // 강화 인증: 관리자·안전관리자는 운영 환경에서 MFA(TOTP) 필수
    const privileged = user.role === 'admin' || user.role === 'safety_officer';
    if (privileged && config.isProd && !user.mfa_enabled) {
      audit.log(user.id, 'auth.mfa_enrollment_required', null, { ip });
      return null;
    }
    if (user.mfa_enabled) {
      const secret = fieldCrypto.decrypt(user.mfa_secret_enc, 'users.mfa_secret');
      if (!otp || !verifyTotp(secret, otp)) {
        q.fail.run(MAX_FAILED, now + LOCK_MS, user.id);
        audit.log(user.id, 'auth.mfa_failed', null, { ip });
        return null;
      }
    }
    q.ok.run(user.id);
    const token = crypto.randomBytes(32).toString('base64url');
    const csrf = crypto.randomBytes(32).toString('base64url');
    const ttl = config.SESSION_TTL_MIN * 60 * 1000;
    q.insSession.run(sha256(token), user.id, csrf, now, now + ttl);
    q.purge.run(now);
    audit.log(user.id, 'auth.login', null, { ip });
    return { token, csrf, ttl, user: { id: user.id, role: user.role, mfa: Boolean(user.mfa_enabled) } };
  }

  function cookieOptions(ttl) {
    return { httpOnly: true, secure: true, sameSite: 'strict', path: '/', maxAge: ttl };
  }

  /** 세션 해석 미들웨어 (인증 정보는 오직 서버 세션에서 유도) */
  function sessionMiddleware(req, _res, next) {
    const token = req.cookies?.[COOKIE];
    if (typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token)) {
      const s = q.getSession.get(sha256(token));
      if (s && s.expires_at > Date.now()) {
        const u = q.userById.get(s.user_id);
        if (u) {
          req.user = { id: u.id, role: u.role, org_id: u.org_id ?? null };
          req.session = { tokenHash: s.token_hash, csrf: s.csrf_token };
        }
      }
    }
    next();
  }

  /** CSRF 검증: 안전하지 않은 메서드 + 세션 존재 시 헤더 토큰 상수시간 비교 */
  function csrfProtect(req, res, next) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    if (!req.session) return next(); // 비로그인 요청(로그인 등)은 Origin 검사로 보호
    const sent = req.get('x-csrf-token') || '';
    const a = Buffer.from(sent);
    const b = Buffer.from(req.session.csrf);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(403).json({ error: 'CSRF_REJECTED' });
    }
    return next();
  }

  function logout(req) {
    if (req.session) q.delSession.run(req.session.tokenHash);
  }

  return { createUser, login, logout, sessionMiddleware, csrfProtect, cookieOptions, COOKIE };
}

module.exports = { createAuth };
