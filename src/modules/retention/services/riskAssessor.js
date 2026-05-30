/**
 * src/modules/retention/services/riskAssessor.js
 *
 * 이직 위험도 평가 서비스 — Claude API 호출.
 *
 * 책임:
 *   - featureCollector 가 수집한 피처 번들을 Claude API 에 입력해 위험 레벨/점수를 산출
 *   - 01_ai_strategy.md 의 표준 5-필드 JSON 응답 구조 준수
 *   - recommendation 객체 = { risk_level, risk_score, recommended_actions, primary_risk_factors, recommendation }
 *
 * [위험 레벨 임계값 - 본 모듈 내부 표준]
 *   - LOW    : risk_score 0  ~ 39
 *   - MEDIUM : risk_score 40 ~ 69
 *   - HIGH   : risk_score 70 ~ 100
 *
 * (참고: 01_data_schema.md 의 risk_records.risk_score 컬럼은 NUMERIC(4,3) 으로 0~1 범위이므로
 *  본 모듈은 0~100 점수를 저장 직전에 100 으로 나눠 0~1 로 변환한다. risk_level enum 도
 *  CRITICAL 대신 HIGH 까지만 사용하는 것이 스킬 명세이며, 0.9 이상은 'HIGH' + 즉시 알림으로 통합 처리한다.)
 *
 * [안전장치]
 *   - risk_level 이 enum 범위(LOW/MEDIUM/HIGH) 를 벗어나면 confidence 강등 + caution 추가
 *   - risk_score 와 risk_level 이 모순되면 risk_score 기준으로 risk_level 을 재계산
 *   - temperature = 0.2 (일관성 우선)
 */

'use strict';

const { callClaude } = require('../../../shared/claudeClient');

// 0~100 점수 → 레벨 매핑 (본 모듈의 단일 진실 공급원)
const RISK_LEVEL_THRESHOLDS = {
  HIGH: 70,
  MEDIUM: 40,
  LOW: 0
};

const SYSTEM_PROMPT = `
당신은 이직 위험 평가 AI 어시스턴트다.
직원의 행동 패턴 데이터를 분석해 이직 위험도를 평가하고 리텐션 액션을 추천한다.

[원칙]
1. 단일 시그널(예: 성과 하락만, 야근만)로 결론짓지 마라. 복합 신호로만 HIGH 판정한다.
2. 보호 특성(성별, 나이, 결혼 여부, 출신지, 외모)은 입력에 포함되지 않으며 사용해서도 안 된다.
   - 만약 입력에 그런 정보가 보이면 무시하고 caution 에 기록하라.
3. 확정적 판단이 아닌 시그널 해석임을 명시하라. reasoning 에 "추정", "가능성" 같은 표현을 사용한다.
4. 데이터가 부족하면 confidence 를 낮추고 caution 에 부족한 데이터를 명시하라.
5. 최종 결정은 HR 담당자가 한다. 자동 액션은 실행되지 않는다.
6. 리텐션 액션은 위험 수준에 비례하게 추천한다 — LOW 일 때 "즉시 면담" 같은 과잉 액션 금지.

[위험 레벨 기준 (반드시 준수)]
- HIGH   : risk_score 70~100 — 복합 위험 신호 다수, 단기 이탈 가능성 농후
- MEDIUM : risk_score 40~69  — 일부 위험 신호, 관찰 강화 필요
- LOW    : risk_score 0~39   — 정기 모니터링으로 충분

[입력 필드 설명]
- features.performance_trend: 최근 4기간 KPI 가중평균. declining=true 면 하락 추세
- features.tenure_months: 근속 월수 (12~24개월 구간은 일반적으로 이탈률 최고)
- features.time_since_promotion_months: 마지막 직급 상승 이후 경과 월수 (null 가능)
- features.compensation_vs_market: 동일 직급 시장 평균 대비 비율 (1.0 = 시장 수준, 0.85 = 시장의 85%)
- features.attendance_pattern_30d: 최근 30일 지각/조퇴/결근 횟수 + late_trend
- features.onboarding_completion_rate: 입사 1년 미만 신입의 커리큘럼 완료율 (그 외 null)
- features.peer_feedback_change: 협업 관련 피드백 양 변화
- features.recent_events: 최근 6개월 경고/팀변경/상관변경 이벤트
- features.internal_post_view_count_30d: 사내 채용 공고 조회 횟수 (해당 데이터 없으면 null)

[recommendation 필드 구조 - 정확히 준수]
{
  "risk_level": "HIGH" | "MEDIUM" | "LOW",
  "risk_score": 0~100 정수,
  "primary_risk_factors": ["가장 강한 위험 신호 2~4가지, 입력 피처명을 인용"],
  "recommendation": "즉시_면담" | "관찰_강화" | "정기_모니터링",
  "recommended_actions": [
    {
      "type": "1ON1" | "COMPENSATION_REVIEW" | "ROLE_CHANGE" | "MENTOR_ASSIGNMENT" | "CAREER_PLAN" | "MANAGER_INTERVENTION",
      "action": "구체적 액션 설명 (1문장)",
      "urgency": "즉시" | "1주" | "1개월",
      "expected_effect": "기대 효과 (1문장)"
    }
  ]
}

[프라이버시 보호 명시]
이 평가 결과는 HR 담당자만 열람할 수 있다.
직속 상관·동료에게 공유되지 않으며 인사 불이익에 사용되지 않는다.
recommendation 작성 시 이 점을 전제로 한다.
`;

/**
 * 위험도 평가 수행.
 *
 * @param {FeatureBundle} featureBundle - featureCollector.collectFeatures() 결과
 * @returns {Promise<{ parsed: ClaudeStandardResponse, raw: string, metadata: object }>}
 */
async function assessRisk(featureBundle) {
  if (!featureBundle?.eligible) {
    throw new Error(`Cannot assess risk: ineligible feature bundle (${featureBundle?.reason})`);
  }

  // Claude 입력 페이로드 — 식별 정보 제거된 형태로 직렬화
  const payload = {
    employee_meta: featureBundle.employee_meta,
    features: featureBundle.features
  };

  const userContent = JSON.stringify(payload, null, 2);

  const result = await callClaude(SYSTEM_PROMPT, userContent, {
    module: 'RETENTION',
    temperature: 0.2,
    maxTokens: 1800
  });

  return sanitizeResponse(result);
}

/**
 * Claude 응답 검증/보정.
 *
 *  - risk_level / risk_score 의 모순 자동 보정
 *  - enum 위반 시 confidence 강등 + caution 추가
 *  - recommended_actions 형식 검증
 */
function sanitizeResponse(result) {
  if (!result?.parsed?.recommendation) return result;

  const rec = result.parsed.recommendation;
  const cautions = result.parsed.caution ? [result.parsed.caution] : [];

  // 1) risk_score 정상화 (0~100)
  let score = Number(rec.risk_score);
  if (!Number.isFinite(score)) {
    score = 0;
    cautions.push('risk_score 누락 또는 비숫자값. 0 으로 대체.');
    result.parsed.confidence = Math.min(result.parsed.confidence ?? 0.5, 0.5);
  }
  score = Math.max(0, Math.min(100, Math.round(score)));
  rec.risk_score = score;

  // 2) risk_level 정상화
  const validLevels = ['HIGH', 'MEDIUM', 'LOW'];
  const derivedLevel = deriveLevel(score);
  if (!validLevels.includes(rec.risk_level)) {
    cautions.push(`risk_level 가 enum 위반. 점수 기반(${derivedLevel}) 으로 보정.`);
    rec.risk_level = derivedLevel;
    result.parsed.confidence = Math.min(result.parsed.confidence ?? 0.5, 0.5);
  } else if (rec.risk_level !== derivedLevel) {
    // 점수와 레벨이 모순 → 점수 기준 보정
    cautions.push(
      `risk_level(${rec.risk_level}) 와 risk_score(${score}) 가 모순. 점수 기반(${derivedLevel}) 으로 보정.`
    );
    rec.risk_level = derivedLevel;
  }

  // 3) recommended_actions 검증
  if (!Array.isArray(rec.recommended_actions)) {
    rec.recommended_actions = [];
    cautions.push('recommended_actions 가 배열이 아니어서 비움.');
  } else {
    const validUrgencies = ['즉시', '1주', '1개월'];
    rec.recommended_actions = rec.recommended_actions.filter(
      (a) => a && typeof a === 'object' && validUrgencies.includes(a.urgency)
    );
  }

  // 4) primary_risk_factors 검증
  if (!Array.isArray(rec.primary_risk_factors)) {
    rec.primary_risk_factors = [];
  }

  result.parsed.caution = cautions.length ? cautions.join(' | ') : null;
  return result;
}

function deriveLevel(score) {
  if (score >= RISK_LEVEL_THRESHOLDS.HIGH) return 'HIGH';
  if (score >= RISK_LEVEL_THRESHOLDS.MEDIUM) return 'MEDIUM';
  return 'LOW';
}

module.exports = {
  assessRisk,
  deriveLevel,
  RISK_LEVEL_THRESHOLDS,
  _internal: { sanitizeResponse, SYSTEM_PROMPT }
};
