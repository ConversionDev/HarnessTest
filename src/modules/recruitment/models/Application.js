/**
 * Application 모델
 * 01_data_schema.md 의 `applications` 테이블 기반.
 *
 * 이 모델은 채용 모듈의 지원서 레코드를 다루며,
 * AI 분석 결과(fit_score, status 등)와 동기화된다.
 * 모든 AI 추천 본문은 ai_recommendations 테이블에 별도로 저장되며,
 * applications.fit_score 는 인덱싱·정렬 편의를 위한 사본이다.
 */

'use strict';

/** application_status_enum 과 일치해야 한다. */
const APPLICATION_STATUS = Object.freeze({
  RECEIVED:        'RECEIVED',
  AI_SCREENING:    'AI_SCREENING',
  PENDING_REVIEW:  'PENDING_REVIEW',
  INTERVIEW:       'INTERVIEW',
  OFFER:           'OFFER',
  HIRED:           'HIRED',
  REJECTED:        'REJECTED'
});

class Application {
  /**
   * @param {object} row applications 테이블의 한 행 (DB 컬럼명과 동일)
   */
  constructor(row = {}) {
    this.id              = row.id              ?? null;
    this.candidateName   = row.candidate_name  ?? null;
    this.candidateEmail  = row.candidate_email ?? null;
    this.candidatePhone  = row.candidate_phone ?? null;

    this.jobPostingId    = row.job_posting_id  ?? null;
    this.jobTitle        = row.job_title       ?? null;

    this.resumeText      = row.resume_text     ?? null;
    this.resumeFileUrl   = row.resume_file_url ?? null;
    this.jdSnapshot      = row.jd_snapshot     ?? null;

    this.fitScore        = row.fit_score       ?? null;
    this.status          = row.status          ?? APPLICATION_STATUS.RECEIVED;

    this.createdAt       = row.created_at      ?? null;
    this.updatedAt       = row.updated_at      ?? null;
  }

  /** Express 응답으로 직렬화. resume_text 등 큰 필드는 옵션으로 제외 가능. */
  toJSON({ includeResume = false } = {}) {
    const json = {
      id:               this.id,
      candidate_name:   this.candidateName,
      candidate_email:  this.candidateEmail,
      candidate_phone:  this.candidatePhone,
      job_posting_id:   this.jobPostingId,
      job_title:        this.jobTitle,
      jd_snapshot:      this.jdSnapshot,
      fit_score:        this.fitScore,
      status:           this.status,
      created_at:       this.createdAt,
      updated_at:       this.updatedAt
    };
    if (includeResume) {
      json.resume_text     = this.resumeText;
      json.resume_file_url = this.resumeFileUrl;
    }
    return json;
  }

  /* ---------------------------------------------------------------------- */
  /* DB 접근 정적 메서드                                                     */
  /* ---------------------------------------------------------------------- */

  /**
   * 새 지원서 INSERT.
   * @param {object} db   pg.Pool 호환 클라이언트
   * @param {object} data 지원서 데이터
   * @returns {Promise<Application>}
   */
  static async create(db, data) {
    const sql = `
      INSERT INTO applications (
        candidate_name, candidate_email, candidate_phone,
        job_posting_id, job_title,
        resume_text, resume_file_url, jd_snapshot,
        fit_score, status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      RETURNING *`;
    const params = [
      data.candidate_name,
      data.candidate_email,
      data.candidate_phone ?? null,
      data.job_posting_id,
      data.job_title,
      data.resume_text,
      data.resume_file_url ?? null,
      data.jd_snapshot,
      data.fit_score ?? null,
      data.status ?? APPLICATION_STATUS.RECEIVED
    ];
    const { rows } = await db.query(sql, params);
    return new Application(rows[0]);
  }

  static async findById(db, id) {
    const { rows } = await db.query(
      'SELECT * FROM applications WHERE id = $1',
      [id]
    );
    return rows[0] ? new Application(rows[0]) : null;
  }

  /**
   * fit_score 와 status 를 함께 갱신 (AI 분석 직후 호출).
   */
  static async updateAiResult(db, id, { fitScore, status }) {
    const { rows } = await db.query(
      `UPDATE applications
          SET fit_score = $2,
              status    = COALESCE($3, status)
        WHERE id = $1
        RETURNING *`,
      [id, fitScore, status ?? null]
    );
    return rows[0] ? new Application(rows[0]) : null;
  }

  static async updateStatus(db, id, status) {
    const { rows } = await db.query(
      `UPDATE applications SET status = $2 WHERE id = $1 RETURNING *`,
      [id, status]
    );
    return rows[0] ? new Application(rows[0]) : null;
  }

  /** PENDING_REVIEW 상태인 지원서 목록 (HR 검토 대기열 보조 조회) */
  static async listPendingReview(db, { limit = 50, offset = 0 } = {}) {
    const { rows } = await db.query(
      `SELECT * FROM applications
        WHERE status = $1
        ORDER BY fit_score DESC NULLS LAST, created_at ASC
        LIMIT $2 OFFSET $3`,
      [APPLICATION_STATUS.PENDING_REVIEW, limit, offset]
    );
    return rows.map(r => new Application(r));
  }
}

module.exports = Application;
module.exports.APPLICATION_STATUS = APPLICATION_STATUS;
