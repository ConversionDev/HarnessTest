/**
 * src/modules/performance/services/dataAggregator.js
 *
 * 성과 데이터 집계 서비스.
 *
 * KPI 달성률, 프로젝트 기여도, 동료 피드백, 자기평가, 출결, 이전 등급을 모아
 * Claude 평가 초안 생성에 필요한 단일 페이로드로 반환한다.
 *
 * 이직예측 모듈(ai-retention-dev)이 동일한 kpi_records 테이블을 소비하므로
 * 여기서 다루는 데이터 스키마는 02_performance_spec.md 에 명시한 계약을 따른다.
 *
 *   kpi_records (employee_id, period_year, period_type, goal_id, target,
 *                actual, achievement_rate, weight, recorded_at)
 *
 * 외부 의존성은 db (knex 또는 pg) 인스턴스이며 monorepo 의 shared/db 에서 주입된다.
 */

'use strict';

const db = require('../../../shared/db');

/**
 * 성과 데이터 집계 메인 함수.
 *
 * @param {number} employeeId
 * @param {string} periodStart  YYYY-MM-DD
 * @param {string} periodEnd    YYYY-MM-DD
 * @returns {Promise<AggregatedPerformance>}
 *
 * AggregatedPerformance 구조:
 *   {
 *     employee_meta: { id, name, department_id, job_grade_id, hire_date },
 *     kpi_achievement: {
 *       records: [{ goal_id, target, actual, achievement_rate, weight }],
 *       overall_rate: number,      // 가중평균 달성률 (0~150)
 *       count: number
 *     },
 *     project_contributions: [{ project_id, role, contribution_pct, completed }],
 *     peer_feedback: [{ reviewer_role, anonymized_id, text, submitted_at }],
 *     self_evaluation: string|null,
 *     attendance_rate: number,     // 0~1
 *     previous_grade: 'S'|'A'|'B'|'C'|'D'|null,
 *     previous_kpi: { overall_rate, period_year, period_type }|null
 *   }
 */
async function aggregatePerformanceData(employeeId, periodStart, periodEnd) {
  const [
    employee_meta,
    kpi_achievement,
    project_contributions,
    peer_feedback,
    self_evaluation,
    attendance_rate,
    previous_grade,
    previous_kpi
  ] = await Promise.all([
    getEmployeeMeta(employeeId),
    calcKpiAchievement(employeeId, periodStart, periodEnd),
    getProjectContributions(employeeId, periodStart, periodEnd),
    getPeerFeedback(employeeId, periodStart, periodEnd),
    getSelfEvaluation(employeeId, periodStart, periodEnd),
    getAttendanceRate(employeeId, periodStart, periodEnd),
    getPreviousGrade(employeeId),
    getPreviousKpi(employeeId)
  ]);

  return {
    employee_meta,
    kpi_achievement,
    project_contributions,
    peer_feedback,
    self_evaluation,
    attendance_rate,
    previous_grade,
    previous_kpi
  };
}

// ───────────────────── 직원 메타 ─────────────────────

async function getEmployeeMeta(employeeId) {
  const row = await db('employees')
    .select('id', 'name', 'department_id', 'job_grade_id', 'hire_date', 'status')
    .where({ id: employeeId })
    .first();

  if (!row) {
    throw new Error(`Employee not found: ${employeeId}`);
  }
  return row;
}

// ───────────────────── KPI 달성률 ─────────────────────
//
// kpi_records 테이블 스키마 (성과/이직예측 모듈 공동 사용):
//   - id              BIGSERIAL PK
//   - employee_id     BIGINT REFERENCES employees(id)
//   - period_year     INT
//   - period_type     evaluation_period_enum
//   - goal_id         VARCHAR    -- 사내 OKR/KPI 식별자
//   - target          NUMERIC    -- 목표치
//   - actual          NUMERIC    -- 실적
//   - achievement_rate NUMERIC   -- actual / target (0~1.5)
//   - weight          NUMERIC    -- 가중치 (0~1)
//   - recorded_at     TIMESTAMPTZ
//
// 이직예측 모듈은 employee_id + recorded_at 으로 최근 N기간 트렌드 조회.

async function calcKpiAchievement(employeeId, periodStart, periodEnd) {
  const rows = await db('kpi_records')
    .select('goal_id', 'target', 'actual', 'achievement_rate', 'weight', 'period_year', 'period_type')
    .where('employee_id', employeeId)
    .whereBetween('recorded_at', [periodStart, periodEnd]);

  if (!rows.length) {
    return { records: [], overall_rate: null, count: 0 };
  }

  const totalWeight = rows.reduce((s, r) => s + Number(r.weight || 0), 0) || 1;
  const weightedSum = rows.reduce(
    (s, r) => s + Number(r.achievement_rate || 0) * Number(r.weight || 0),
    0
  );
  const overall_rate = Number((weightedSum / totalWeight).toFixed(4));

  return {
    records: rows.map((r) => ({
      goal_id: r.goal_id,
      target: Number(r.target),
      actual: Number(r.actual),
      achievement_rate: Number(r.achievement_rate),
      weight: Number(r.weight)
    })),
    overall_rate,
    count: rows.length
  };
}

// ───────────────────── 프로젝트 기여도 ─────────────────────

async function getProjectContributions(employeeId, periodStart, periodEnd) {
  // project_members + projects 조인 (기존 프로젝트 관리 모듈 가정)
  return db('project_members as pm')
    .join('projects as p', 'p.id', 'pm.project_id')
    .select(
      'pm.project_id',
      'p.name as project_name',
      'pm.role',
      'pm.contribution_pct',
      'p.status as project_status'
    )
    .where('pm.employee_id', employeeId)
    .where(function () {
      this.whereBetween('p.start_date', [periodStart, periodEnd])
        .orWhereBetween('p.end_date', [periodStart, periodEnd]);
    })
    .catch(() => []);
}

// ───────────────────── 동료 피드백 ─────────────────────
//
// peer_feedback 테이블: 익명화된 reviewer_id 만 노출.
// 특정 동료 편중을 방지하기 위해 reviewer_role(상사/동료/부하)만 메타로 전달.

async function getPeerFeedback(employeeId, periodStart, periodEnd) {
  return db('peer_feedback')
    .select('reviewer_role', 'anonymized_id', 'text', 'submitted_at')
    .where('target_employee_id', employeeId)
    .whereBetween('submitted_at', [periodStart, periodEnd])
    .catch(() => []);
}

// ───────────────────── 자기평가 ─────────────────────

async function getSelfEvaluation(employeeId, periodStart, periodEnd) {
  const row = await db('self_evaluations')
    .select('text')
    .where('employee_id', employeeId)
    .whereBetween('submitted_at', [periodStart, periodEnd])
    .orderBy('submitted_at', 'desc')
    .first()
    .catch(() => null);
  return row?.text || null;
}

// ───────────────────── 출결 ─────────────────────

async function getAttendanceRate(employeeId, periodStart, periodEnd) {
  const row = await db('attendance_records')
    .where('employee_id', employeeId)
    .whereBetween('work_date', [periodStart, periodEnd])
    .select(
      db.raw('COUNT(*) FILTER (WHERE status = ?) as present_days', ['PRESENT']),
      db.raw('COUNT(*) as total_days')
    )
    .first()
    .catch(() => null);

  if (!row || !Number(row.total_days)) return null;
  return Number((Number(row.present_days) / Number(row.total_days)).toFixed(4));
}

// ───────────────────── 이전 평가 등급/KPI ─────────────────────

async function getPreviousGrade(employeeId) {
  const row = await db('evaluations')
    .select('final_grade', 'period_year', 'period_type')
    .where('employee_id', employeeId)
    .whereNotNull('final_grade')
    .orderBy('period_year', 'desc')
    .orderBy('finalized_at', 'desc')
    .first()
    .catch(() => null);
  return row?.final_grade || null;
}

async function getPreviousKpi(employeeId) {
  const row = await db('kpi_records')
    .select('period_year', 'period_type')
    .avg({ overall_rate: 'achievement_rate' })
    .where('employee_id', employeeId)
    .groupBy('period_year', 'period_type')
    .orderBy('period_year', 'desc')
    .first()
    .catch(() => null);
  return row || null;
}

// ───────────────────── 트렌드 조회 (이직예측 모듈 공용 헬퍼) ─────────────────────

/**
 * 최근 N기간 KPI 트렌드 조회 — 이직예측 모듈(ai-retention-dev)이 호출.
 *
 * @param {number} employeeId
 * @param {number} periodsBack  최근 N기간 (예: 4 → 최근 4분기/반기)
 * @returns {Promise<Array<{period_year, period_type, overall_rate, count}>>}
 *
 * 이직예측의 risk_records.behavior_signals 에 "성과 하락 추세" 시그널을
 * 산정할 때 사용된다. 02_performance_spec.md 의 데이터 계약 참조.
 */
async function getKpiTrend(employeeId, periodsBack = 4) {
  return db('kpi_records')
    .select('period_year', 'period_type')
    .avg({ overall_rate: 'achievement_rate' })
    .count({ count: '*' })
    .where('employee_id', employeeId)
    .groupBy('period_year', 'period_type')
    .orderBy('period_year', 'desc')
    .limit(periodsBack);
}

module.exports = {
  aggregatePerformanceData,
  // 외부 모듈(이직예측 등)에 공개되는 헬퍼
  getKpiTrend,
  // 내부 헬퍼 — 테스트 노출용
  _internal: {
    calcKpiAchievement,
    getPeerFeedback,
    getPreviousGrade,
    getPreviousKpi
  }
};
