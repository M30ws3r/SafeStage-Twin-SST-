# SafeStage Twin (SST) — 공연장 디지털 트윈 기반 사전 안전검증 (프로토타입)

공연 종료 시 관객 이동·병목·출입구별 분산을 **행사 전에** 시뮬레이션하고, 운영계획(출입구 개방·폭·구역 배정·시차 퇴장·대기공간)의 개선안을 정량 비교해 행사 운영자에게 제공한다.

> ⚠ 시뮬레이션 결과는 실제 관측값이 아니며, 본 프로토타입은 재난안전 인증 시스템이 아니다. 공식 대피·통제·행사 변경은 권한 있는 담당자의 승인이 필요하다.

## 구성
- `server/` HTTPS API (Express 5, node:sqlite) · 보안(`security/`) · 데이터 무결성(`data/`) · 정량 엔진(`sim/`) · AI 설명(`ai/`)
- `public/` 3D 디지털 트윈 웹 UI (Three.js, 외부 CDN 없음)
- `tests/` 보안·무결성·엔진·AI 테스트 57건 · `docs/` 필수 보안 산출물 · `sbom.cdx.json` · `.github/workflows/security.yml`

## 실행 (Windows PowerShell 기준, Node.js 22.5 이상)
```powershell
npm ci --ignore-scripts
npm run dev:certs                 # 개발용 자체서명 인증서 (OpenSSL 필요: Git for Windows 포함)
copy .env.example .env            # 그 후 .env 의 REPLACE_WITH_... 3곳을 아래 명령 출력으로 교체
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
npm run seed                      # 데모 계정 3개(비밀번호는 터미널에 1회 표시) + 샘플 행사
npm start                         # https://localhost:8443
npm test                          # 보안 테스트 포함 57건
npm run security:check            # 로컬 비밀정보·금지패턴·의존성 점검
```
관리자로 로그인 → "합성 샘플 데이터 수집" → 운영자로 로그인 → "사전 안전검증 실행" → 안전관리자로 "재현성 검증"·"분석 승인" → 로그아웃 후 시민 안내 확인.

## 공공데이터 (한국체육산업개발주식회사)
- 15164822 [오픈API] 올림픽공원 차량입출차, 공연, 날씨정보 등 연계 데이터 — 수요 추정 (현재 형식 모사 합성 샘플)
- 15168686 [오픈API] 실시간 주차현황 — 주차구역 목적지 체계
- 15159093 [오픈API] 올림픽공원 입출차정보(전체구역) — 기준선(계획)
- 15164156 [파일데이터] 주차장 혼잡도 정보 — 검증(계획)
- 15127487 [파일데이터] 올림픽공원 공연장 실감형 콘텐츠 — 3D 형상 보정(계획)
