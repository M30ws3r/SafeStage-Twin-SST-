# THREAT_MODEL — SafeStage Twin (STRIDE)

작성일: 2026-11-28 · 대상 버전: 프로토타입 0.1.0 · 방법: STRIDE + 데이터 흐름도(DFD)

## 1. 시스템 경계와 데이터 흐름도(DFD)

```
[시민 브라우저]──(TB1: 인터넷, HTTPS)──┐
[운영자/안전관리자/관리자 브라우저]──(TB1)──┤
[Unity 클라이언트(향후)]──(TB1)─────────┘
                                         ▼
                         ┌──────────────────────────────┐
                         │ SST API 서버 (Node.js, HTTPS) │
                         │  · 인증/세션/RBAC/CSRF/CORS    │
                         │  · 입력검증(zod·validator)     │
                         │  · 분석 서비스 → 워커 스레드    │──(TB3: 프로세스 경계)──▶[시뮬레이션 워커]
                         │  · AI 설명(템플릿, LLM 기본 off)│──(TB4: 외부 LLM, 기본 차단)──▶[외부 LLM]
                         └──────┬───────────────┬────────┘
                    (TB2: 저장소)│               │(TB5: 외부망, HTTPS·허용목록·DNS 고정)
                                ▼               ▼
                 [SQLite: users(암호화)·events·    [공공데이터포털 apis.data.go.kr]
                  analyses·raw(append-only)·        15164822 · 15168686 · 15159093 (오픈API)
                  processed·audit(hash-chain)]      15164156 · 15127487 (파일데이터)
```

신뢰 경계: TB1 클라이언트↔서버, TB2 서버↔DB, TB3 메인↔워커, TB4 서버↔외부 LLM, TB5 서버↔공공데이터 API.
**클라이언트(웹·Unity)는 신뢰하지 않는다.** 역할·권한·위험도는 서버에서만 결정한다.

## 2. 공격 표면

| 표면 | 노출 | 비고 |
|---|---|---|
| `GET /api/public/*` | 인터넷(비인증) | 구역 단위 안내·개념 기하만 |
| `POST /api/auth/login` | 인터넷 | 속도 제한·계정 잠금·동일 오류 응답 |
| `/api/events*`, `/api/officer/*`, `/api/admin/*` | 인증 사용자 | 기능·객체 권한 독립 검사 |
| 정적 파일 `/`, `/js`, `/vendor/three` | 인터넷 | dotfiles 거부, 경로 정규화 |
| 공공데이터 수집 스크립트 | 서버 콘솔(관리자) | 외부 응답 = 비신뢰 입력 |
| MFA 등록·시드 스크립트 | 서버 콘솔 | 웹 미노출 |
| CI/CD (GitHub Actions) | 저장소 권한자 | 최소 권한, 액션 버전 고정 |

## 3. 위협 목록 및 대응 (요구 11개 항목 매핑)

| ID | STRIDE | 위협 | 대응(구현 위치) | 검증 |
|---|---|---|---|---|
| T-01 | S | 사용자·관리자 계정 도용(무차별 대입·크리덴셜 스터핑) | bcrypt(cost 12), 5회 실패 15분 잠금, 로그인 10회/15분 IP 제한, 동일 오류 응답, 더미 해시로 타이밍 평준화, 관리자·안전관리자 운영 MFA(TOTP) 필수 (`security/auth.js`) | security.test.js 인증·MFA |
| T-02 | T | 공공데이터 위·변조·데이터 오염 | 원본 SHA-256·append-only 트리거, 스키마(zod strict), 층별 로버스트 이상치 탐지, 격리 + 감사로그 알림, 사용 시 해시 재검증 (`data/integrity.js`, `services/analysis.js`) | integrity.test.js |
| T-03 | T | 위험도 산출 결과의 인위적 조작 | 결과·입력 정규화 해시 저장, 재현 API, 알고리즘 버전·seed 기록, 분석 결과 수정 API 없음, 감사 해시체인 | integrity.test.js 재현 |
| T-04 | S/T | 허위 행사정보·혼잡정보 주입 | 행사 등록은 인증된 운영자만·기관은 세션에서 결정, 입력 정제, 공개 안내는 **안전관리자 승인 분석만** 반영 | security.test.js 공개수준 |
| T-05 | I | API 키·인증정보 탈취 | 키는 서버 환경변수만, 로그·URL 저장 시 REDACTED, .env·certs gitignore, 비밀정보 패턴 검사, 프런트·Unity 번들 미포함 | security-check.js |
| T-06 | E | 관리자 권한 상승(BFLA·Mass Assignment) | 권한 표(`rbac.js`) 기반 기능 인가, strict 스키마로 미정의 필드 거부, 역할 변경 API 없음 | security.test.js 인가 |
| T-07 | D | 서비스 거부 | 전역·로그인·분석별 속도 제한, 본문 64KB, 헤더·요청 타임아웃, 분석 워커 분리·동시 1건·60초 제한·메모리 상한 | security.test.js 속도제한 |
| T-08 | T/I | AI 프롬프트 인젝션(직접·간접) | 모델 입력은 숫자·열거형만, 도구 허용목록, 출력 스키마·근거 수치·금지표현 검증, AI 는 위험도·승인 변경 불가 (`ai/advisor.js`) | ai.test.js |
| T-09 | T | 외부 라이브러리·공급망 공격 | 버전 고정·lockfile, `npm ci --ignore-scripts`, SBOM(CycloneDX 1.6), npm audit·OSV·Trivy·Semgrep·CodeQL CI | VULNERABILITY_REMEDIATION |
| T-10 | I | 위험지역 분석정보의 악의적 활용 | 공개/운영자/안전관리자 DTO 분리, 공개는 4방위 구역 수준, 내부 통로·게이트 폭·인력 공백 비공개, 상세 조회 감사로그 | security.test.js 공개수준 |
| T-11 | I | 위치정보·개인정보 유출 | 시민 위치 미수집(프로토타입), 이메일·이름·MFA 비밀 AES-256-GCM, 블라인드 인덱스, 비식별 집계 데이터 우선 | integrity.test.js 암호화 |
| T-12 | T | SSRF·프로토콜 다운그레이드 | URL 정규화 후 https 정확 일치, 원문 `https://` 이중 확인, 허용 호스트, IP 리터럴·사설망 차단, DNS 고정, 리다이렉트 재검증 (`security/urlGuard.js`) | ssrf.test.js |
| T-13 | R | 행위 부인 | HMAC 해시체인 감사로그(UPDATE/DELETE 트리거 차단), 승인자·시각 기록 | integrity.test.js |
| T-14 | T | HTTP Request Smuggling | Node llhttp 엄격 파서 유지(insecureHTTPParser 미사용), CL+TE 동시 요청 400 | security.test.js |

## 4. 잔여 위험
SECURITY_LIMITATIONS.md 참조 (메모리 기반 속도 제한, 계정 잠금 악용, CI 도구 로컬 미실행 등).
