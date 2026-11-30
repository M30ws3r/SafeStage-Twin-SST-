'use strict';
/**
 * 환경설정 로더 (Secure by Default)
 * - 모든 비밀정보는 환경변수(또는 서버측 비밀저장소가 주입한 환경변수)에서만 읽는다.
 * - 운영(production)에서 필수 비밀정보가 없거나 약하면 기동을 거부한다(fail-fast).
 * - CORS Origin 은 '*' 를 허용하지 않으며 https:// 스킴만 허용한다.
 */
const { z } = require('zod');

const isProd = process.env.NODE_ENV === 'production';

const b64Key = (bytes) =>
  z.string().refine((v) => {
    try { return Buffer.from(v, 'base64').length === bytes; } catch { return false; }
  }, { message: `must be base64 of ${bytes} bytes` });

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8443),
  // TLS (HTTPS 전용 서버). 운영에서 TLS 종단이 프록시(로드밸런서)에서 이뤄지면 TRUST_PROXY=1 로 설정
  TLS_CERT_FILE: z.string().optional(),
  TLS_KEY_FILE: z.string().optional(),
  TRUST_PROXY: z.enum(['0', '1']).default('0'),
  // CORS: 단일 허용 Origin (요구사항: https://myapp.com)
  CORS_ORIGIN: z.string().default('https://myapp.com'),
  // 이 서버 자신의 공개 Origin (자체 웹 UI 의 상태변경 요청 Origin 검사용)
  APP_ORIGIN: z.string().default('https://localhost:8443'),
  RATE_LIMIT_PER_MIN: z.coerce.number().int().min(10).max(10000).default(120),
  DB_FILE: z.string().default('./data/sst.sqlite'),
  // 데이터 암호화 키(KEK). "v1:<base64 32B>,v2:<base64 32B>" 형식, ACTIVE 버전으로 신규 암호화
  DATA_KEYS: z.string().optional(),
  DATA_KEY_ACTIVE: z.string().default('v1'),
  // 이메일 검색용 블라인드 인덱스 HMAC 키(암호화 키와 분리)
  BLIND_INDEX_KEY: b64Key(32).optional(),
  // 감사로그 해시체인 HMAC 키
  AUDIT_HMAC_KEY: b64Key(32).optional(),
  BCRYPT_COST: z.coerce.number().int().min(10).max(15).default(12),
  SESSION_TTL_MIN: z.coerce.number().int().min(5).max(24 * 60).default(120),
  // 공공데이터포털 인증키 (서버 전용, 프런트엔드/Unity 빌드에 절대 포함 금지)
  DATA_GO_KR_SERVICE_KEY: z.string().optional(),
  // 외부 LLM 사용 여부 (기본 비활성). 활성화해도 민감정보는 전송하지 않음
  AI_EXTERNAL_LLM: z.enum(['off', 'on']).default('off'),
});

function loadConfig(env = process.env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // 어떤 키가 잘못됐는지만 알리고 값은 출력하지 않는다.
    const keys = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Invalid configuration: ${keys}`);
  }
  const c = parsed.data;

  // CORS Origin 검증: 와일드카드 금지, https 강제, 경로/쿼리 금지
  let origin;
  try { origin = new URL(c.CORS_ORIGIN); } catch { throw new Error('Invalid configuration: CORS_ORIGIN'); }
  if (c.CORS_ORIGIN.includes('*') || origin.protocol !== 'https:' || origin.origin !== c.CORS_ORIGIN) {
    throw new Error('Invalid configuration: CORS_ORIGIN must be a single https origin (no wildcard/path)');
  }

  let app;
  try { app = new URL(c.APP_ORIGIN); } catch { throw new Error('Invalid configuration: APP_ORIGIN'); }
  if (app.protocol !== 'https:' || app.origin !== c.APP_ORIGIN) throw new Error('Invalid configuration: APP_ORIGIN must be an https origin');

  const prod = c.NODE_ENV === 'production';
  if (prod) {
    const missing = ['DATA_KEYS', 'BLIND_INDEX_KEY', 'AUDIT_HMAC_KEY'].filter((k) => !c[k]);
    if (missing.length) throw new Error(`Missing required secrets in production: ${missing.join(', ')}`);
    if (c.TRUST_PROXY === '0' && (!c.TLS_CERT_FILE || !c.TLS_KEY_FILE)) {
      throw new Error('Production requires TLS_CERT_FILE/TLS_KEY_FILE or TRUST_PROXY=1 behind a TLS-terminating proxy');
    }
  }
  return Object.freeze({ ...c, isProd: prod });
}

module.exports = { loadConfig, isProd };
