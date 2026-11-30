'use strict';
/**
 * 개인정보 필드 암호화 (Application-Level Encryption)
 *
 * - 알고리즘: AES-256-GCM (인증 암호화, 위·변조 시 복호화 실패)
 * - IV: 레코드·필드마다 96bit 난수 (재사용 금지)
 * - AAD: "테이블|컬럼" 을 결합해 암호문을 다른 컬럼/테이블로 옮겨 붙이는 공격 차단
 * - 키 버전: 암호문 앞에 키 ID(v1, v2 ...)를 붙여 키 교체(rotation) 시 구버전 복호화 + 신버전 재암호화 가능
 * - 검색: 이메일 등 동등 검색이 필요한 값은 별도 키의 HMAC-SHA256 블라인드 인덱스로 조회(평문 저장 없음)
 *
 * 키 관리 전략은 docs/SECURITY_ARCHITECTURE.md §5 참고.
 * 운영에서는 DATA_KEYS 를 KMS/Secret Manager 가 주입하며, 본 모듈은 키를 로그·응답에 절대 노출하지 않는다.
 */
const crypto = require('node:crypto');

const ALG = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;
const FORMAT = 'enc1'; // 포맷 버전

class FieldCrypto {
  /**
   * @param {object} opts
   * @param {Map<string, Buffer>} opts.keys  keyId -> 32바이트 키
   * @param {string} opts.activeKeyId
   * @param {Buffer} opts.blindIndexKey 32바이트
   */
  constructor({ keys, activeKeyId, blindIndexKey }) {
    if (!(keys instanceof Map) || !keys.has(activeKeyId)) throw new Error('crypto: active key missing');
    for (const [id, k] of keys) {
      if (!/^v\d{1,4}$/.test(id) || !Buffer.isBuffer(k) || k.length !== 32) throw new Error('crypto: invalid key spec');
    }
    if (!Buffer.isBuffer(blindIndexKey) || blindIndexKey.length !== 32) throw new Error('crypto: invalid blind index key');
    this._keys = keys;
    this._active = activeKeyId;
    this._bidx = blindIndexKey;
    Object.freeze(this);
  }

  static parseKeySpec(spec) {
    const keys = new Map();
    for (const part of String(spec).split(',')) {
      const [id, b64] = part.trim().split(':');
      const buf = Buffer.from(b64 || '', 'base64');
      if (!id || buf.length !== 32) throw new Error('crypto: invalid DATA_KEYS format');
      keys.set(id, buf);
    }
    return keys;
  }

  encrypt(plaintext, context) {
    if (plaintext === null || plaintext === undefined) return null;
    const key = this._keys.get(this._active);
    const iv = crypto.randomBytes(IV_LEN);
    const cipher = crypto.createCipheriv(ALG, key, iv, { authTagLength: TAG_LEN });
    cipher.setAAD(Buffer.from(String(context), 'utf8'));
    const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [FORMAT, this._active, iv.toString('base64'), ct.toString('base64'), tag.toString('base64')].join('.');
  }

  decrypt(token, context) {
    if (token === null || token === undefined) return null;
    const parts = String(token).split('.');
    if (parts.length !== 5 || parts[0] !== FORMAT) throw new Error('crypto: malformed ciphertext');
    const [, keyId, ivB64, ctB64, tagB64] = parts;
    const key = this._keys.get(keyId);
    if (!key) throw new Error('crypto: unknown key id');
    const decipher = crypto.createDecipheriv(ALG, key, Buffer.from(ivB64, 'base64'), { authTagLength: TAG_LEN });
    decipher.setAAD(Buffer.from(String(context), 'utf8'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf8');
  }

  /** 키 교체: 구키 암호문을 활성키로 재암호화 */
  rewrap(token, context) {
    if (!token) return token;
    const keyId = String(token).split('.')[1];
    if (keyId === this._active) return token;
    return this.encrypt(this.decrypt(token, context), context);
  }

  /** 동등 검색용 블라인드 인덱스 (정규화 후 HMAC) */
  blindIndex(value, context) {
    const norm = String(value).normalize('NFKC').trim().toLowerCase();
    return crypto.createHmac('sha256', this._bidx).update(`${context}|${norm}`).digest('base64url');
  }
}

/** 설정으로부터 FieldCrypto 생성. 개발 환경에서 키가 없으면 휘발성 임시키를 사용(재시작 시 복호화 불가) */
function createFieldCrypto(config, logger = console) {
  let keys;
  let blind;
  if (config.DATA_KEYS && config.BLIND_INDEX_KEY) {
    keys = FieldCrypto.parseKeySpec(config.DATA_KEYS);
    blind = Buffer.from(config.BLIND_INDEX_KEY, 'base64');
  } else {
    if (config.isProd) throw new Error('crypto: keys required in production');
    logger.warn('[security] DATA_KEYS/BLIND_INDEX_KEY 미설정 - 개발용 휘발성 임시키 사용 (운영 금지)');
    keys = new Map([[config.DATA_KEY_ACTIVE, crypto.randomBytes(32)]]);
    blind = crypto.randomBytes(32);
  }
  return new FieldCrypto({ keys, activeKeyId: config.DATA_KEY_ACTIVE, blindIndexKey: blind });
}

const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex');

module.exports = { FieldCrypto, createFieldCrypto, sha256Hex };
