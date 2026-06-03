/**
 * 프런트 → 백엔드 호출 경로.
 *
 * 브라우저·서버 모두 상대경로 `/api/*` → next.config.ts rewrites → BACKEND_ORIGIN
 */
import type { Reaction } from "./contracts/reaction.schema";

export const API_BASE = "";

export const apiUrl = (path: string): string =>
  `${API_BASE}${path.startsWith("/") ? path : `/${path}`}`;

export type SimulationCreateResponse = {
  simulation_id: string;
  status: string;
  engine: string;
  message?: string;
};

export type SimulationDetailResponse = {
  simulation_id: string;
  ad_id: string;
  status: string;
  reactions: Reaction[];
};

export type MetricInterval = {
  point: number;
  lower: number;
  upper: number;
};

export type SimulationReport = {
  ad_id: string;
  n_personas: number;
  ctr_prediction: MetricInterval;
  purchase_intent: MetricInterval;
  audience_fit: MetricInterval;
  rejection_rate: number;
  confidence_score: number;
  std_deviation: number;
  segment_insights: { segment: string; avg_score: number; key_reason: string }[];
};

export async function createSimulation(adId = "AD_A"): Promise<SimulationCreateResponse> {
  const res = await fetch(apiUrl("/api/simulations"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ad_id: adId }),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`시뮬레이션 생성 실패: ${res.status}`);
  }
  return res.json() as Promise<SimulationCreateResponse>;
}

export async function fetchSimulation(
  simulationId: string,
): Promise<SimulationDetailResponse> {
  const res = await fetch(apiUrl(`/api/simulations/${simulationId}`), { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`시뮬레이션 조회 실패: ${res.status}`);
  }
  return res.json() as Promise<SimulationDetailResponse>;
}

export async function fetchReport(simulationId: string): Promise<SimulationReport> {
  const res = await fetch(apiUrl(`/api/reports/${simulationId}`), { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`리포트 조회 실패: ${res.status}`);
  }
  return res.json() as Promise<SimulationReport>;
}

/** Walking Skeleton: 생성 → 반응·리포트 한 번에 로드 */
export async function runWalkingSkeleton(adId = "AD_A") {
  const created = await createSimulation(adId);
  const [detail, report] = await Promise.all([
    fetchSimulation(created.simulation_id),
    fetchReport(created.simulation_id),
  ]);
  return { created, detail, report };
}
