'use strict';
/**
 * 외부 URL 보안 검증 (SSRF·프로토콜 다운그레이드 방지)
 *
 * 1) 원문 단계: 제어문자/공백/백슬래시/이중·비정상 퍼센트 인코딩 거부
 * 2) WHATWG URL 파싱 → 스킴은 파서가 소문자로 정규화하므로 'HTTPS:', 'hTtPs:' 도 'https:' 로 통일된 뒤 비교
 *    → 'https' 이외(http, ftp, file, gopher, data, javascript ...)는 전부 차단. 대소문자 변형으로 http/ftp 로
 *      다운그레이드되는 경로가 없도록 "정규화 후 정확 일치" 만 허용한다.
 * 3) userinfo(아이디:비번@) 금지, 포트는 443 만 허용, 호스트는 허용목록(정확 일치)만
 * 4) IP 리터럴 호스트 금지 + DNS 해석 결과가 루프백/사설/링크로컬/CGNAT/메타데이터/멀티캐스트이면 차단
 * 5) 해석된 IP 로 고정 연결(DNS Rebinding 방지), 리다이렉트는 자동 추종하지 않고 목적지 재검증
 */
const dns = require('node:dns').promises;
const net = require('node:net');

class UrlRejected extends Error {
  constructor(reason) { super(`URL rejected: ${reason}`); this.code = 'URL_REJECTED'; this.reason = reason; }
}

const DEFAULT_ALLOWED_HOSTS = Object.freeze(['apis.data.go.kr', 'www.data.go.kr', 'api.odcloud.kr']);

function isPrivateIPv4(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) ||            // 링크로컬 + 클라우드 메타데이터(169.254.169.254)
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224                                // 멀티캐스트·예약
  );
}

function isPrivateIPv6(ip) {
  const s = ip.toLowerCase();
  if (s === '::' || s === '::1') return true;
  if (s.startsWith('fe8') || s.startsWith('fe9') || s.startsWith('fea') || s.startsWith('feb')) return true; // link-local
  if (s.startsWith('fc') || s.startsWith('fd')) return true; // ULA
  if (s.startsWith('ff')) return true; // multicast
  if (s.startsWith('fd00:ec2::254')) return true; // AWS IMDS v6
  const m = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); // IPv4-mapped
  if (m) return isPrivateIPv4(m[1]);
  return false;
}

function isPrivateIp(ip) {
  const fam = net.isIP(ip);
  if (fam === 4) return isPrivateIPv4(ip);
  if (fam === 6) return isPrivateIPv6(ip);
  return true;
}

/** 원문 문자열 정적 검증 + 파싱 + 정규화 (네트워크 접근 없음) */
function parseAndValidate(raw, { allowedHosts = DEFAULT_ALLOWED_HOSTS } = {}) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) throw new UrlRejected('length');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000- \u007f\\]/.test(raw)) throw new UrlRejected('control_or_backslash');
  // 퍼센트 인코딩 검증: 형식 오류 / 이중 인코딩(%25xx) / 인코딩된 구분자·점(%2e %2f %5c %40 %3a) 거부
  if (/%(?![0-9A-Fa-f]{2})/.test(raw)) throw new UrlRejected('malformed_encoding');
  if (/%25[0-9A-Fa-f]{2}/i.test(raw)) throw new UrlRejected('double_encoding');
  if (/%(2e|2f|5c|40|3a|00)/i.test(raw.split('?')[0])) throw new UrlRejected('encoded_delimiter');

  let u;
  try { u = new URL(raw); } catch { throw new UrlRejected('parse'); }
  // WHATWG 파서는 스킴을 소문자로 정규화한다. 정규화된 값과 정확히 일치할 때만 허용.
  if (u.protocol !== 'https:') throw new UrlRejected('scheme');
  // 원문도 대소문자 무시로 'https://' 정규 형태인지 이중 확인 (파서 차이·'https:host' 같은 비정규 형태 거부)
  if (raw.slice(0, 8).toLowerCase() !== 'https://') throw new UrlRejected('scheme_raw');
  if (u.username || u.password) throw new UrlRejected('userinfo');
  if (u.port && u.port !== '443') throw new UrlRejected('port');
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (net.isIP(host.replace(/^\[|\]$/g, ''))) throw new UrlRejected('ip_literal');
  if (!allowedHosts.includes(host)) throw new UrlRejected('host_not_allowed');
  u.hash = '';
  return u;
}

/** DNS 해석 후 모든 주소가 공인 IP 인지 확인하고, 연결에 사용할 고정 주소를 반환 */
async function resolveSafe(hostname, resolver = dns) {
  const addrs = await resolver.lookup(hostname, { all: true, verbatim: true });
  if (!addrs.length) throw new UrlRejected('dns_empty');
  for (const a of addrs) if (isPrivateIp(a.address)) throw new UrlRejected('private_address');
  return addrs[0];
}

module.exports = { parseAndValidate, resolveSafe, isPrivateIp, UrlRejected, DEFAULT_ALLOWED_HOSTS };
