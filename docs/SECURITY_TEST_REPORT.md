# SECURITY_TEST_REPORT — SafeStage Twin 프로토타입

- 시험일: 2026-11-28 · 대상: 저장소 0.1.0 (자체 개발 시스템, 로컬 HTTPS 서버 127.0.0.1)
- 환경: Node.js 22.23 (node:sqlite), Linux 컨테이너, OpenSSL 3.0 자체서명 인증서(테스트 전용)
- 원칙: 실행하지 않은 테스트는 "미실행"으로 표기. 외부 공공기관 서버 대상 동적 테스트는 수행하지 않음.

## 1. 실행 결과 요약
| 구분 | 도구/방법 | 결과 | 증적 |
|---|---|---|---|
| 자동화 테스트 57건 | node:test (`npm test`) — 실제 HTTPS 서버 기동 | **57/57 통과** | evidence/test-run.txt |
| 로컬 정적 점검 | scripts/security-check.js (비밀정보·금지패턴·의존성 고정) | 발견 0건 (오탐 1건 규칙 개선 후) | evidence/security-check.json |
| 의존성 취약점 | npm audit --omit=dev | Critical 0 / High 0 / Moderate 0 / Low 0 | evidence/npm-audit.json |
| SBOM | @cyclonedx/cyclonedx-npm 4 | CycloneDX 1.6, 구성요소 75개 | ../sbom.cdx.json |
| Semgrep / CodeQL / Gitleaks / OSV-Scanner / Trivy / OWASP ZAP | GitHub Actions(.github/workflows/security.yml) | **미실행** — 로컬 환경에서 외부 바이너리 다운로드·실행이 허용되지 않아 CI 에 구성만 함. 첫 CI 실행 결과로 본 표를 갱신해야 함 | — |

## 2. 요구 시험 항목별 결과
| # | 항목 | 대표 테스트 | 결과 |
|---|---|---|---|
| 1 | 정상 입력 | 행사 등록 201, 분석 201, 승인 200, 공개 안내 조회 | 통과 |
| 2 | 비정상 입력 | 미정의 필드·과대 본문(413)·잘못된 JSON(400)·경로 파라미터 우회·꺾쇠/제어문자 정제·최대폭 초과·게이트 전부 폐쇄 | 통과 |
| 3 | 인증 우회 방지 | 위조 세션 토큰, SQLi/NoSQL 형태 로그인, 잠금 후 올바른 비밀번호 거부, MFA 미입력·오입력 거부 | 통과 |
| 4 | 권한 상승 방지 | 운영자→관리자·안전관리 API 403, 타 기관 행사 404(BOLA), org_id 주입 400 | 통과 |
| 5 | 데이터 위·변조 탐지 | 원본 append-only, 트리거 우회 변조 후 해시 불일치 탐지·산출 제외, 감사 해시체인 손상 탐지 | 통과 |
| 6 | 외부 API 장애 | 공공데이터 미수신 시 `PUBLIC_DATA_UNAVAILABLE`, 관객 미확인 시 만석 가정 | 통과(오프라인 경로). 실제 API 타임아웃·재시도는 **미실행**(네트워크 차단 환경) |
| 7 | AI 프롬프트 인젝션 방어 | 행사명 지시문 삽입 시 결과 해시 불변·승인 불변, 비허용 도구·환각 수치·금지표현 거부, LLM 장애 시 템플릿 | 통과 |
| 8 | API 호출 제한 | 로그인 실패 10회 초과 429, 전역 분당 한도 429, 분석 동시 1건 | 통과 |
| 9 | 민감정보 노출 | DB 내 이메일 평문 없음·bcrypt 형식, 오류 응답 기술정보 없음, 응답에 비밀번호·이메일 없음 | 통과 |
| 10 | 데이터 무결성 검증 | 스키마 위반·이상치·미정의 필드 격리 + 감사로그, 최신성 초과 표시 | 통과 |
| 11 | 위험정보 공개 수준 | 공개 응답에 links·width·staff·bottleneck·gate·plan·seed·hash 미포함, 승인 전 정보 없음, 운영자 응답에 detail 없음 | 통과 |
| 12 | 조치 후 회귀 | 아래 취약점 6건 수정 후 전체 57건 재실행 | 통과 |

## 3. 발견 취약점 (자체 코드 검토·테스트로 발견)
| ID | CWE | 심각도 | 위치 | 재현 조건 | 영향 | 판정 근거 | 조치 | 재검증 |
|---|---|---|---|---|---|---|---|---|
| SST-V-001 | CWE-20 / CWE-918 | Low | server/security/urlGuard.js | `https:apis.data.go.kr/x`(슬래시 없는 비정규 형태) 입력 시 통과 | 파서 차이 기반 우회의 여지(다운그레이드는 아님) | 정탐: 단위 테스트에서 통과 확인 | 원문이 대소문자 무시 `https://` 로 시작해야 하도록 이중 검사 | ssrf.test.js 통과 |
| SST-V-002 | CWE-754 | Low | server/app.js 승인 쿼리 | 승인 요청 시 바인딩 인자 수 불일치 → 500 | 승인 기능 장애(정보 노출 없음, 일반화된 500) | 정탐: 테스트 실패 재현 | `AND event_id = ?` 추가(객체 범위 한정 강화) | security.test.js 통과 |
| SST-V-003 | CWE-697 | Medium(안전) | server/data/integrity.js | 정상 합성 샘플 수집 시 공연일 급증을 이상치로 오판 → 전체 격리 | 정상 데이터가 산출에서 배제되어 "확인 필요" 상태 남발(가용성) | 정탐: 샘플 수집 결과 격리 | 시간대×공연일 층별 로버스트 z, 임계 8 | integrity.test.js(정상 통과·급증 격리) |
| SST-V-004 | CWE-1321 인접 / CWE-754 | Low | server/app.js 행사 등록 | `venueId: "__proto__"`/`"constructor"` → 프로토타입 객체 조회 후 500 | 오류 유발(DoS 표면), 정보 노출 없음 | 정탐: 테스트 재현 | `Object.hasOwn` 자기 소유 키만 허용, 워커도 동일 | security.test.js 통과 |
| SST-V-005 | CWE-400 | Medium | 분석 실행(메인 이벤트 루프) | 분석 실행 2~3초 동안 다른 요청 지연 | 분석 반복 호출 시 가용성 저하 | 정탐: 설계 검토 | worker_threads 분리, 60초 제한·256MB 상한, 동시 1건, 사용자당 분당 3회 | 테스트 통과, 잔여 위험 L-02 |
| SST-V-006 | CWE-200(경미) | Info | public/app.css | CSS `display:flex` 가 `hidden` 속성을 무시해 공개 화면에 재생 컨트롤 노출 | 데이터는 없음(UI 혼란) | 정탐: 화면 확인 | `[hidden]{display:none!important}` | 스크린샷 확인 |

## 4. 오탐 판정
| ID | 도구 규칙 | 위치 | 판정 근거 | 후속 |
|---|---|---|---|---|
| SST-FP-001 | security-check `shell-exec` (`exec(`) | server/db.js `db.exec(SCHEMA)` | node:sqlite DatabaseSync.exec 로 고정 DDL 문자열 실행, 셸·child_process 미사용, 사용자 입력 미포함 → 명령 삽입 불가 | 규칙을 child_process 모듈 import 탐지로 개선 |

## 5. 의존성(직접) 검토
| 패키지 | 버전 | 용도 | 실제 사용 | 비고 |
|---|---|---|---|---|
| express | 5.3.0 | 웹 프레임워크 | 예 | audit 0건 |
| helmet | 8.3.0 | 보안 헤더 | 예 | 의존성 0 |
| cors | 2.8.6 | CORS | 예 | — |
| express-rate-limit | 8.7.5 | 속도 제한 | 예 | 메모리 저장소(L-01) |
| cookie-parser | 1.4.7 | 쿠키 파싱 | 예 | 서명 미사용(세션은 서버 저장) |
| bcryptjs | 3.0.3 | bcrypt 해시 | 예 | 순수 JS(네이티브 빌드·설치 스크립트 없음) |
| zod | 4.6.7 | 스키마 검증 | 예 | — |
| validator | 13.15.35 | 문자열 정제 | 예 | — |
| three | 0.187.0 | 3D 렌더링(브라우저) | 예(정적 제공) | 서버 실행 경로 아님 |
CISA KEV·OSV 대조는 CI(osv-scanner) 실행 후 기재 필요(현재 **미실행**).

## 6. 미해결 위험
SECURITY_LIMITATIONS.md 의 L-01~L-14.
