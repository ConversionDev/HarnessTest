/**
 * src/modules/performance/services/scoreNormalizer.js
 *
 * 부서·직급 간 KPI 난이도 차이 정규화 서비스.
 *
 * 배경:
 *   부서마다 KPI 측정 방식과 목표 난이도가 다르다. 어떤 부서는 평균 달성률이 110%,
 *   어떤 부서는 90% 인데 단순 raw 달성률만 비교하면 직원이 속한 부서의 운에 따라
 *   등급이 좌우된다. 이를 보정하기 위해 직원의 raw 달성률을 부서·직급의 모집단
 *   평균에 대해 상대화한다.
 *
 * 알고리즘:
 *   1) 같은 부서 + 같은 직급 표본의 평균 달성률(deptGradeAvg) 을 계산
 *   2) 전사 평균 달성률(companyAvg) 을 계산
 *   3) normalized = raw * (companyAvg / deptGradeAvg)
 *      → 평균이 높은 부서에 속한 직원은 raw 가 낮아지고, 낮은 부서는 raw 가 높아짐
 *   4) 표본 수가 너무 작으면 (< MIN_SAMPLE) 부서 평균만으로 보정 (fallback)
 *   5) 그래도 표본 부족이면 raw 그대로 반환 + low_confidence 플래그
 *
 * Claude 프롬프트는 normalized_score 기반 등급 매핑 기준을 따른다 (evaluationDrafter 참조).
 */

'use strict';

const db = require('../../../shared/db');

const MIN_SAMPLE = 5;   // 정규화에 필요한 최소 표본 수

/**
 * 부서·직급 보정 점수 계산.
 *
 * @param {object} params
 * @param {number} params.employeeId
 * @param {number} params.rawAchievement   raw KPI 가중평균 (0~1.5)
 * @param {number} params.departmentId
 * @param {number} params.jobGradeId
 * @returns {Promise<{
 *   raw: number,
 *   normalized: number,
 *   dept_grade_avg: number|null,
 *   company_avg: number|null,
 *   sample_size: number,
 *   method: 'DEPT_GRADE'|'DEPT_ONLY'|'RAW_FALLBACK',
 *   low_confidence: boolean
 * }>}
 */
async function normalize({ employeeId, rawAchievement, departmentId, jobGradeId }) {
  if (rawAchievement == null) {
    return {
      raw: null,
      normalized: null,
      dept_grade_avg: null,
      company_avg: null,
      sample_size: 0,
      method: 'RAW_FALLBACK',
      low_confidence: true
    };
  }

  // 1) 부서 + 직급 평균
  const deptGradeStats = await getStats({
    departmentId,
    jobGradeId,
    excludeEmployeeId: employeeId
  });

  // 2) 부서 평균 (fallback)
  const deptStats =
    deptGradeStats.sample_size >= MIN_SAMPLE
      ? null
      : await getStats({ departmentId, excludeEmployeeId: employeeId });

  // 3) 전사 평균
  const companyStats = await getStats({ excludeEmployeeId: employeeId });

  let normalized;
  let method;
  let denom;
  let sampleSize;

  if (deptGradeStats.sample_size >= MIN_SAMPLE) {
    denom = deptGradeStats.avg || 1;
    method = 'DEPT_GRADE';
    sampleSize = deptGradeStats.sample_size;
  } else if (deptStats && deptStats.sample_size >= MIN_SAMPLE) {
    denom = deptStats.avg || 1;
    method = 'DEPT_ONLY';
    sampleSize = deptStats.sample_size;
  } else {
    // 표본 부족 — raw 그대로 반환
    return {
      raw: Number(rawAchievement),
      normalized: Number(rawAchievement),
      dept_grade_avg: deptGradeStats.avg || null,
      company_avg: companyStats.avg || null,
      sample_size: deptGradeStats.sample_size,
      method: 'RAW_FALLBACK',
      low_confidence: true
    };
  }

  const companyAvg = companyStats.avg || 1;
  const normalizedScore = Number(((rawAchievement * companyAvg) / denom).toFixed(4));

  return {
    raw: Number(rawAchievement),
    normalized: normalizedScore,
    dept_grade_avg: deptGradeStats.avg,
    company_avg: companyAvg,
    sample_size: sampleSize,
    method,
    low_confidence: sampleSize < MIN_SAMPLE * 2  // 권장 표본의 2배 미만이면 주의
  };
}

/**
 * 모집단 평균 KPI 달성률 통계.
 *
 * @param {object} params
 * @param {number} [params.departmentId]
 * @param {number} [params.jobGradeId]
 * @param {number} [params.excludeEmployeeId]
 * @returns {Promise<{ avg: number|null, sample_size: number }>}
 */
async function getStats({ departmentId, jobGradeId, excludeEmployeeId } = {}) {
  let query = db('kpi_records as k')
    .join('employees as e', 'e.id', 'k.employee_id')
    .avg({ avg: 'k.achievement_rate' })
    .countDistinct({ sample_size: 'k.employee_id' });

  if (departmentId != null) query = query.where('e.department_id', departmentId);
  if (jobGradeId != null) query = query.where('e.job_grade_id', jobGradeId);
  if (excludeEmployeeId != null) query = query.whereNot('k.employee_id', excludeEmployeeId);

  const row = await query.first().catch(() => null);
  return {
    avg: row?.avg != null ? Number(row.avg) : null,
    sample_size: row?.sample_size != null ? Number(row.sample_size) : 0
  };
}

module.exports = {
  normalize,
  _internal: { getStats, MIN_SAMPLE }
};
