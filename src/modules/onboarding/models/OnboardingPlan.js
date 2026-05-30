/**
 * OnboardingPlan 모델
 * 01_data_schema.md 의 `onboarding_plans` 테이블 기반.
 *
 * 신입 직원의 개인화 온보딩 커리큘럼을 보관한다.
 * Claude API가 생성한 커리큘럼 본문은 ai_recommendations.recommendation_json 에
 * 동시에 저장되며, 본 테이블의 curriculum 컬럼은 실제 운영용 사본이다.
 *
 * 관련 테이블:
 *   - onboarding_qa_logs : Q&A 챗봇 대화 로그 (감사 및 개선용)
 *   - ai_recommendations : module_type = 'ONBOARDING', target_id = onboarding_plans.id
 */

'use strict';

/** onboarding_status_enum 과 일치해야 한다. */
const ONBOARDING_STATUS = Object.freeze({
  DRAFT:     'DRAFT',
  ACTIVE:    'ACTIVE',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED'
});

class OnboardingPlan {
  /**
   * @param {object} row onboarding_plans 테이블의 한 행 (DB 컬럼명과 동일)
   */
  constructor(row = {}) {
    this.id                  = row.id                   ?? null;
    this.employeeId          = row.employee_id          ?? null;

    this.jobProfile          = row.job_profile          ?? {};
    this.skillAssessment     = row.skill_assessment     ?? {};

    this.curriculum          = row.curriculum           ?? [];

    this.status              = row.status               ?? ONBOARDING_STATUS.DRAFT;
    this.progressPercent     = row.progress_percent     ?? 0;

    this.startDate           = row.start_date           ?? null;
    this.targetEndDate       = row.target_end_date      ?? null;
    this.actualEndDate       = row.actual_end_date      ?? null;

    this.qaInteractionCount  = row.qa_interaction_count ?? 0;

    this.createdAt           = row.created_at           ?? null;
    this.updatedAt           = row.updated_at           ?? null;
  }

  toJSON() {
    return {
      id:                    this.id,
      employee_id:           this.employeeId,
      job_profile:           this.jobProfile,
      skill_assessment:      this.skillAssessment,
      curriculum:            this.curriculum,
      status:                this.status,
      progress_percent:      Number(this.progressPercent),
      start_date:            this.startDate,
      target_end_date:       this.targetEndDate,
      actual_end_date:       this.actualEndDate,
      qa_interaction_count:  this.qaInteractionCount,
      created_at:            this.createdAt,
      updated_at:            this.updatedAt
    };
  }

  /* ---------------------------------------------------------------------- */
  /* DB 접근 정적 메서드                                                     */
  /* ---------------------------------------------------------------------- */

  /**
   * 새 온보딩 계획 INSERT.
   * AI 생성 직후 status = 'DRAFT' 로 저장. HR 승인 후 ACTIVE 로 전환.
   *
   * @param {object} db pg.Pool 호환 클라이언트
   * @param {object} data
   * @param {number} data.employee_id
   * @param {object} data.job_profile      직무 정보, 요구 역량
   * @param {object} data.skill_assessment 신규 입사자 사전 역량 평가
   * @param {Array}  data.curriculum       Claude가 생성한 주차별 모듈 배열
   * @param {Date}   [data.start_date]
   * @param {Date}   [data.target_end_date]
   * @returns {Promise<OnboardingPlan>}
   */
  static async create(db, data) {
    const sql = `
      INSERT INTO onboarding_plans (
        employee_id,
        job_profile,
        skill_assessment,
        curriculum,
        status,
        progress_percent,
        start_date,
        target_end_date
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      RETURNING *`;
    const params = [
      data.employee_id,
      JSON.stringify(data.job_profile      ?? {}),
      JSON.stringify(data.skill_assessment ?? {}),
      JSON.stringify(data.curriculum       ?? []),
      data.status            ?? ONBOARDING_STATUS.DRAFT,
      data.progress_percent  ?? 0,
      data.start_date        ?? null,
      data.target_end_date   ?? null
    ];
    const { rows } = await db.query(sql, params);
    return new OnboardingPlan(rows[0]);
  }

  static async findById(db, id) {
    const { rows } = await db.query(
      'SELECT * FROM onboarding_plans WHERE id = $1',
      [id]
    );
    return rows[0] ? new OnboardingPlan(rows[0]) : null;
  }

  /** 한 직원의 가장 최신 활성/초안 계획을 조회 (보통 1건). */
  static async findActiveByEmployee(db, employeeId) {
    const { rows } = await db.query(
      `SELECT * FROM onboarding_plans
        WHERE employee_id = $1
          AND status IN ('DRAFT','ACTIVE')
        ORDER BY created_at DESC
        LIMIT 1`,
      [employeeId]
    );
    return rows[0] ? new OnboardingPlan(rows[0]) : null;
  }

  /**
   * 진도 갱신 (0~100). 100 도달 시 status=COMPLETED 및 actual_end_date 설정.
   */
  static async updateProgress(db, id, progressPercent) {
    const completed = progressPercent >= 100;
    const { rows } = await db.query(
      `UPDATE onboarding_plans
          SET progress_percent = $2,
              status           = CASE WHEN $3 THEN 'COMPLETED'::onboarding_status_enum ELSE status END,
              actual_end_date  = CASE WHEN $3 THEN CURRENT_DATE        ELSE actual_end_date END
        WHERE id = $1
        RETURNING *`,
      [id, progressPercent, completed]
    );
    return rows[0] ? new OnboardingPlan(rows[0]) : null;
  }

  /** Q&A 횟수 증가 (챗봇 호출 시). */
  static async incrementQaCount(db, id) {
    const { rows } = await db.query(
      `UPDATE onboarding_plans
          SET qa_interaction_count = qa_interaction_count + 1
        WHERE id = $1
        RETURNING qa_interaction_count`,
      [id]
    );
    return rows[0]?.qa_interaction_count ?? null;
  }

  static async updateStatus(db, id, status) {
    const { rows } = await db.query(
      `UPDATE onboarding_plans
          SET status = $2
        WHERE id = $1
        RETURNING *`,
      [id, status]
    );
    return rows[0] ? new OnboardingPlan(rows[0]) : null;
  }

  /**
   * 예상 진도 대비 현재 진도를 비교하여 지연 여부 판정.
   * 진도 추적 / 알림 로직에서 사용.
   *
   * @returns {{ expected: number, actual: number, delayedBy: number, isDelayed: boolean }}
   */
  computeDelay({ thresholdRatio = 0.2 } = {}) {
    if (!this.startDate || !this.targetEndDate) {
      return { expected: 0, actual: Number(this.progressPercent), delayedBy: 0, isDelayed: false };
    }
    const start  = new Date(this.startDate).getTime();
    const end    = new Date(this.targetEndDate).getTime();
    const now    = Date.now();
    const total  = Math.max(end - start, 1);
    const elapsed = Math.min(Math.max(now - start, 0), total);
    const expected = (elapsed / total) * 100;
    const actual   = Number(this.progressPercent);
    const delayedBy = expected - actual;
    return {
      expected:  Math.round(expected * 100) / 100,
      actual,
      delayedBy: Math.round(delayedBy * 100) / 100,
      isDelayed: delayedBy >= thresholdRatio * 100
    };
  }
}

module.exports = OnboardingPlan;
module.exports.ONBOARDING_STATUS = ONBOARDING_STATUS;
