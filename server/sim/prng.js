'use strict';
/** 재현 가능한 의사난수 (동일 seed → 동일 결과). 분석 결과 재현·감사를 위해 Math.random 사용 금지 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRng(seed) {
  const u = mulberry32(seed);
  return {
    uniform: (a, b) => a + (b - a) * u(),
    normal: (mu, sd) => {
      const u1 = Math.max(u(), 1e-12);
      const u2 = u();
      return mu + sd * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    },
    next: u,
  };
}

module.exports = { makeRng };
