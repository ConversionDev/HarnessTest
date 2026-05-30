/**
 * src/modules/retention/models/RiskRecord.js
 *
 * 이직 위험 기록 모델 — _workspace/01_data_schema.md §5.3 risk_records 테이블 기반.
 *
 * 테이블 구조 (요약):
 *   id, employee_id,
 *   evaluated_at,
 *   behavior_signals (JSONB),
 *   risk_score (0~1),
 *   risk_level (enum LOW/MEDIUM/HIGH/CRITICAL),
 *   recommended_actions (JSONB),
 *   taken_actions (JSONB),
 *   outcome, outcome_observed_at,
 *   created_at
 *
 * 본 모듈의 위험 레벨은 LOW/MEDIUM/HIGH 만 사용한다 (스킬 명세).
 * 스키마의 CRITICAL 는 운영 정책상 HIGH 와 동일 처리하며, 본 모듈에서는 발생시키지 않는다.
 *
 * 표본 보호 정책: 부서별 통계에서 표본 < 5 인 부서는 비율을 노출하지 않는다.
 */

'use strict';

const db = require('../../../shared/db');

const TABLE = 'risk_records';
const MIN_DEPT_SAMPLE = 5; // 재식별 방지를 위한 최소 표본

/**
 * 위험 기록 생성.
 *
 * @param {object} payload
 * @returns {Promise<RiskRecordRow>}
 */
async function create(payload) {
  const row = {
    employee_id: payload.employee_id,
    evaluated_at: payload.evaluated_at || new Date(),
    behavior_signals: toJsonb(payload.behavior_signals ?? {}),
    risk_score: payload.risk_score,
    risk_level: payload.risk_level,
    recommended_actions: toJsonb(payload.recommended_actions ?? []),
    taken_actions: toJsonb(payload.taken_actions ?? []),
    outcome: payload.outcome ?? null,
    outcome_observed_at: payload.outcome_observed_at ?? null
  };

  const inserted = await db(TABLE).insert(row).returning('*');
  return Array.isArray(inserted) ? inserted[0] : inserted;
}

async function findById(id) {
  return db(TABLE).where({ id }).first();
}

/**
 * 단일 직원의 최신 위험 기록 + 최신 ai_recommendations 연동 정보 반환.
 */
async function findLatestByEmployee(employeeId) {
  const row = await db(`${TABLE} as r`)
    .leftJoin('ai_recommendations as rec', function () {
      this.on('rec.target_id', '=', 'r.employee_id').andOn(
        db.raw("rec.module_type = 'RETENTION'")
      );
    })
    .where('r.employee_id', employeeId)
    .orderBy('r.evaluated_at', 'desc')
    .orderBy('rec.created_at', 'desc')
    .select(
      'r.id',
      'r.evaluated_at',
      'r.risk_score',
      'r.risk_level',
      'r.behavior_signals',
      'r.recommended_actions',
      'r.taken_actions',
      'rec.id as recommendation_id',
      'rec.recommendation_json',
      'rec.confidence_score',
      'rec.status as recommendation_status'
    )
    .first();
  return row || null;
}

/**
 * 직원 위험 히스토리 (최근 N건).
 */
async function findHistoryByEmployee(employeeId, limit = 12) {
  return db(TABLE)
    .where({ employee_id: employeeId })
    .orderBy('evaluated_at', 'desc')
    .limit(limit)
    .select('evaluated_at', 'risk_level', 'risk_score');
}

/**
 * HIGH 위험 직원 목록 (HR 대시보드용).
 *
 * 각 직원의 가장 최근 위험 기록만 노출되도록 LATERAL 조인 형태로 조회한다.
 */
async function listHighRisk({ page = 1, pageSize = 20, filters = {} } = {}) {
  const offset = (page - 1) * pageSize;

  // 직원별 최신 risk_records 를 가져오는 서브쿼리
  const latestPerEmployee = db(TABLE)
    .select('employee_id', db.raw('MAX(evaluated_at) as max_eval'))
    .groupBy('employee_id')
    .as('latest');

  let q = db(`${TABLE} as r`)
    .join(latestPerEmployee, function () {
      this.on('latest.employee_id', '=', 'r.employee_id').andOn(
        'latest.max_eval',
        '=',
        'r.evaluated_at'
      );
    })
    .leftJoin('employees as emp', 'emp.id', 'r.employee_id')
    .leftJoin('departments as d', 'd.id', 'emp.department_id')
    .leftJoin('job_grades as g', 'g.id', 'emp.job_grade_id')
    .leftJoin('ai_recommendations as rec', function () {
      this.on('rec.target_id', '=', 'r.employee_id').andOn(
        db.raw("rec.module_type = 'RETENTION'")
      );
    })
    .where('r.risk_level', 'HIGH')
    .where('emp.status', 'ACTIVE');

  if (filters.departmentId) q = q.where('emp.department_id', filters.departmentId);
  if (filters.minScore != null) q = q.where('r.risk_score', '>=', filters.minScore / 100);

  const rows = await q
    .select(
      'r.id as risk_record_id',
      'r.evaluated_at',
      'r.risk_level',
      'r.risk_score',
      'r.recommended_actions',
      'emp.id as employee_id',
      'emp.name as employee_name',
      'emp.hire_date',
      'd.id as department_id',
      'd.name as department_name',
      'g.code as job_grade_code',
      'rec.id as recommendation_id',
      'rec.status as recommendation_status'
    )
    .orderBy('r.risk_score', 'desc')
    .limit(pageSize)
    .offset(offset);

  const totalRow = await db(`${TABLE} as r`)
    .join(latestPerEmployee, function () {
      this.on('latest.employee_id', '=', 'r.employee_id').andOn(
        'latest.max_eval',
        '=',
        'r.evaluated_at'
      );
    })
    .where('r.risk_level', 'HIGH')
    .count({ cnt: '*' })
    .first();

  const items = rows.map((r) => ({
    riskRecordId: r.risk_record_id,
    recommendationId: r.recommendation_id,
    employee: {
      id: r.employee_id,
      name: r.employee_name,
      department: { id: r.department_id, name: r.department_name },
      job_grade: r.job_grade_code,
      tenure_months: monthsBetween(r.hire_date, new Date())
    },
    risk_level: r.risk_level,
    risk_score: Number(r.risk_score) * 100, // 0~1 → 0~100 환산하여 응답
    primary_risk_factors: r.recommended_actions?.primary_risk_factors || [],
    recommended_actions: r.recommended_actions?.actions || [],
    evaluatedAt: r.evaluated_at,
    status: r.recommendation_status
  }));

  return { items, total: Number(totalRow?.cnt || 0) };
}

/**
 * 부서별 위험 현황 집계.
 *
 * 표본 < MIN_DEPT_SAMPLE 인 부서는 비율 노출 없이 'INSUFFICIENT_SAMPLE' 로 표시.
 * 개별 직원 식별자는 응답에 포함되지 않는다.
 */
async function computeDepartmentReport({ periodDays = 30 } = {}) {
  const since = new Date(Date.now() - periodDays * 86400000);

  // 직원별 최신 위험 기록만 추출
  const latest = await db(TABLE)
    .select(
      'r.employee_id',
      'r.risk_level',
      'r.risk_score',
      'emp.department_id',
      'd.name as department_name'
    )
    .from(
      db.raw(
        `(SELECT DISTINCT ON (employee_id) employee_id, risk_level, risk_score, evaluated_at
           FROM ${TABLE}
           WHERE evaluated_at >= ?
           ORDER BY employee_id, evaluated_at DESC) as r`,
        [since]
      )
    )
    .leftJoin('employees as emp', 'emp.id', 'r.employee_id')
    .leftJoin('departments as d', 'd.id', 'emp.department_id')
    .where('emp.status', 'ACTIVE');

  const totalEmployees = latest.length;
  const distribution = { HIGH: 0, MEDIUM: 0, LOW: 0 };
  let scoreSum = 0;
  const byDept = new Map();

  for (const r of latest) {
    distribution[r.risk_level] = (distribution[r.risk_level] || 0) + 1;
    scoreSum += Number(r.risk_score || 0);

    const key = r.department_id || 'UNASSIGNED';
    if (!byDept.has(key)) {
      byDept.set(key, {
        department_id: r.department_id,
        department_name: r.department_name,
        total: 0,
        HIGH: 0,
        MEDIUM: 0,
        LOW: 0,
        scoreSum: 0
      });
    }
    const d = byDept.get(key);
    d.total += 1;
    d[r.risk_level] = (d[r.risk_level] || 0) + 1;
    d.scoreSum += Number(r.risk_score || 0);
  }

  return {
    overall: {
      eligible_count: totalEmployees,
      distribution,
      avg_score:
        totalEmployees > 0 ? Number(((scoreSum / totalEmployees) * 100).toFixed(2)) : null,
      high_risk_rate:
        totalEmployees > 0 ? Number((distribution.HIGH / totalEmployees).toFixed(4)) : null
    },
    by_department: Array.from(byDept.values()).map((d) => {
      const insufficient = d.total < MIN_DEPT_SAMPLE;
      return {
        department_id: d.department_id,
        department_name: d.department_name,
        total: d.total,
        HIGH: insufficient ? null : d.HIGH,
        MEDIUM: insufficient ? null : d.MEDIUM,
        LOW: insufficient ? null : d.LOW,
        avg_score:
          insufficient || d.total === 0
            ? null
            : Number(((d.scoreSum / d.total) * 100).toFixed(2)),
        high_risk_rate:
          insufficient || d.total === 0 ? null : Number((d.HIGH / d.total).toFixed(4)),
        sample_status: insufficient ? 'INSUFFICIENT_SAMPLE' : 'OK'
      };
    })
  };
}

/**
 * 실제 실행된 액션을 risk_records.taken_actions 에 누적.
 *
 * @param {number} employeeId
 * @param {Array<object>} scheduledActions  workflowService.scheduleRetentionAction 결과 배열
 */
async function appendTakenActions(employeeId, scheduledActions = []) {
  if (!scheduledActions.length) return;
  const latest = await findLatestByEmployee(employeeId);
  if (!latest) return;

  const existing = Array.isArray(latest.taken_actions) ? latest.taken_actions : [];
  const merged = existing.concat(
    scheduledActions.map((a) => ({
      type: a.actionType,
      urgency: a.urgency,
      scheduled_for: a.scheduled_for,
      workflow_id: a.workflowId,
      created_at: new Date().toISOString()
    }))
  );

  await db(TABLE)
    .where({ id: latest.id })
    .update({ taken_actions: toJsonb(merged) });
}

/**
 * 사후 결과(outcome) 업데이트.
 * 채용 모듈 또는 별도 잡이 3-6개월 후 호출하여 RETAINED/RESIGNED 표기.
 */
async function recordOutcome(riskRecordId, outcome) {
  return db(TABLE)
    .where({ id: riskRecordId })
    .update({ outcome, outcome_observed_at: new Date() });
}

// ───────────────────── helpers ─────────────────────

function toJsonb(value) {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function monthsBetween(from, to) {
  if (!from) return 0;
  const a = new Date(from);
  const b = new Date(to);
  return (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
}

module.exports = {
  create,
  findById,
  findLatestByEmployee,
  findHistoryByEmployee,
  listHighRisk,
  computeDepartmentReport,
  appendTakenActions,
  recordOutcome,
  MIN_DEPT_SAMPLE
};
