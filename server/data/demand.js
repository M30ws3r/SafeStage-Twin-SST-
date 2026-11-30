'use strict';
/**
 * 행사별 관객 수요 추정 (공공데이터 융합)
 *
 * 입력 우선순위
 *  1) 운영자가 입력한 예상 관객 수 (판매 좌석 기준)
 *  2) 공공데이터 기반 추정: 공연일 공연 전 시간대 입차 대수 × 차량당 탑승인원 ÷ 승용차 분담률
 *     - 데이터: "올림픽공원 차량입출차, 공연, 날씨정보 등 연계 데이터"(오픈API, 15164822)
 *     - 차량당 탑승인원·승용차 분담률은 가정값(ASSUMPTION)으로 명시
 *  3) 둘 다 없으면 시설 수용인원(만석)으로 보수적 가정 → status=ASSUMED_FULL_CAPACITY
 *
 * 원칙: 여러 추정치가 있으면 "큰 값(보수적)"을 채택한다. 데이터 누락으로 위험도를 낮추지 않는다.
 */
const ASSUMPTIONS = Object.freeze({
  personsPerCar: { value: 1.9, note: '가정값: 공연 관람 차량 평균 탑승인원 (실측 보정 필요)' },
  carShare: { value: 0.27, note: '가정값: 승용차 수단분담률 (설문·교통카드 데이터로 보정 필요)' },
});

function estimateDemand({ venue, operatorAttendance, publicSummary, similarDate }) {
  const flags = [];
  const estimates = [];
  if (Number.isInteger(operatorAttendance) && operatorAttendance > 0) {
    estimates.push({ source: 'operator', value: operatorAttendance });
  }
  let carShare = ASSUMPTIONS.carShare.value;
  if (publicSummary && publicSummary.performanceDays?.length) {
    const day = publicSummary.performanceDays.find((d) => d.date === similarDate) || publicSummary.performanceDays[0];
    const est = Math.round((day.carsIn * ASSUMPTIONS.personsPerCar.value) / carShare);
    estimates.push({ source: publicSummary.isSynthetic ? 'public_data_synthetic_sample' : 'public_data', value: Math.min(est, Math.round(venue.capacity * 1.2)), basis: { date: day.date, carsIn: day.carsIn } });
    if (publicSummary.isSynthetic) flags.push('SYNTHETIC_SAMPLE_DATA');
  } else {
    flags.push('PUBLIC_DATA_UNAVAILABLE');
  }
  if (!estimates.length) {
    flags.push('ATTENDANCE_UNKNOWN');
    return { attendance: venue.capacity, attendanceSource: 'assumed_full_capacity', estimates, flags, assumptions: ASSUMPTIONS };
  }
  const chosen = estimates.reduce((a, b) => (b.value > a.value ? b : a));
  return { attendance: chosen.value, attendanceSource: chosen.source, estimates, flags, assumptions: ASSUMPTIONS };
}

module.exports = { estimateDemand, ASSUMPTIONS };
