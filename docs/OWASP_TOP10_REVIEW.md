# OWASP Top 10 (2021) 기준 자체 코드 검토 — SafeStage Twin 0.1.0

| 범주 | 점검 결과 | 근거 코드 | 검토 중 발견·수정 |
|---|---|---|---|
| A01 접근통제 실패 | 기능·객체 권한 독립 검사, 권한 없음 404, org_id 세션 결정, 공개/운영/상세 DTO 분리 | rbac.js, app.js `loadEventFor`, dto.js | SST-V-002 승인 쿼리에 `event_id` 조건 추가 |
| A02 암호화 실패 | TLS1.2+·HSTS, AES-256-GCM+AAD, 키 버전·rewrap, 세션 토큰 해시 저장, 운영 키 누락 시 기동 거부 | server.js, crypto.js, config.js | — |
| A03 인젝션 | Prepared Statement 전용, zod strict, 셸 미사용(개발 인증서 스크립트는 고정 인자 execFileSync) | db.js, validation.js | SST-V-004 프로토타입 키 조회 차단 |
| A04 안전하지 않은 설계 | 승인 워크플로(AI·자동 반영 없음), 데이터 부족 시 보수적 판정, 분석 자원 제한 | services/analysis.js, engine.js | SST-V-005 워커 분리 |
| A05 보안 설정 오류 | helmet CSP(인라인 금지), CORS 단일 Origin, x-powered-by 제거, 오류 일반화, 정적 dotfiles 거부 | app.js | SST-V-006 UI hidden |
| A06 취약·노후 구성요소 | 버전 고정, lockfile, npm audit 0건, SBOM, CI 스캐너 | package.json, sbom.cdx.json | — |
| A07 식별·인증 실패 | bcrypt 12, 잠금, 속도 제한, 동일 오류, MFA, `__Host-` 쿠키 | auth.js | 잔여 L-03~L-05 |
| A08 소프트웨어·데이터 무결성 실패 | 원본 해시·append-only, 감사 해시체인, 재현 해시, `npm ci --ignore-scripts` | integrity.js, audit.js | SST-V-003 이상치 오탐 |
| A09 로깅·모니터링 실패 | 보안 이벤트 감사로그(로그인 실패·권한 거부·격리·승인), 요청 ID | audit.js, app.js | — |
| A10 SSRF | 정규화 후 https 정확 일치, 원문 `https://`, 허용목록, IP·사설망 차단, DNS 고정, 리다이렉트 재검증 | urlGuard.js, publicData.js | SST-V-001 비정규 스킴 차단 |

## 수정 코드 예시

### SST-V-001 (urlGuard.js)
```js
// 수정 전: if (raw.slice(0, 6).toLowerCase() !== 'https:') ...   → 'https:host' 형태 통과
// 수정 후: 정규 형태 'https://' 로 시작해야 통과 (대소문자 무시)
if (raw.slice(0, 8).toLowerCase() !== 'https://') throw new UrlRejected('scheme_raw');
```

### SST-V-004 (app.js)
```js
// 수정 전: const venue = VENUES[req.body?.venueId]; if (!venue) ...  → '__proto__' 가 truthy
const vid = req.body?.venueId;
if (typeof vid !== 'string' || !Object.hasOwn(VENUES, vid)) return bad(res, ['venueId']);
```

### SST-V-005 (services/analysis.js)
```js
// 수정 전: const opt = optimize(venue, plan, ctx, { seed });  → 메인 스레드 2~3초 점유
const opt = await optimizeInWorker(venue.id, plan, ctx, seed); // worker_threads, 60초·256MB 제한
```
