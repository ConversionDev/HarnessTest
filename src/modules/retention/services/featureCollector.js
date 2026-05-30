/**
 * src/modules/retention/services/featureCollector.js
 *
 * 이직 위험 신호(Feature) 수집 서비스.
 *
 * 이 서비스는 단일 직원에 대해 위험도 평가에 사용할 모든 행동 시그널을 수집한다.
 * 수집된 피처 객체는 services/riskAssessor.js 에 전달되어 Claude API 가 해석한다.
 *
 * [데이터 소스 - 모듈간 계약]
 *   - performance 모듈의 getKpiTrend(employeeId, N) 헬퍼 사용 (02_performance_spec.md §3.2)
 *   - employees, departments, job_grades (공통 마스터)
 *   - attendance_records  (지각/조퇴 빈도)
 *   - onboarding_plans    (온보딩 완료율, 신입에 한정)
 *   - peer_feedback       (협업 피드백 변화)
 *   - employee_events     (경고, 팀 변경, 상관 변경)
 *   - market_compensation_view (직급별 시장 평균 - 외부 임금 데이터 적재 테이블)
 *
 * [편향성/프라이버시 원칙]
 *   - 보호 특성(성별, 나이, 결혼 여부, 출신지 등)은 피처에 포함하지 않는다.
 *   - 식별 가능한 본인 이름·이메일도 Claude 호출 입력에 포함하지 않는다.
 *   - tenure(근속) 은 행동 시그널의 맥락 변수로만 사용한다.
 *
 * [신입 제외]
 *   - 입사 < 3개월 직원은 본 함수가 { eligible: false, reason: 'INSUFFICIENT_TENURE' } 를 반환한다.
 *     호출자(jobs/dailyRiskJob.js 등) 가 이를 보고 Claude 호출을 건너뛴다.
 */

'use strict';

const db = require('../../../shared/db');

// 성과 모듈의 공개 헬퍼를 직접 호출한다 (02_performance_spec.md §7 의 데이터 계약).
const performanceAggregator = require('../../performance/services/dataAggregator');

const MIN_TENURE_MONTHS = 3;
const PERF_TREND_PERIODS = 4; // 최근 4기간(반기/분기) 의 성과 추세

/**
 * 단일 직원의 위험 시그널 피처를 수집한다.
 *
 * @param {number} employeeId
 * @returns {Promise<FeatureBundle>}
 *
 * FeatureBundle 구조:
 * {
 *   eligible: boolean,
 *   reason?: 'INSUFFICIENT_TENURE' | 'EMPLOYEE_NOT_ACTIVE',
 *   employee_meta: {
 *     id, department_id, job_grade_id, tenure_months
 *     // 이름·이메일·생년월일·성별 등은 절대 포함하지 않음 (프라이버시·편향성 보호)
 *   },
 *   features: {
 *     performance_trend: {
 *       series: [{ period_year, period_type, overall_rate, count }],
 *       declining: boolean,             // 직전 2기간 평균 < 더 이전 2기간 평균 × 0.85
 *       latest_overall_rate: number|null
 *     },
 *     tenure_months: number,
 *     time_since_promotion_months: number|null,   // 마지막 직급 상승 이후 경과 월수
 *     compensation_vs_market: number|null,        // 동일 직급 시장 평균 대비 % (1.0 = 시장 수준)
 *     attendance_pattern_30d: {
 *       late_count: number,
 *       early_leave_count: number,
 *       absence_count: number,
 *       late_trend: 'INCREASING' | 'STABLE' | 'DECREASING'
 *     },
 *     onboarding_completion_rate: number|null,    // 입사 1년 미만일 때만 채워짐 (0~1)
 *     peer_feedback_change: {
 *       recent_3m_count: number,
 *       prior_3m_count: number,
 *       collaboration_mention_drop: boolean
 *     },
 *     recent_events: [{ type, occurred_at, note }],  // 경고/팀변경/상관변경
 *     internal_post_view_count_30d: number|null
 *   }
 * }
 */
async function collectFeatures(employeeId) {
  const meta = await getEmployeeMeta(employeeId);
  if (!meta) {
    throw new Error(`Employee not found: ${employeeId}`);
  }

  if (meta.status !== 'ACTIVE' && meta.status !== 'ONBOARDING') {
    return {
      eligible: false,
      reason: 'EMPLOYEE_NOT_ACTIVE',
      employee_meta: minimalMeta(meta)
    };
  }

  const tenureMonths = monthsBetween(meta.hire_date, new Date());
  if (tenureMonths < MIN_TENURE_MONTHS) {
    return {
      eligible: false,
      reason: 'INSUFFICIENT_TENURE',
      employee_meta: { ...minimalMeta(meta), tenure_months: tenureMonths }
    };
  }

  // 모든 피처를 병렬 수집
  const [
    performanceTrend,
    timeSincePromotion,
    compensationVsMarket,
    attendancePattern,
    onboardingCompletion,
    peerFeedbackChange,
    recentEvents,
    internalPostViews
  ] = await Promise.all([
    collectPerformanceTrend(employeeId),
    collectTimeSincePromotion(employeeId),
    collectCompensationVsMarket(employeeId, meta.job_grade_id),
    collectAttendancePattern(employeeId, 30),
    collectOnboardingCompletion(employeeId, tenureMonths),
    collectPeerFeedbackChange(employeeId),
    collectRecentEvents(employeeId, 180),
    collectInternalPostViews(employeeId, 30)
  ]);

  return {
    eligible: true,
    employee_meta: {
      id: meta.id,
      department_id: meta.department_id,
      job_grade_id: meta.job_grade_id,
      tenure_months: tenureMonths
      // 의도적으로 이름·이메일·성별·나이 제외 (보호 특성)
    },
    features: {
      performance_trend: performanceTrend,
      tenure_months: tenureMonths,
      time_since_promotion_months: timeSincePromotion,
      compensation_vs_market: compensationVsMarket,
      attendance_pattern_30d: attendancePattern,
      onboarding_completion_rate: onboardingCompletion,
      peer_feedback_change: peerFeedbackChange,
      recent_events: recentEvents,
      internal_post_view_count_30d: internalPostViews
    }
  };
}

// ───────────────────── 직원 메타 ─────────────────────

async function getEmployeeMeta(employeeId) {
  return db('employees')
    .select('id', 'department_id', 'job_grade_id', 'hire_date', 'status')
    .where({ id: employeeId })
    .first();
}

function minimalMeta(row) {
  return {
    id: row.id,
    department_id: row.department_id,
    job_grade_id: row.job_grade_id
  };
}

// ───────────────────── 성과 트렌드 (performance 모듈 헬퍼) ─────────────────────
//
// 02_performance_spec.md §3.2 의 권장 시그널 규칙:
//   직전 2기간 평균 < 가장 최근 2기간 평균 × 0.85 → "성과 하락 추세" ON
// (단, spec 의 문구를 그대로 따라 본 코드에서는 _이전_ 2기간 대비 _최근_ 2기간이 낮을 때를 하락으로 판정한다.)

async function collectPerformanceTrend(employeeId) {
  const series = await performanceAggregator.getKpiTrend(employeeId, PERF_TREND_PERIODS);
  // series 는 최신 순(period_year DESC, period_type DESC) 으로 정렬됨.

  let declining = false;
  if (series.length >= 4) {
    const recent2 = avg(series.slice(0, 2).map((s) => Number(s.overall_rate || 0)));
    const prior2 = avg(series.slice(2, 4).map((s) => Number(s.overall_rate || 0)));
    if (prior2 > 0 && recent2 < prior2 * 0.85) {
      declining = true;
    }
  }

  return {
    series: series.map((s) => ({
      period_year: s.period_year,
      period_type: s.period_type,
      overall_rate: s.overall_rate != null ? Number(s.overall_rate) : null,
      count: Number(s.count || 0)
    })),
    declining,
    latest_overall_rate:
      series[0] && series[0].overall_rate != null ? Number(series[0].overall_rate) : null
  };
}

// ───────────────────── 미승진 기간 ─────────────────────

async function collectTimeSincePromotion(employeeId) {
  const row = await db('promotion_history')
    .select('effective_date')
    .where('employee_id', employeeId)
    .orderBy('effective_date', 'desc')
    .first()
    .catch(() => null);
  if (!row) return null;
  return monthsBetween(row.effective_date, new Date());
}

// ───────────────────── 급여 시장 대비 ─────────────────────

async function collectCompensationVsMarket(employeeId, jobGradeId) {
  if (!jobGradeId) return null;
  const [self, market] = await Promise.all([
    db('compensations')
      .select('annual_total')
      .where('employee_id', employeeId)
      .orderBy('effective_date', 'desc')
      .first()
      .catch(() => null),
    db('market_compensation_view')
      .select('median_annual_total')
      .where('job_grade_id', jobGradeId)
      .first()
      .catch(() => null)
  ]);
  if (!self?.annual_total || !market?.median_annual_total) return null;
  return Number((Number(self.annual_total) / Number(market.median_annual_total)).toFixed(3));
}

// ───────────────────── 출퇴근 패턴 ─────────────────────

async function collectAttendancePattern(employeeId, days) {
  const since = new Date(Date.now() - days * 86400000);
  const since30Prior = new Date(Date.now() - days * 2 * 86400000);

  const recent = await db('attendance_records')
    .where('employee_id', employeeId)
    .where('work_date', '>=', since)
    .select(
      db.raw("COUNT(*) FILTER (WHERE status = 'LATE') AS late_count"),
      db.raw("COUNT(*) FILTER (WHERE status = 'EARLY_LEAVE') AS early_leave_count"),
      db.raw("COUNT(*) FILTER (WHERE status = 'ABSENT') AS absence_count")
    )
    .first()
    .catch(() => null);

  const prior = await db('attendance_records')
    .where('employee_id', employeeId)
    .where('work_date', '>=', since30Prior)
    .where('work_date', '<', since)
    .select(db.raw("COUNT(*) FILTER (WHERE status = 'LATE') AS late_count"))
    .first()
    .catch(() => null);

  const late = Number(recent?.late_count || 0);
  const priorLate = Number(prior?.late_count || 0);
  let trend = 'STABLE';
  if (late > priorLate + 2) trend = 'INCREASING';
  else if (late < priorLate - 2) trend = 'DECREASING';

  return {
    late_count: late,
    early_leave_count: Number(recent?.early_leave_count || 0),
    absence_count: Number(recent?.absence_count || 0),
    late_trend: trend
  };
}

// ───────────────────── 온보딩 완료율 (1년 미만 신입 한정) ─────────────────────

async function collectOnboardingCompletion(employeeId, tenureMonths) {
  if (tenureMonths > 12) return null; // 1년 초과는 온보딩 평가 대상 외
  const row = await db('onboarding_plans')
    .select('progress_percent', 'status')
    .where('employee_id', employeeId)
    .orderBy('created_at', 'desc')
    .first()
    .catch(() => null);
  if (!row) return null;
  return Number((Number(row.progress_percent || 0) / 100).toFixed(3));
}

// ───────────────────── 동료 관계 피드백 변화 ─────────────────────

async function collectPeerFeedbackChange(employeeId) {
  const now = new Date();
  const recent3mStart = new Date(now.getTime() - 90 * 86400000);
  const prior3mStart = new Date(now.getTime() - 180 * 86400000);

  const recent = await db('peer_feedback')
    .where('target_employee_id', employeeId)
    .where('submitted_at', '>=', recent3mStart)
    .select(db.raw('COUNT(*) AS cnt'), db.raw("COUNT(*) FILTER (WHERE text ILIKE '%협업%' OR text ILIKE '%collaboration%') AS collab_cnt"))
    .first()
    .catch(() => null);

  const prior = await db('peer_feedback')
    .where('target_employee_id', employeeId)
    .where('submitted_at', '>=', prior3mStart)
    .where('submitted_at', '<', recent3mStart)
    .select(db.raw('COUNT(*) AS cnt'), db.raw("COUNT(*) FILTER (WHERE text ILIKE '%협업%' OR text ILIKE '%collaboration%') AS collab_cnt"))
    .first()
    .catch(() => null);

  const recentCollab = Number(recent?.collab_cnt || 0);
  const priorCollab = Number(prior?.collab_cnt || 0);

  return {
    recent_3m_count: Number(recent?.cnt || 0),
    prior_3m_count: Number(prior?.cnt || 0),
    collaboration_mention_drop: priorCollab > 0 && recentCollab < priorCollab * 0.5
  };
}

// ───────────────────── 최근 이벤트 ─────────────────────

async function collectRecentEvents(employeeId, days) {
  const since = new Date(Date.now() - days * 86400000);
  return db('employee_events')
    .where('employee_id', employeeId)
    .where('occurred_at', '>=', since)
    .whereIn('event_type', ['WARNING', 'TEAM_CHANGE', 'MANAGER_CHANGE', 'ROLE_CHANGE'])
    .select('event_type as type', 'occurred_at', 'note')
    .orderBy('occurred_at', 'desc')
    .catch(() => []);
}

// ───────────────────── 내부 공고 조회 ─────────────────────

async function collectInternalPostViews(employeeId, days) {
  const since = new Date(Date.now() - days * 86400000);
  const row = await db('internal_post_views')
    .where('viewer_employee_id', employeeId)
    .where('viewed_at', '>=', since)
    .count({ cnt: '*' })
    .first()
    .catch(() => null);
  if (!row) return null;
  return Number(row.cnt || 0);
}

// ───────────────────── 유틸 ─────────────────────

function monthsBetween(from, to) {
  if (!from) return 0;
  const a = new Date(from);
  const b = new Date(to);
  return (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
}

function avg(nums) {
  const arr = nums.filter((n) => Number.isFinite(n));
  if (!arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

module.exports = {
  collectFeatures,
  MIN_TENURE_MONTHS,
  _internal: {
    collectPerformanceTrend,
    collectAttendancePattern,
    collectPeerFeedbackChange
  }
};
