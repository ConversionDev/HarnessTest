/**
 * ai_recommendations 통합 추천 저장소
 *
 * 4개 AI 모듈(채용·성과·이직·온보딩)이 공유하는 CRUD 라이브러리.
 * 모든 함수는 pg.Pool 호환 클라이언트(`db`)를 첫 인자로 받는다.
 *
 * 책임:
 * - create():      PENDING 으로 신규 추천 저장
 * - findById():    단건 조회
 * - listPending(): 모듈별 PENDING 목록
 * - findLatestForTarget(): 특정 target 의 최신 추천 (subtype 필터 지원)
 * - review():      승인/수정/거부 처리 + approval_history 기록 (트랜잭션)
 *
 * 채용 모듈은 metadata.subtype = 'INTERVIEW_QUESTIONS' 같은 보조 키로
 * 같은 target_id 내에서 여러 추천을 구분한다.
 */

'use strict';

async function create(db, {
  module_type,
  target_id,
  recommendation_json,
  confidence_score,
  metadata = {},
  status = 'PENDING'
}) {
  const sql = `
    INSERT INTO ai_recommendations (
      module_type, target_id, recommendation_json,
      confidence_score, metadata, status
    ) VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6)
    RETURNING *`;
  const params = [
    module_type,
    target_id,
    JSON.stringify(recommendation_json),
    confidence_score,
    JSON.stringify(metadata || {}),
    status
  ];
  const { rows } = await db.query(sql, params);
  return rows[0];
}

async function findById(db, id) {
  const { rows } = await db.query(
    `SELECT * FROM ai_recommendations WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function listPending(db, {
  module_type,
  limit = 20,
  offset = 0,
  min_confidence = null
}) {
  const params = [module_type, limit, offset];
  let extra = '';
  if (min_confidence !== null && min_confidence !== undefined) {
    params.push(min_confidence);
    extra = ` AND confidence_score >= $${params.length}`;
  }
  const sql = `
    SELECT * FROM ai_recommendations
     WHERE module_type = $1
       AND status      = 'PENDING'
       ${extra}
     ORDER BY confidence_score DESC, created_at ASC
     LIMIT $2 OFFSET $3`;
  const { rows } = await db.query(sql, params);
  return rows;
}

/**
 * target_id 의 최신 추천 1건. subtype 으로 보조 추천(INTERVIEW_QUESTIONS 등) 분리.
 * @param {object} opt
 * @param {string} opt.module_type
 * @param {number} opt.target_id
 * @param {string|null} [opt.subtype]  null = subtype 미설정(=일반 스크리닝)
 */
async function findLatestForTarget(db, { module_type, target_id, subtype = null }) {
  const params = [module_type, target_id];
  let subtypeFilter;
  if (subtype === null) {
    subtypeFilter = `AND (metadata->>'subtype' IS NULL)`;
  } else {
    params.push(subtype);
    subtypeFilter = `AND metadata->>'subtype' = $${params.length}`;
  }
  const sql = `
    SELECT * FROM ai_recommendations
     WHERE module_type = $1
       AND target_id   = $2
       ${subtypeFilter}
     ORDER BY created_at DESC
     LIMIT 1`;
  const { rows } = await db.query(sql, params);
  return rows[0] || null;
}

/**
 * 추천 검토 처리.
 *  - ai_recommendations.status / reviewed_by / reviewed_at / review_note 갱신
 *  - approval_history INSERT (원본 스냅샷 포함)
 * 트랜잭션으로 묶는다.
 */
async function review(db, {
  recommendation_id,
  action,            // 'APPROVED' | 'MODIFIED' | 'REJECTED'
  actor_id,
  reason = null,
  modified_content = null
}) {
  if (!['APPROVED', 'MODIFIED', 'REJECTED'].includes(action)) {
    throw new Error(`review: invalid action ${action}`);
  }

  // 트랜잭션 (pg.Pool 의 client checkout 패턴 가정)
  const client = typeof db.connect === 'function' ? await db.connect() : db;
  const useExternalTx = client === db;
  try {
    if (!useExternalTx) await client.query('BEGIN');

    // 현재 상태 잠그며 조회
    const cur = await client.query(
      `SELECT * FROM ai_recommendations WHERE id = $1 FOR UPDATE`,
      [recommendation_id]
    );
    if (cur.rows.length === 0) {
      throw new Error('recommendation_not_found');
    }
    const rec = cur.rows[0];
    if (rec.status !== 'PENDING') {
      const e = new Error('already_reviewed');
      e.code = 'ALREADY_REVIEWED';
      throw e;
    }

    const newStatus = action;  // status enum 과 action enum 이 일치
    const upd = await client.query(
      `UPDATE ai_recommendations
          SET status = $2,
              reviewed_by = $3,
              reviewed_at = now(),
              review_note = $4
        WHERE id = $1
        RETURNING *`,
      [recommendation_id, newStatus, actor_id, reason]
    );

    await client.query(
      `INSERT INTO approval_history (
         recommendation_id, action,
         original_content, modified_content,
         reason, actor_id
       ) VALUES ($1,$2,$3::jsonb,$4::jsonb,$5,$6)`,
      [
        recommendation_id,
        action,
        JSON.stringify(rec.recommendation_json),
        modified_content ? JSON.stringify(modified_content) : null,
        reason,
        actor_id
      ]
    );

    if (!useExternalTx) await client.query('COMMIT');
    return upd.rows[0];
  } catch (err) {
    if (!useExternalTx) {
      try { await client.query('ROLLBACK'); } catch (_e) { /* ignore */ }
    }
    throw err;
  } finally {
    if (!useExternalTx && typeof client.release === 'function') {
      client.release();
    }
  }
}

module.exports = {
  create,
  findById,
  listPending,
  findLatestForTarget,
  review
};
