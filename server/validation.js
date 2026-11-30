'use strict';
/**
 * 서버측 입력 검증·정제 (모든 외부 입력은 서버에서 검증한다. 프런트엔드·Unity 검증은 보조 수단일 뿐)
 * - 검증: zod (.strict() 로 정의되지 않은 필드 거부 → Mass Assignment 차단)
 * - 정제: validator (제어문자 제거·공백 정리) + NFKC 정규화 + 꺾쇠 제거(심층 방어)
 *   ※ XSS 의 1차 방어는 출력 시점 인코딩(클라이언트는 textContent 만 사용, innerHTML 금지)과 CSP 이다.
 * - 쿼리 파라미터 중복(HTTP Parameter Pollution)은 배열이 되므로 문자열 스키마에서 자동 거부된다.
 */
const { z } = require('zod');
const validator = require('validator');

/** 자유 텍스트 정제: NFKC → 제어문자 제거 → 꺾쇠·백틱 제거 → 공백 정리 */
function cleanText(s) {
  let v = String(s).normalize('NFKC');
  v = validator.stripLow(v, false);
  v = validator.blacklist(v, '<>`');
  v = v.replace(/\s+/g, ' ');
  return validator.trim(v);
}

const SafeText = (min, max) =>
  z.string().max(max * 4).transform(cleanText).pipe(z.string().min(min).max(max));

const Email = z.string().max(254).transform((s) => s.normalize('NFKC').trim().toLowerCase())
  .refine((s) => validator.isEmail(s, { allow_utf8_local_part: false }), { message: 'invalid email' });

const Password = z.string().min(1).max(200); // 정책(12~72바이트)은 auth 모듈에서 별도 검사

const LoginBody = z.object({
  email: Email,
  password: Password,
  otp: z.string().regex(/^\d{6}$/).optional(),
}).strict();

const Id = z.coerce.number().int().positive().max(2 ** 31 - 1);
const IdParam = z.object({ id: Id }).strict();
const IdAidParam = z.object({ id: Id, aid: Id }).strict();
const VenueParam = z.object({ venueId: z.enum(['kspo-dome']) }).strict();

const IsoLocal = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}:00+09:00`)));

/** 운영계획(plan) 스키마는 공연장 정의(게이트 목록·최대폭)에 맞춰 동적으로 생성 */
function planSchema(venue) {
  const gateIds = venue.gates.map((g) => g.id);
  const sourceIds = venue.nodes.filter((n) => n.kind === 'source').map((n) => n.id);
  const GateId = z.enum(gateIds);
  const SourceId = z.enum(sourceIds);
  const gateEntry = z.object({
    open: z.boolean().optional(),
    widthM: z.number().min(1).max(20).optional(),
  }).strict();
  return z.object({
    gates: z.record(GateId, gateEntry).optional(),
    sectionGate: z.record(SourceId, GateId).optional(),
    release: z.object({
      waves: z.array(z.object({
        sections: z.array(SourceId).min(1).max(sourceIds.length),
        offsetMin: z.number().min(0).max(30),
      }).strict()).max(4),
    }).strict().optional(),
  }).strict().superRefine((p, ctx) => {
    for (const [gid, g] of Object.entries(p.gates || {})) {
      const def = venue.gates.find((x) => x.id === gid);
      if (g.widthM && g.widthM > def.maxWidth) ctx.addIssue({ code: 'custom', path: ['gates', gid, 'widthM'], message: 'exceeds facility max width' });
    }
    const anyOpen = venue.gates.some((g) => (p.gates?.[g.id]?.open ?? g.defaultOpen));
    if (!anyOpen) ctx.addIssue({ code: 'custom', path: ['gates'], message: 'at least one gate must be open' });
  });
}

function eventBody(venue) {
  return z.object({
    venueId: z.literal(venue.id),
    title: SafeText(2, 120),
    startsAt: IsoLocal,
    endsAt: IsoLocal,
    // 운영자가 확인한 판매 좌석 수(없으면 null → 공공데이터 추정 또는 만석 가정)
    expectedAttendance: z.number().int().min(1).max(Math.round(venue.capacity * 1.2)).nullable(),
    plan: planSchema(venue),
  }).strict().refine((b) => Date.parse(`${b.endsAt}:00+09:00`) > Date.parse(`${b.startsAt}:00+09:00`), { message: 'endsAt must be after startsAt', path: ['endsAt'] });
}

/** 공통 파서: 실패 시 필드 경로만 알려주고 입력값은 되돌려주지 않는다 */
function parseOr400(schema, data) {
  const r = schema.safeParse(data);
  if (r.success) return { ok: true, value: r.data };
  return { ok: false, fields: [...new Set(r.error.issues.map((i) => i.path.join('.') || '(root)'))].slice(0, 10) };
}

module.exports = { cleanText, LoginBody, IdParam, IdAidParam, VenueParam, eventBody, planSchema, parseOr400 };
