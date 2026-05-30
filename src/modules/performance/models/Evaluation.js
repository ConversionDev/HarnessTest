/**
 * src/modules/performance/models/Evaluation.js
 *
 * 성과평가 모델 — _workspace/01_data_schema.md 의 evaluations 테이블 기반.
 *
 * 테이블 구조:
 *   id, employee_id, evaluator_id, period_year, period_type,
 *   kpi_data (JSONB), peer_feedback (JSONB), self_assessment (TEXT),
 *   ai_draft_grade, ai_draft_comment,
 *   final_grade, final_comment, finalized_at,
 *   created_at, updated_at,
 *   UNIQUE(employee_id, period_year, period_type)
 *
 * 본 모듈은 데이터 액세스 계층(repository) 역할을 한다.
 * 실제 SQL 클라이언트는 shared/db (knex) 를 사용한다고 가정한다.
 */

'use strict';

const db = require('../../../shared/db');

const TABLE = 'evaluations';

/**
 * 평가 행 생성 (UPSERT — 동일 employee+period 가 있으면 갱신).
 *
 * @param {object} payload
 * @returns {Promise<EvaluationRow>}
 */
async function create(payload) {
  const row = sanitize(payload);

  const inserted = await db(TABLE)
    .insert(row)
    .onConflict(['employee_id', 'period_year', 'period_type'])
    .merge({
      kpi_data: row.kpi_data,
      peer_feedback: row.peer_feedback,
      self_assessment: row.self_assessment,
      ai_draft_grade: row.ai_draft_grade,
      ai_draft_comment: row.ai_draft_comment,
      updated_at: db.fn.now()
    })
    .returning('*');

  return Array.isArray(inserted) ? inserted[0] : inserted;
}

async function findById(id) {
  return db(TABLE).where({ id }).first();
}

async function findByEmployeePeriod(employeeId, periodYear, periodType) {
  return db(TABLE)
    .where({ employee_id: employeeId, period_year: periodYear, period_type: periodType })
    .first();
}

/**
 * 평가 최종 확정 (담당자 승인 후 호출됨).
 * approval_history 기록은 공통 audit-logger 가 담당.
 */
async function finalize(id, { final_grade, final_comment }) {
  const [row] = await db(TABLE)
    .where({ id })
    .update({
      final_grade,
      final_comment,
      finalized_at: db.fn.now(),
      updated_at: db.fn.now()
    })
    .returning('*');
  return row;
}

/**
 * /pending 목록 응답을 위해 추천 행을 evaluations + employees + departments
 * 와 조인하여 view-model 로 보강한다.
 *
 * @param {Array<{id:number, target_id:number, recommendation_json:object,
 *                confidence_score:number, created_at:string}>} recommendationRows
 */
async function enrichForReview(recommendationRows) {
  const evalIds = recommendationRows.map((r) => r.target_id).filter(Boolean);
  if (!evalIds.length) return [];

  const evaluations = await db(`${TABLE} as ev`)
    .leftJoin('employees as emp', 'emp.id', 'ev.employee_id')
    .leftJoin('departments as dept', 'dept.id', 'emp.department_id')
    .whereIn('ev.id', evalIds)
    .select(
      'ev.id as evaluation_id',
      'ev.period_year',
      'ev.period_type',
      'ev.ai_draft_grade',
      'emp.id as employee_id',
      'emp.name as employee_name',
      'emp.employee_no',
      'dept.id as department_id',
      'dept.name as department_name'
    );

  const evalMap = new Map(evaluations.map((e) => [e.evaluation_id, e]));

  return recommendationRows
    .map((rec) => {
      const ev = evalMap.get(rec.target_id);
      if (!ev) return null;
      const recommendation = rec.recommendation_json?.recommendation || {};
      return {
        recommendationId: rec.id,
        evaluationId: ev.evaluation_id,
        employee: {
          id: ev.employee_id,
          name: ev.employee_name,
          employee_no: ev.employee_no,
          department: { id: ev.department_id, name: ev.department_name }
        },
        period: { year: ev.period_year, type: ev.period_type },
        aiDraft: {
          grade: recommendation.grade,
          draft_comment: recommendation.draft_comment,
          strengths: recommendation.strengths,
          development_areas: recommendation.development_areas
        },
        confidence: Number(rec.confidence_score),
        createdAt: rec.created_at
      };
    })
    .filter(Boolean);
}

/**
 * AI 초안 vs 최종 결정 비교 통계.
 *
 * 산출:
 *   - grade_match_rate: ai_draft_grade == final_grade 비율
 *   - grade_distribution: ai_draft / final 각각의 등급 분포
 *   - two_grade_gap_alerts: AI-최종 등급 차이가 2단계 이상인 건수
 *   - by_department: 부서별 일치율 및 평균 신뢰도
 */
async function computeAiVsFinalStats({ periodYear, periodType, departmentId }) {
  let q = db(`${TABLE} as ev`)
    .leftJoin('employees as emp', 'emp.id', 'ev.employee_id')
    .leftJoin('ai_recommendations as rec', function () {
      this.on('rec.target_id', '=', 'ev.id').andOn(
        db.raw("rec.module_type = 'PERFORMANCE'")
      );
    })
    .where('ev.period_year', periodYear)
    .where('ev.period_type', periodType);

  if (departmentId != null) {
    q = q.where('emp.department_id', departmentId);
  }

  const rows = await q.select(
    'ev.id',
    'ev.ai_draft_grade',
    'ev.final_grade',
    'ev.finalized_at',
    'emp.department_id',
    'rec.confidence_score'
  );

  const gradeIdx = { S: 5, A: 4, B: 3, C: 2, D: 1 };

  let finalized = 0;
  let pending = 0;
  let matchCount = 0;
  let twoGapAlerts = 0;
  let confidenceSum = 0;
  let confidenceCount = 0;

  const distAi = { S: 0, A: 0, B: 0, C: 0, D: 0 };
  const distFinal = { S: 0, A: 0, B: 0, C: 0, D: 0 };

  const byDept = new Map(); // department_id → { total, finalized, match, confSum, confCount }

  for (const r of rows) {
    if (r.confidence_score != null) {
      confidenceSum += Number(r.confidence_score);
      confidenceCount += 1;
    }
    if (r.ai_draft_grade && distAi[r.ai_draft_grade] != null) {
      distAi[r.ai_draft_grade] += 1;
    }
    if (r.final_grade) {
      finalized += 1;
      if (distFinal[r.final_grade] != null) distFinal[r.final_grade] += 1;
      if (r.ai_draft_grade) {
        if (r.ai_draft_grade === r.final_grade) matchCount += 1;
        const gap = Math.abs(
          (gradeIdx[r.ai_draft_grade] || 0) - (gradeIdx[r.final_grade] || 0)
        );
        if (gap >= 2) twoGapAlerts += 1;
      }
    } else {
      pending += 1;
    }

    const dKey = r.department_id || 'UNASSIGNED';
    const dStat = byDept.get(dKey) || {
      department_id: r.department_id,
      total: 0,
      finalized: 0,
      match: 0,
      confSum: 0,
      confCount: 0
    };
    dStat.total += 1;
    if (r.final_grade) {
      dStat.finalized += 1;
      if (r.ai_draft_grade === r.final_grade) dStat.match += 1;
    }
    if (r.confidence_score != null) {
      dStat.confSum += Number(r.confidence_score);
      dStat.confCount += 1;
    }
    byDept.set(dKey, dStat);
  }

  return {
    totalEvaluations: rows.length,
    finalized,
    pending,
    grade_match_rate: finalized > 0 ? Number((matchCount / finalized).toFixed(4)) : null,
    two_grade_gap_alerts: twoGapAlerts,
    avg_confidence:
      confidenceCount > 0 ? Number((confidenceSum / confidenceCount).toFixed(4)) : null,
    grade_distribution: { ai_draft: distAi, final: distFinal },
    by_department: Array.from(byDept.values()).map((d) => ({
      department_id: d.department_id,
      total: d.total,
      finalized: d.finalized,
      grade_match_rate:
        d.finalized > 0 ? Number((d.match / d.finalized).toFixed(4)) : null,
      avg_confidence:
        d.confCount > 0 ? Number((d.confSum / d.confCount).toFixed(4)) : null
    }))
  };
}

// ───────────────────── helpers ─────────────────────

function sanitize(payload) {
  return {
    employee_id: payload.employee_id,
    evaluator_id: payload.evaluator_id,
    period_year: payload.period_year,
    period_type: payload.period_type,
    kpi_data: toJsonb(payload.kpi_data ?? []),
    peer_feedback: toJsonb(payload.peer_feedback ?? []),
    self_assessment: payload.self_assessment ?? null,
    ai_draft_grade: payload.ai_draft_grade ?? null,
    ai_draft_comment: payload.ai_draft_comment ?? null
  };
}

function toJsonb(value) {
  // knex 가 JSONB 컬럼에 자동 직렬화하지 못하는 환경 대비
  if (value == null) return null;
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

module.exports = {
  create,
  findById,
  findByEmployeePeriod,
  finalize,
  enrichForReview,
  computeAiVsFinalStats
};
