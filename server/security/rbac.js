'use strict';
/**
 * RBAC (역할 기반 접근제어) - 서버측에서만 판정한다. 클라이언트(웹/Unity)가 보낸 역할 정보는 신뢰하지 않는다.
 * 기능 수준 인가(BFLA 방지)와 객체 수준 인가(BOLA/IDOR 방지)를 분리해 모든 보호 API 에서 독립적으로 수행한다.
 */
const ROLES = Object.freeze(['citizen', 'operator', 'safety_officer', 'admin']);

const PERMISSIONS = Object.freeze({
  'public:read': ['citizen', 'operator', 'safety_officer', 'admin'],
  'event:create': ['operator', 'admin'],
  'event:read_own': ['operator', 'safety_officer', 'admin'],
  'analysis:run': ['operator', 'safety_officer', 'admin'],
  'analysis:read_detail': ['safety_officer', 'admin'],
  'data:review_quarantine': ['safety_officer', 'admin'],
  'audit:read': ['admin'],
  'user:manage': ['admin'],
});

function can(user, permission) {
  const allowed = PERMISSIONS[permission];
  return Boolean(user && allowed && allowed.includes(user.role));
}

/** Express 미들웨어: 기능 수준 인가 */
function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'AUTH_REQUIRED' });
    if (!can(req.user, permission)) {
      req.audit?.(req.user.id, 'authz.denied', permission);
      return res.status(403).json({ error: 'FORBIDDEN' });
    }
    return next();
  };
}

/**
 * 객체 수준 인가: 운영자는 자기 기관(org) 행사만, 안전관리자/관리자는 전체 (감사로그 기록)
 * 존재 여부 노출을 막기 위해 권한 없음도 404 로 응답한다.
 */
function canAccessEvent(user, event) {
  if (!user || !event) return false;
  if (user.role === 'admin' || user.role === 'safety_officer') return true;
  if (user.role === 'operator') return user.org_id !== null && user.org_id === event.org_id;
  return false;
}

module.exports = { ROLES, PERMISSIONS, can, requirePermission, canAccessEvent };
