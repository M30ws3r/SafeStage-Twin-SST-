'use strict';
/**
 * AI 운영계획 분석 보조 (설명 전용)
 *
 * 역할 제한
 *  - 위험도·개선안은 정량 엔진(engine/optimizer)이 산출하고, 본 모듈은 그 근거를 "설명"만 한다.
 *  - 위험도 변경, 조치 자동 집행, 공식 대피·통제·행사취소 결정 기능 없음 (권한 있는 담당자 승인 필요 문구 고정)
 *
 * 보안 통제 (OWASP LLM Top 10 대응)
 *  - Direct/Indirect Prompt Injection: 행사명·공공데이터 텍스트 등 비신뢰 문자열을 프롬프트에 넣지 않는다.
 *    모델 입력은 숫자·열거형(enum) 화이트리스트 필드로만 구성한 JSON.
 *  - 도구 호출: 허용목록(ALLOWED_TOOLS) 외 호출 불가, 인자·출력 스키마 검증
 *  - 출력 검증: 스키마 + 입력에 없는 수치 등장 시 폐기(환각 방지) + 금지 표현(명령조 단정) 필터
 *  - 민감정보 외부 전송 금지: 개인정보·시설 취약정보는 외부 LLM 입력 대상이 아님
 *  - 장애 격리: LLM 비활성/장애 시 결정적(template) 설명으로 대체, 핵심 분석은 독립 동작
 */
const { z } = require('zod');

const ALLOWED_TOOLS = Object.freeze(['explain_metrics']);
const LEVEL_KO = { NORMAL: '정상', CAUTION: '주의', HIGH: '위험', CRITICAL: '매우 위험' };
const STATUS_KO = {
  ANALYZED: '분석 완료', ASSUMED_FULL_CAPACITY: '관객 수 미확인 → 만석 가정(보수적)',
  NEEDS_VERIFICATION: '데이터 무결성 확인 필요', INSUFFICIENT_DATA: '정보 부족',
};
const FORBIDDEN = [/대피\s*명령/, /행사\s*(를|을)?\s*취소(하라|하십시오|합니다)/, /도로\s*통제(하라|합니다)/, /안전합니다/, /위험하지\s*않/];

/** 모델(또는 템플릿)에 전달할 안전한 입력: 숫자·enum 만 */
function toSafeInput(opt) {
  const b = opt.baseline; const i = opt.improved;
  return {
    level_before: b.level, level_after: i.level, status: b.status,
    max_density_before: b.summary.maxDensityP95, max_density_after: i.summary.maxDensityP95,
    exposure_before: b.summary.exposurePersonSecP95, exposure_after: i.summary.exposurePersonSecP95,
    clear_min_before: b.summary.venueClearMinP95, clear_min_after: i.summary.venueClearMinP95,
    all_clear_min: i.summary.allClearMinP95,
    steps: opt.steps.map((s) => ({ kind: s.kind, staff: s.staffNeeded })),
  };
}

const Explanation = z.object({
  headline: z.string().max(200),
  bullets: z.array(z.string().max(300)).max(8),
  disclaimer: z.string().max(300),
}).strict();

function numbersIn(text) { return (String(text).match(/\d+(?:\.\d+)?/g) || []).map(Number); }

/** 출력 검증: 스키마, 금지표현, 입력에 없는 수치(환각) 차단 */
function validateOutput(out, safeInput) {
  const parsed = Explanation.safeParse(out);
  if (!parsed.success) return { ok: false, reason: 'SCHEMA' };
  const allowedNums = new Set(numbersIn(JSON.stringify(safeInput)).concat([1, 2, 3, 4, 5, 2.17, 4.0, 5.0, 95]));
  const text = [parsed.data.headline, ...parsed.data.bullets].join(' ');
  if (FORBIDDEN.some((re) => re.test(text))) return { ok: false, reason: 'FORBIDDEN_PHRASE' };
  for (const n of numbersIn(text)) if (!allowedNums.has(n)) return { ok: false, reason: 'UNGROUNDED_NUMBER' };
  return { ok: true, value: parsed.data };
}

function templateExplain(safe) {
  const bullets = [
    `현재 운영계획의 예측 최대밀도(P95)는 ${safe.max_density_before}인/㎡, 임계밀도(4인/㎡) 노출은 ${safe.exposure_before}인·초입니다.`,
  ];
  if (safe.steps.length) {
    bullets.push(`엔진이 탐색한 조치 ${safe.steps.length}건 적용 시 최대밀도(P95) ${safe.max_density_after}인/㎡, 노출 ${safe.exposure_after}인·초로 산출되었습니다.`);
    bullets.push(`공연장 퇴장 완료시간(P95)은 ${safe.clear_min_before}분 → ${safe.clear_min_after}분입니다.`);
  } else {
    bullets.push('탐색한 후보 조치 중 목적함수를 3% 이상 개선한 조치가 없어 현재 계획을 유지 기준으로 제시합니다.');
  }
  if (safe.all_clear_min - safe.clear_min_after > 20) {
    bullets.push(`외부 이동 완료까지 ${safe.all_clear_min}분이 소요되어 대중교통 처리용량이 해산 시간을 좌우합니다. 관계기관 협조(증편·역사 출입 관리) 검토가 필요합니다.`);
  }
  if (safe.status !== 'ANALYZED') bullets.push(`데이터 상태: ${STATUS_KO[safe.status] || safe.status}. 이 상태에서는 위험도를 낮춰 해석하지 않습니다.`);
  return {
    headline: `위험 등급 ${LEVEL_KO[safe.level_before]} → 개선안 적용 시 ${LEVEL_KO[safe.level_after]} (시뮬레이션 기준)`,
    bullets,
    disclaimer: '본 결과는 사전 검토용 시뮬레이션이며 실제 관측값이 아닙니다. 공식 대피·통제·행사 변경은 권한 있는 담당자의 검토와 승인이 필요합니다.',
  };
}

/**
 * 외부 LLM 호출 인터페이스 (기본 비활성). 프로토타입에서는 네트워크 호출을 구현하지 않고,
 * 활성화 시에도 toSafeInput 결과만 전달하며 validateOutput 통과 시에만 채택한다.
 */
async function explain(opt, { externalLlm = 'off', llmClient = null } = {}) {
  const safe = toSafeInput(opt);
  if (externalLlm === 'on' && llmClient) {
    try {
      const out = await llmClient.call({ tool: 'explain_metrics', input: safe });
      if (!ALLOWED_TOOLS.includes(out?.tool)) throw new Error('tool not allowed');
      const v = validateOutput(out.result, safe);
      if (v.ok) return { source: 'llm', ...v.value };
    } catch { /* 장애 시 템플릿으로 대체 */ }
  }
  return { source: 'template', ...templateExplain(safe) };
}

module.exports = { explain, toSafeInput, validateOutput, templateExplain, ALLOWED_TOOLS };
