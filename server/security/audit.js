'use strict';
/**
 * 해시체인 감사로그
 * hash_n = HMAC(key, prev_hash | at | actor | action | target | detail)
 * 중간 레코드를 수정·삭제하면 이후 체인 검증이 실패한다. (DB 트리거로 UPDATE/DELETE 자체도 차단)
 * detail 에는 개인정보·비밀정보를 넣지 않는다 (ID·코드만).
 */
const crypto = require('node:crypto');

const GENESIS = '0'.repeat(64);

function createAudit(db, key) {
  const k = key ? Buffer.from(key, 'base64') : crypto.randomBytes(32);
  const lastStmt = db.prepare('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1');
  const insStmt = db.prepare(
    'INSERT INTO audit_log (at, actor_id, action, target, detail, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const allStmt = db.prepare('SELECT * FROM audit_log ORDER BY id ASC');

  const mac = (prev, at, actor, action, target, detail) =>
    crypto.createHmac('sha256', k)
      .update([prev, at, actor ?? '', action, target ?? '', detail ?? ''].join('|'))
      .digest('hex');

  function log(actorId, action, target = null, detail = null) {
    const prev = lastStmt.get()?.hash ?? GENESIS;
    const at = Date.now();
    const d = detail === null ? null : JSON.stringify(detail).slice(0, 2000);
    const h = mac(prev, at, actorId, action, target, d);
    insStmt.run(at, actorId ?? null, action, target, d, prev, h);
  }

  function verify() {
    let prev = GENESIS;
    for (const r of allStmt.all()) {
      if (r.prev_hash !== prev) return { ok: false, brokenAt: r.id };
      const h = mac(r.prev_hash, r.at, r.actor_id, r.action, r.target, r.detail);
      if (h !== r.hash) return { ok: false, brokenAt: r.id };
      prev = r.hash;
    }
    return { ok: true };
  }

  return { log, verify };
}

module.exports = { createAudit };
