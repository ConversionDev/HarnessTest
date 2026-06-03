import { SAMPLE_REACTIONS } from "./reaction";
import type { SimulationReport } from "./api";

/** API 불가 시 폴백 (오프라인·백엔드 미기동) */
export function fallbackReport(): SimulationReport {
  const rs = SAMPLE_REACTIONS;
  const ctr = Math.round(rs.reduce((a, r) => a + r.click_intention, 0) / rs.length);
  const neg = Math.round((rs.filter((r) => r.click_intention < 40).length / rs.length) * 100);
  return {
    ad_id: "AD_A",
    n_personas: rs.length,
    ctr_prediction: { point: ctr, lower: ctr - 8, upper: ctr + 8 },
    purchase_intent: { point: 37, lower: 29, upper: 45 },
    audience_fit: { point: 61, lower: 53, upper: 69 },
    rejection_rate: neg,
    confidence_score: 0.74,
    std_deviation: 25,
    segment_insights: [],
  };
}
