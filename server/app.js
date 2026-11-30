'use strict';
/**
 * Express 애플리케이션 (HTTPS 서버는 server.js 가 생성)
 *
 * 보안 미들웨어 순서
 *  1) 요청 ID → 2) helmet(CSP·HSTS 등) → 3) CORS(단일 https Origin, credentials) → 4) Origin 검사(상태변경 요청)
 *  → 5) 본문 크기 제한 JSON 파서 → 6) 쿠키 파서 → 7) 세션 → 8) CSRF → 9) 속도 제한 → 라우트 → 10) 일반화된 오류 응답
 *
 * 모든 보호 API 는 (a) 인증 (b) 기능 권한(BFLA) (c) 객체 권한(BOLA/IDOR) 을 각각 독립 검사한다.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const { rateLimit } = require('express-rate-limit');

const { openDb } = require('./db');
const { createFieldCrypto } = require('./security/crypto');
const { createAuth } = require('./security/auth');
const { createAudit } = require('./security/audit');
const { requirePermission, canAccessEvent, can } = require('./security/rbac');
const { LoginBody, IdParam, IdAidParam, VenueParam, eventBody, parseOr400 } = require('./validation');
const dto = require('./dto');
const { VENUES } = require('./sim/venues/kspoDome');
const { createAnalysisService } = require('./services/analysis');
const { ingest } = require('./data/integrity');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SAMPLE_FILE = path.join(__dirname, '..', 'data', 'samples', 'olympicpark_hourly_SYNTHETIC.json');

function createApp(config, { logger = console, db: injectedDb } = {}) {
  const db = injectedDb || openDb(config.DB_FILE);
  const fieldCrypto = createFieldCrypto(config, logger);
  const audit = createAudit(db, config.AUDIT_HMAC_KEY);
  const auth = createAuth({ db, fieldCrypto, config, audit });
  const analysis = createAnalysisService({ db, audit, venues: VENUES, config });

  const q = {
    eventById: db.prepare('SELECT * FROM events WHERE id = ?'),
    eventsByOrg: db.prepare('SELECT * FROM events WHERE org_id = ? ORDER BY starts_at DESC LIMIT 100'),
    eventsAll: db.prepare('SELECT * FROM events ORDER BY starts_at DESC LIMIT 100'),
    insertEvent: db.prepare(`INSERT INTO events (org_id, venue_id, title, starts_at, ends_at, expected_attendance, plan_json, created_by, created_at)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    analysisById: db.prepare('SELECT * FROM analyses WHERE id = ? AND event_id = ?'),
    analysesByEvent: db.prepare('SELECT id, status, created_at, algorithm_version FROM analyses WHERE event_id = ? ORDER BY id DESC LIMIT 20'),
    approve: db.prepare("UPDATE analyses SET status = 'APPROVED', approved_by = ?, approved_at = ? WHERE id = ? AND event_id = ? AND status = 'DRAFT'"),
    publicLatest: db.prepare(`SELECT e.*, a.id AS a_id, a.result_json, a.created_at AS a_created_at FROM events e
                              JOIN analyses a ON a.event_id = e.id AND a.status = 'APPROVED'
                              WHERE e.venue_id = ? AND e.ends_at >= ? ORDER BY e.starts_at ASC, a.id DESC LIMIT 1`),
    quarantine: db.prepare('SELECT id, dataset_id, fetched_at, sha256, quarantine_reason FROM raw_records WHERE quarantined = 1 ORDER BY id DESC LIMIT 50'),
  };

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY === '1' ? 1 : false);
  app.set('query parser', 'simple');

  // 1) 요청 ID
  app.use((req, res, next) => {
    req.id = crypto.randomUUID();
    res.setHeader('X-Request-Id', req.id);
    req.audit = audit.log;
    next();
  });

  // 2) 보안 헤더: 인라인 스크립트·외부 스크립트 금지, 프레이밍 금지, HSTS
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: [],
      },
    },
    strictTransportSecurity: { maxAge: 31536000, includeSubDomains: true, preload: false },
    referrerPolicy: { policy: 'no-referrer' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
  }));
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=(), payment=()');
    next();
  });

  // 3) CORS: 오직 CORS_ORIGIN(기본 https://myapp.com) 만 허용, '*' 금지, 인증 쿠키 허용
  const corsMw = cors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, false); // 동일 출처/비브라우저: CORS 헤더 미부여
      return cb(null, origin === config.CORS_ORIGIN ? origin : false);
    },
    credentials: true,
    methods: ['GET', 'POST'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token'],
    exposedHeaders: ['X-Request-Id'],
    maxAge: 600,
    optionsSuccessStatus: 204,
  });
  app.use('/api', corsMw);

  // 4) 상태변경 요청 Origin 검사 (로그인 CSRF 포함). 허용: 자기 자신(APP_ORIGIN) + CORS_ORIGIN
  const allowedOrigins = new Set([config.APP_ORIGIN, config.CORS_ORIGIN]);
  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.get('origin');
    if (!origin || !allowedOrigins.has(origin)) return res.status(403).json({ error: 'ORIGIN_REJECTED' });
    return next();
  });

  // 5) JSON 본문: 크기 제한 + application/json 만
  app.use('/api', express.json({ limit: '64kb', strict: true, type: 'application/json' }));
  app.use(cookieParser());
  app.use(auth.sessionMiddleware);
  app.use('/api', auth.csrfProtect);

  // 9) 속도 제한 (메모리 저장소 - 단일 인스턴스 전제. 다중 인스턴스는 Redis 저장소 필요)
  const limiterOpts = { standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'RATE_LIMITED' } };
  const apiLimiter = rateLimit({ ...limiterOpts, windowMs: 60_000, limit: config.RATE_LIMIT_PER_MIN });
  const loginLimiter = rateLimit({ ...limiterOpts, windowMs: 15 * 60_000, limit: 10, skipSuccessfulRequests: true });
  const analysisLimiter = rateLimit({ ...limiterOpts, windowMs: 60_000, limit: 3, keyGenerator: (req) => `u:${req.user?.id ?? 'anon'}` });
  app.use('/api', apiLimiter);

  const bad = (res, fields) => res.status(400).json({ error: 'VALIDATION_FAILED', fields });
  const notFound = (res) => res.status(404).json({ error: 'NOT_FOUND' });

  /** 행사 조회 + 객체 수준 인가 (권한 없음도 404 → 존재 여부 비노출) */
  function loadEventFor(req, res, id) {
    const e = q.eventById.get(id);
    if (!e || !canAccessEvent(req.user, e)) {
      if (e) audit.log(req.user?.id ?? null, 'authz.object_denied', `event:${id}`);
      notFound(res);
      return null;
    }
    return e;
  }

  /* ---------------- 공개 API ---------------- */
  app.get('/api/health', (_req, res) => {
    let dbOk = true;
    try { db.prepare('SELECT 1').get(); } catch { dbOk = false; }
    // 장애를 정상으로 표시하지 않는다
    res.status(dbOk ? 200 : 503).json({ status: dbOk ? 'ok' : 'degraded', db: dbOk ? 'ok' : 'unavailable' });
  });

  app.get('/api/public/venues/:venueId/advisory', (req, res) => {
    const p = parseOr400(VenueParam, req.params);
    if (!p.ok) return bad(res, p.fields);
    const venue = VENUES[p.value.venueId];
    const nowLocal = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16);
    const row = q.publicLatest.get(venue.id, nowLocal);
    const analysisRow = row ? { result_json: row.result_json, created_at: row.a_created_at } : null;
    return res.json(dto.toPublic(venue, row, analysisRow));
  });

  app.get('/api/public/venues/:venueId/model', (req, res) => {
    const p = parseOr400(VenueParam, req.params);
    if (!p.ok) return bad(res, p.fields);
    const venue = VENUES[p.value.venueId];
    const detail = req.user && can(req.user, 'event:read_own');
    return res.json(detail ? dto.venueGeometryDetail(venue) : dto.venueGeometryPublic(venue));
  });

  /* ---------------- 인증 ---------------- */
  app.post('/api/auth/login', loginLimiter, async (req, res, next) => {
    try {
      const p = parseOr400(LoginBody, req.body);
      if (!p.ok) return res.status(401).json({ error: 'INVALID_CREDENTIALS' }); // 형식 오류도 동일 응답
      const r = await auth.login(p.value.email, p.value.password, req.ip, p.value.otp);
      if (!r) return res.status(401).json({ error: 'INVALID_CREDENTIALS' });
      res.cookie(auth.COOKIE, r.token, auth.cookieOptions(r.ttl));
      return res.json({ user: { role: r.user.role }, csrfToken: r.csrf });
    } catch (e) { return next(e); }
  });

  app.post('/api/auth/logout', (req, res) => {
    auth.logout(req);
    res.clearCookie(auth.COOKIE, { httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
    res.json({ ok: true });
  });

  app.get('/api/auth/me', (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'AUTH_REQUIRED' });
    return res.json({ user: { role: req.user.role }, csrfToken: req.session.csrf });
  });

  /* ---------------- 행사·분석 ---------------- */
  app.get('/api/events', requirePermission('event:read_own'), (req, res) => {
    const rows = req.user.role === 'operator' ? q.eventsByOrg.all(req.user.org_id ?? -1) : q.eventsAll.all();
    res.json({ events: rows.map(dto.toEventDto) });
  });

  app.post('/api/events', requirePermission('event:create'), (req, res) => {
    // 객체 프로토타입 키(__proto__, constructor 등) 조회 방지: 자기 소유 키만 허용
    const vid = req.body?.venueId;
    if (typeof vid !== 'string' || !Object.hasOwn(VENUES, vid)) return bad(res, ['venueId']);
    const venue = VENUES[vid];
    const p = parseOr400(eventBody(venue), req.body);
    if (!p.ok) return bad(res, p.fields);
    if (req.user.org_id === null) return res.status(403).json({ error: 'FORBIDDEN' });
    const b = p.value;
    // org_id·created_by 는 요청 본문이 아니라 세션에서만 결정 (Mass Assignment·권한 상승 방지)
    const info = q.insertEvent.run(req.user.org_id, venue.id, b.title, b.startsAt, b.endsAt, b.expectedAttendance, JSON.stringify(b.plan), req.user.id, Date.now());
    const id = Number(info.lastInsertRowid);
    audit.log(req.user.id, 'event.create', `event:${id}`);
    return res.status(201).json({ event: dto.toEventDto(q.eventById.get(id)) });
  });

  app.get('/api/events/:id', requirePermission('event:read_own'), (req, res) => {
    const p = parseOr400(IdParam, req.params);
    if (!p.ok) return bad(res, p.fields);
    const e = loadEventFor(req, res, p.value.id);
    if (!e) return undefined;
    return res.json({ event: dto.toEventDto(e), analyses: q.analysesByEvent.all(e.id).map((a) => ({ id: a.id, status: a.status, createdAt: new Date(a.created_at).toISOString() })) });
  });

  app.post('/api/events/:id/analyze', requirePermission('analysis:run'), analysisLimiter, async (req, res, next) => {
    try {
      const p = parseOr400(IdParam, req.params);
      if (!p.ok) return bad(res, p.fields);
      const e = loadEventFor(req, res, p.value.id);
      if (!e) return undefined;
      const aid = await analysis.run(e, req.user.id);
      const row = q.analysisById.get(aid, e.id);
      return res.status(201).json(can(req.user, 'analysis:read_detail') ? dto.toOfficer(VENUES[e.venue_id], row, e) : dto.toOperator(VENUES[e.venue_id], row));
    } catch (err) { return next(err); }
  });

  app.get('/api/events/:id/analyses/:aid', requirePermission('event:read_own'), (req, res) => {
    const p = parseOr400(IdAidParam, req.params);
    if (!p.ok) return bad(res, p.fields);
    const e = loadEventFor(req, res, p.value.id);
    if (!e) return undefined;
    const row = q.analysisById.get(p.value.aid, e.id);
    if (!row) return notFound(res);
    if (can(req.user, 'analysis:read_detail')) {
      audit.log(req.user.id, 'analysis.read_detail', `analysis:${row.id}`);
      return res.json(dto.toOfficer(VENUES[e.venue_id], row, e));
    }
    return res.json(dto.toOperator(VENUES[e.venue_id], row));
  });

  app.post('/api/events/:id/analyses/:aid/reproduce', requirePermission('analysis:read_detail'), analysisLimiter, async (req, res, next) => {
    try {
      const p = parseOr400(IdAidParam, req.params);
      if (!p.ok) return bad(res, p.fields);
      const e = loadEventFor(req, res, p.value.id);
      if (!e) return undefined;
      const row = q.analysisById.get(p.value.aid, e.id);
      if (!row) return notFound(res);
      return res.json(await analysis.reproduce(e, row, req.user.id));
    } catch (err) { return next(err); }
  });

  // 공개 안내에 반영되는 것은 권한 있는 담당자가 승인한 분석뿐 (AI·자동 반영 없음)
  app.post('/api/events/:id/analyses/:aid/approve', requirePermission('analysis:read_detail'), (req, res) => {
    const p = parseOr400(IdAidParam, req.params);
    if (!p.ok) return bad(res, p.fields);
    const e = loadEventFor(req, res, p.value.id);
    if (!e) return undefined;
    const info = q.approve.run(req.user.id, Date.now(), p.value.aid, e.id);
    if (Number(info.changes) !== 1) return res.status(409).json({ error: 'NOT_APPROVABLE' });
    audit.log(req.user.id, 'analysis.approve', `analysis:${p.value.aid}`);
    return res.json({ ok: true });
  });

  /* ---------------- 안전관리·관리자 ---------------- */
  app.get('/api/officer/quarantine', requirePermission('data:review_quarantine'), (_req, res) => {
    res.json({ records: q.quarantine.all().map((r) => ({ id: r.id, datasetId: r.dataset_id, fetchedAt: new Date(r.fetched_at).toISOString(), sha256: r.sha256, reasons: (r.quarantine_reason || '').split(',') })) });
  });

  app.get('/api/admin/audit/verify', requirePermission('audit:read'), (req, res) => {
    const v = audit.verify();
    audit.log(req.user.id, 'audit.verify', null, { ok: v.ok });
    res.json(v);
  });

  // 데모: 저장소에 포함된 합성 샘플을 원본 저장소로 수집 (실제 API 수집은 scripts/fetch-public-data.js)
  app.post('/api/admin/data/ingest-sample', requirePermission('user:manage'), (req, res) => {
    const text = fs.readFileSync(SAMPLE_FILE, 'utf8');
    const r = ingest(db, audit, { datasetId: '15164822', sourceUrl: 'file:data/samples/olympicpark_hourly_SYNTHETIC.json', payloadText: text });
    audit.log(req.user.id, 'data.ingest_sample', `raw:${r.rawId}`, { ok: r.ok });
    res.status(201).json({ rawId: r.rawId, ok: r.ok, quarantined: r.quarantined, reasons: r.reasons, stale: r.stale, isSynthetic: r.isSynthetic });
  });

  /* ---------------- 정적 파일 (경로 탐색 방지: express.static + dotfiles 거부) ---------------- */
  app.use(express.static(PUBLIC_DIR, { dotfiles: 'deny', index: 'index.html', fallthrough: true, maxAge: '1h' }));
  app.use('/vendor/three', express.static(path.join(__dirname, '..', 'node_modules', 'three', 'build'), { dotfiles: 'deny', maxAge: '1d' }));

  app.use('/api', (_req, res) => notFound(res));

  // 10) 오류 처리: 기술 정보(스택·SQL·경로) 비노출, 서버 로그에는 요청 ID 와 함께 기록
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'PAYLOAD_TOO_LARGE' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'MALFORMED_JSON' });
    if (err?.status === 429) return res.status(429).json({ error: err.code || 'RATE_LIMITED' });
    if (err?.status === 400) return res.status(400).json({ error: err.code || 'BAD_REQUEST' });
    if (err?.status === 422 || err?.status === 503) return res.status(err.status).json({ error: err.code });
    logger.error(`[error] req=${req.id} ${err?.name || 'Error'}: ${String(err?.message || '').slice(0, 200)}`);
    return res.status(500).json({ error: 'INTERNAL_ERROR', requestId: req.id });
  });

  return { app, db, auth, audit, fieldCrypto };
}

module.exports = { createApp };
