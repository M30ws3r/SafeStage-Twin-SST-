# 공개 정적 데모 (GitHub Pages)

공모전 기획서 1-3 "활용사례 서비스 확인 방법"에 기재하는 URL 용 데모입니다.

## 무엇이 들어 있나
| 경로 | 내용 |
|---|---|
| `site/index.html`, `site/demo.css`, `site/js/demo.js` | 정적 데모 화면 (서버·API·로그인 없음) |
| `site/data/scenarios.json` | `scripts/build-static-demo.js` 가 **프로토타입 엔진을 그대로 실행해** 만든 결과 (수기 편집 없음) |
| `site/app.css`, `site/js/view3d.js`, `site/vendor/three/` | 빌드 스크립트가 `public/`·`node_modules/three` 에서 복사 (three.js MIT 라이선스 포함) |
| `.github/workflows/pages.yml` | main 브랜치 푸시 → 테스트 통과 → 데모 데이터 재계산 → Pages 배포 |

## 시나리오 (가상 행사 · 합성 데이터)
- A: 기본 운영계획(관객 15,000명, 공공데이터 형식 합성 샘플로 추정)
- B: 북측 주출입구(G1) 폐쇄
- C: 관객 수 미확인 → 만석 가정(보수적)

## 범위와 한계 (과장 금지)
- 정적 데모에는 로그인·RBAC·분석 승인·감사로그·개인정보 암호화가 **없습니다.** 해당 기능은 전체 프로토타입(로컬 HTTPS 실행, README 참고)에 있습니다.
- 수치는 실제 관측값이 아닌 시뮬레이션 결과이며, 공연장 형상은 개념 모델입니다.
- 사용 공공데이터: 한국체육산업개발주식회사_올림픽공원 차량입출차, 공연, 날씨정보 등 연계 데이터(오픈API, 15164822) — 데모는 **형식만 모사한 합성 샘플**을 씁니다.

## 보안 메모
- CSP `script-src 'self'`(외부 CDN·인라인 스크립트 없음), `innerHTML` 미사용, localStorage 미사용
- 배포물에 비밀값·계정·DB·서버 코드 미포함, 워크플로는 secrets 를 사용하지 않음
- 저장소 링크는 `<user>.github.io/<repo>/` 주소에서만 자동 표시(주소 하드코딩 없음)

## 로컬 재생성
```bash
npm ci
node scripts/build-static-demo.js
python -m http.server -d site 8080   # http://localhost:8080
```
