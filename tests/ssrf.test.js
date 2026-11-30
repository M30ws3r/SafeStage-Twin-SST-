'use strict';
/** 외부 URL·공공데이터 연동 보안 테스트: 스킴 대소문자 변형·다운그레이드, SSRF, 인코딩 우회, DNS Rebinding */
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAndValidate, resolveSafe, isPrivateIp } = require('../server/security/urlGuard');
const { buildDataGoKrUrl } = require('../server/data/publicData');

test('URL 검증: 허용되는 입력', () => {
  assert.equal(parseAndValidate('https://apis.data.go.kr/B551/x?a=1').hostname, 'apis.data.go.kr');
  // 스킴 대소문자 변형은 https 로 정규화된 뒤에만 통과 (다운그레이드 아님)
  for (const s of ['HTTPS://apis.data.go.kr/x', 'hTtPs://apis.data.go.kr/x', 'https://APIS.DATA.GO.KR/x', 'https://apis.data.go.kr./x']) {
    const u = parseAndValidate(s);
    assert.equal(u.protocol, 'https:');
    assert.equal(u.hostname.replace(/\.$/, ''), 'apis.data.go.kr');
  }
});

test('URL 검증: HTTP·FTP 등 비인가 프로토콜과 대소문자 변형 차단', () => {
  const bad = ['http://apis.data.go.kr/x', 'HTTP://apis.data.go.kr/x', 'hTtP://apis.data.go.kr/x', 'ftp://apis.data.go.kr/x', 'FTP://apis.data.go.kr/x',
    'ftps://apis.data.go.kr/x', 'file:///etc/passwd', 'gopher://apis.data.go.kr/', 'javascript:alert(1)', 'data:text/html,x', 'ws://apis.data.go.kr', 'wss://apis.data.go.kr',
    '//apis.data.go.kr/x', 'https:apis.data.go.kr/x', 'httpss://apis.data.go.kr'];
  for (const s of bad) assert.throws(() => parseAndValidate(s), /URL rejected/, s);
});

test('URL 검증: SSRF (내부망·루프백·메타데이터·IP 리터럴·사용자정보·포트·호스트 혼동)', () => {
  const bad = ['https://127.0.0.1/', 'https://localhost/', 'https://[::1]/', 'https://169.254.169.254/latest/meta-data/', 'https://10.0.0.1/',
    'https://0x7f000001/', 'https://2130706433/', 'https://apis.data.go.kr@evil.example/', 'https://user:pw@apis.data.go.kr/',
    'https://apis.data.go.kr:8443/', 'https://apis.data.go.kr.evil.example/', 'https://evilapis.data.go.kr/', 'https://metadata.google.internal/'];
  for (const s of bad) assert.throws(() => parseAndValidate(s), /URL rejected/, s);
});

test('URL 검증: 이중·비정상 인코딩, 제어문자, 백슬래시 차단', () => {
  const bad = ['https://apis.data.go.kr/%252e%252e/x', 'https://apis.data.go.kr/%2e%2e/admin', 'https://apis.data.go.kr/%2fetc', 'https://apis.data.go.kr/%zz',
    'https://apis.data.go.kr/a%00b', ' https://apis.data.go.kr/', 'https://apis.data.go.kr/\tx', 'https:\\\\apis.data.go.kr\\x', 'https://apis.data.go.kr/\r\nHost: evil'];
  for (const s of bad) assert.throws(() => parseAndValidate(s), /URL rejected/, JSON.stringify(s));
});

test('사설·특수 IP 판정 (IPv4·IPv6·IPv4-mapped)', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '224.0.0.1']) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  for (const ip of ['211.234.10.10', '8.8.8.8', '2001:4860:4860::8888']) assert.equal(isPrivateIp(ip), false, ip);
});

test('DNS Rebinding: 허용 호스트라도 해석 IP 가 내부망이면 차단, 공인 IP 는 고정 반환', async () => {
  const fake = (addrs) => ({ lookup: async () => addrs });
  await assert.rejects(resolveSafe('apis.data.go.kr', fake([{ address: '10.0.0.5', family: 4 }])), /private_address/);
  await assert.rejects(resolveSafe('apis.data.go.kr', fake([{ address: '211.1.1.1', family: 4 }, { address: '127.0.0.1', family: 4 }])), /private_address/);
  const pinned = await resolveSafe('apis.data.go.kr', fake([{ address: '211.1.1.1', family: 4 }]));
  assert.equal(pinned.address, '211.1.1.1');
});

test('리다이렉트 목적지 재검증: http·내부망 Location 은 거부', () => {
  const base = new URL('https://apis.data.go.kr/a');
  for (const loc of ['http://apis.data.go.kr/b', 'https://169.254.169.254/', '//evil.example/x', 'HTTP://apis.data.go.kr/']) {
    assert.throws(() => parseAndValidate(new URL(loc, base).toString()), /URL rejected/, loc);
  }
  assert.ok(parseAndValidate(new URL('/b?x=1', base).toString()));
});

test('공공데이터 URL 생성: https 고정·인증키는 쿼리 인코딩', () => {
  const u = buildDataGoKrUrl('/B551/svc', { pageNo: 1 }, 'k+e/y=');
  assert.ok(u.startsWith('https://apis.data.go.kr/B551/svc?'));
  assert.ok(u.includes('serviceKey=k%2Be%2Fy%3D'));
});
