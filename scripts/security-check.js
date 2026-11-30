'use strict';
/**
 * 로컬 보안 점검 (외부 도구 없이 실행 가능한 1차 게이트)
 *  1) 비밀정보 노출 패턴 검사 (Gitleaks 의 핵심 규칙 일부를 정규식으로 구현)
 *  2) 금지 코드 패턴 검사 (문자열 결합 SQL, eval, innerHTML, TLS 검증 비활성, CORS '*', 평문 http 연동 등)
 *  3) 의존성: 버전 고정·lockfile 존재, npm audit(High/Critical 0건)
 * 정식 도구(Semgrep·CodeQL·Gitleaks·OSV-Scanner·Trivy·ZAP)는 .github/workflows/security.yml 에서 실행한다.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'certs', 'data', '_work']);
const SKIP_FILES = new Set(['.env', 'package-lock.json', 'sbom.cdx.json']);
const TEXT_EXT = /\.(js|cjs|mjs|json|md|yml|yaml|html|css|txt|example|sh)$/i;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), out); continue; }
    if (SKIP_FILES.has(e.name)) continue;
    if (TEXT_EXT.test(e.name) || e.name.startsWith('.')) out.push(path.join(dir, e.name));
  }
  return out;
}

const SECRET_RULES = [
  ['private-key', /-----BEGIN (RSA |EC |OPENSSH |)PRIVATE KEY-----/],
  ['aws-access-key', /\bAKIA[0-9A-Z]{16}\b/],
  ['github-token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['slack-token', /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ['openai-like-key', /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['assigned-secret', /(DATA_KEYS|BLIND_INDEX_KEY|AUDIT_HMAC_KEY|DATA_GO_KR_SERVICE_KEY)\s*=\s*(v\d:)?[A-Za-z0-9+/%]{30,}={0,2}/],
  ['service-key-in-url', /serviceKey=(?!REDACTED)[A-Za-z0-9%+/]{30,}/],
];

const CODE_RULES = [
  ['sql-string-concat', /prepare\(\s*`[^`]*\$\{/, /server\//],
  ['eval', /\beval\s*\(|new Function\s*\(/, /server\/|public\//],
  ['innerHTML', /\.innerHTML\s*=|insertAdjacentHTML|document\.write\(/, /public\//],
  ['tls-verify-disabled', /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED/, /server\/|scripts\//],
  ['cors-wildcard', /Access-Control-Allow-Origin['"]?\s*[:,]\s*['"]\*|origin\s*:\s*['"]\*['"]/, /server\//],
  ['plain-http-upstream', /['"`]http:\/\/(?!localhost)/, /server\//],
  // 1차 규칙(`exec(`)은 SQLite db.exec 를 오탐 → child_process 모듈 사용 자체를 탐지하도록 개선(오탐 SST-FP-001)
  ['shell-exec', /require\(['"](node:)?child_process['"]\)/, /server\//],
  ['math-random-in-sim', /Math\.random\(/, /server\/sim\//],
];

const findings = [];
for (const f of walk(ROOT)) {
  const rel = path.relative(ROOT, f).split(path.sep).join('/');
  if (rel.startsWith('scripts/security-check.js') || rel.startsWith('tests/')) continue;
  const text = fs.readFileSync(f, 'utf8');
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const [id, re] of SECRET_RULES) if (re.test(line)) findings.push({ type: 'secret', id, file: rel, line: i + 1 });
    for (const [id, re, scope] of CODE_RULES) if (scope.test(rel) && re.test(line) && !/^\s*(\/\/|\*)/.test(line)) findings.push({ type: 'code', id, file: rel, line: i + 1 });
  });
}

// .env 가 .gitignore 에 포함되어 있는지
const gi = fs.existsSync(path.join(ROOT, '.gitignore')) ? fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8') : '';
if (!/^\.env$/m.test(gi)) findings.push({ type: 'config', id: 'env-not-ignored', file: '.gitignore', line: 0 });
if (!/^certs\/$/m.test(gi)) findings.push({ type: 'config', id: 'certs-not-ignored', file: '.gitignore', line: 0 });

// 의존성 버전 고정·lockfile
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
for (const [n, v] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
  if (!/^\d+\.\d+\.\d+$/.test(v)) findings.push({ type: 'deps', id: 'unpinned', file: 'package.json', line: 0, detail: `${n}@${v}` });
}
if (!fs.existsSync(path.join(ROOT, 'package-lock.json'))) findings.push({ type: 'deps', id: 'no-lockfile', file: 'package-lock.json', line: 0 });

let audit = { status: 'skipped' };
try {
  const out = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['audit', '--omit=dev', '--json'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const v = JSON.parse(out).metadata.vulnerabilities;
  audit = { status: 'ok', ...v };
} catch (e) {
  try { const v = JSON.parse(e.stdout).metadata.vulnerabilities; audit = { status: 'vulnerable', ...v }; } catch { audit = { status: 'unavailable' }; }
}
if (audit.high > 0 || audit.critical > 0) findings.push({ type: 'deps', id: 'npm-audit-high', file: 'package-lock.json', line: 0, detail: JSON.stringify(audit) });

const report = { checkedAt: new Date().toISOString(), findings, npmAudit: audit };
console.log(JSON.stringify(report, null, 2));
process.exit(findings.length ? 1 : 0);
