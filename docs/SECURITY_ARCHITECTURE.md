# SECURITY_ARCHITECTURE — SafeStage Twin

원칙: Security by Design · Privacy by Design · Secure by Default. 참조 기준: OWASP Top 10(2021), OWASP API Security Top 10(2023), OWASP ASVS 4.0.3, CWE Top 25, NIST SP 800-218(SSDF), 행정안전부 「소프트웨어 개발보안 가이드」.
※ 최신 판(예: OWASP Top 10 2025 등) 공표 여부는 제출 전 공식 사이트에서 재확인할 것.

## 1. 계층 구조
| 계층 | 구성 | 핵심 통제 |
|---|---|---|
| 전송 | HTTPS 전용 서버(`server.js`) | TLS 1.2+, 평문 리스너 없음, HSTS 1년 |
| 경계 | helmet·CORS·Origin 검사 | CSP `script-src 'self'`(인라인 금지), frame-ancestors none, CORS 단일 Origin `https://myapp.com` + credentials |
| 인증 | bcrypt·세션·MFA | `__Host-` Secure HttpOnly SameSite=Strict 쿠키, DB 에는 토큰 SHA-256만, 운영 관리자 MFA |
| 인가 | `rbac.js` | 기능(BFLA)·객체(BOLA) 독립 검사, 권한 없음=404 |
| 입력 | `validation.js` | zod strict(미정의 필드 거부), validator 정제, NFKC |
| 데이터 | `db.js`·`crypto.js` | Prepared Statement 전용, 필드 암호화, append-only 원본·감사 |
| 분석 | 워커 스레드 엔진 | 결정적 난수(seed), 입력·결과 해시, 시간·메모리 제한 |
| AI | `advisor.js` | 설명 전용, 숫자·열거형 입력, 출력 검증, 기본 비활성 |
| 외부연동 | `urlGuard.js`·`publicData.js` | 허용목록·DNS 고정·리다이렉트 재검증·크기/시간 제한 |

## 2. CORS 정책(요구사항 반영)
- `Access-Control-Allow-Origin` 은 요청 Origin 이 정확히 `https://myapp.com`(CORS_ORIGIN) 일 때만 그 값으로 반영, `*` 사용 안 함.
- `Access-Control-Allow-Credentials: true`, 허용 메서드 GET/POST, 허용 헤더 Content-Type·X-CSRF-Token, preflight 캐시 600초.
- 설정값이 `*`·http·경로 포함이면 **기동 거부**(`config.js`).
- CORS 와 별개로 상태변경 요청은 Origin 이 APP_ORIGIN 또는 CORS_ORIGIN 이 아니면 403 (CSRF 심층 방어).

## 3. 인증·세션
- 비밀번호 12~72바이트(bcrypt 72바이트 절단 방지), cost 12. 존재하지 않는 계정도 더미 해시 비교.
- 세션 토큰 256bit, 서버 저장(해시), TTL 120분, 로그아웃 시 삭제, 로그인 시 신규 발급(세션 고정 방지).
- CSRF: 세션별 동기화 토큰(X-CSRF-Token) 상수시간 비교 + Origin 검사 + SameSite=Strict.

## 4. 오류 처리·로깅
- 클라이언트에는 오류 코드와 요청 ID 만 반환(스택·SQL·경로 비노출). 서버 로그는 요청 ID·오류명·메시지 200자.
- 감사로그 detail 에는 ID·코드만(개인정보·비밀 금지). HMAC 해시체인으로 위·변조 검출.

## 5. 개인정보 암호화와 키 관리 전략
| 항목 | 방식 |
|---|---|
| 대상 | users.email, users.name, users.mfa_secret (향후: 연락처, 위치 동의 기록) |
| 알고리즘 | AES-256-GCM, 필드별 96bit 난수 IV, 128bit 태그, AAD=`테이블.컬럼`(암호문 이동 공격 차단) |
| 형식 | `enc1.<keyId>.<iv>.<ct>.<tag>` → 키 버전 식별 |
| 검색 | 이메일은 별도 키 HMAC-SHA256 블라인드 인덱스(정규화 후)로만 조회 |
| 비밀번호 | 암호화가 아닌 bcrypt 단방향 해시 |
| 키 저장 | 운영: KMS/Secret Manager(예: AWS KMS·NCP KMS·HashiCorp Vault)가 환경변수로 주입, 디스크·저장소·로그 미기록. 개발: .env(gitignore) |
| 키 분리 | 데이터 암호화 키(DATA_KEYS) · 블라인드 인덱스 키 · 감사 HMAC 키 · TLS 키를 각각 분리 |
| 교체 | 신규 키 버전 추가 → DATA_KEY_ACTIVE 변경 → `rewrap()` 배치로 재암호화 → 구키 폐기. 주기 12개월 또는 유출 의심 즉시 |
| 운영 필수 | production 에서 키 누락 시 기동 거부, 개발 임시키는 휘발성(재시작 시 복호화 불가) 경고 |
| 확장 | 운영 시 봉투 암호화: KMS 마스터키(KEK)로 데이터키(DEK) 래핑, DEK 는 메모리에서만 사용 |

## 6. Unity·디지털 트윈 클라이언트(향후 단계) 보안 설계
- Unity/WebGL 빌드에 API 키·관리자 토큰 포함 금지. 시민용은 공개 API 만, 권한 기능은 동일한 세션·RBAC 서버 검증.
- 위험도·승인 등 결정은 서버 권위(authoritative). 클라이언트가 보낸 시뮬레이션 파라미터는 서버 스키마로 범위 검증.
- AssetBundle·외부 리소스는 서명/해시 매니페스트로 무결성 확인, 다운로드 경로 허용목록.
- WebGL 배포 시 동일 CSP·CORS·HSTS 적용, 릴리스 빌드 Development Build·스크립트 디버깅 비활성.
- 시뮬레이션 결과에는 항상 "시뮬레이션·실제 관측 아님" 표지.

## 7. 배포 권장 구성
TLS 종단 프록시(공인 인증서) → TRUST_PROXY=1, 앱은 127.0.0.1 바인딩 / 비밀정보는 KMS 주입 / DB 는 PostgreSQL(파라미터 바인딩 동일 원칙) / 속도 제한 저장소 Redis / 로그는 중앙 수집(개인정보 마스킹).
