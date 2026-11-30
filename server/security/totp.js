'use strict';
/** RFC 6238 TOTP (SHA-1, 30초, 6자리) - 외부 의존성 없이 구현. ±1 스텝 허용. */
const crypto = require('node:crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str).replace(/=+$/, '').toUpperCase();
  let bits = 0; let value = 0; const out = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('totp: invalid base32');
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function hotp(secretB32, counter) {
  const key = base32Decode(secretB32);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const off = h[h.length - 1] & 0xf;
  const code = (h.readUInt32BE(off) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

function generateSecret() { return base32Encode(crypto.randomBytes(20)); }

function verifyTotp(secretB32, token, now = Date.now()) {
  if (!/^\d{6}$/.test(String(token))) return false;
  const step = Math.floor(now / 30000);
  for (const d of [-1, 0, 1]) {
    const expected = Buffer.from(hotp(secretB32, step + d));
    const got = Buffer.from(String(token));
    if (crypto.timingSafeEqual(expected, got)) return true;
  }
  return false;
}

module.exports = { generateSecret, verifyTotp, hotp };
