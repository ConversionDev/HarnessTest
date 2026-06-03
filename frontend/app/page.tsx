import Image from "next/image";
import { runWalkingSkeleton } from "./lib/api";
import { fallbackReport } from "./lib/demo-data";
import { SAMPLE_REACTIONS, type Reaction } from "./lib/reaction";
import type { SimulationReport } from "./lib/api";

function Metric({ label, value, suffix = "" }: { label: string; value: number; suffix?: string }) {
  return (
    <div className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/[.04]">
      <div className="text-sm text-zinc-500">{label}</div>
      <div className="mt-1 text-3xl font-semibold text-brand-blue">
        {value}
        <span className="text-lg text-zinc-400">{suffix}</span>
      </div>
    </div>
  );
}

function Bar({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="flex justify-between text-xs text-zinc-500">
        <span>{label}</span>
        <span>{value}</span>
      </div>
      <div className="mt-1 h-2 w-full rounded-full bg-brand-cheek">
        <div className="h-2 rounded-full bg-brand-sky" style={{ width: `${value}%` }} />
      </div>
    </div>
  );
}

function ReactionCard({ r }: { r: Reaction }) {
  return (
    <div className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/[.04]">
      <div className="flex items-center justify-between">
        <span className="font-mono text-xs text-zinc-400">{r.persona_id}</span>
        <span className="rounded-full bg-brand-cheek px-2 py-0.5 text-xs font-medium text-brand-accent">
          {r.first_emotion} · {r.action_taken}
        </span>
      </div>
      <p className="mt-3 text-sm leading-6 text-zinc-700">"{r.first_impression_text}"</p>
      {r.main_concern && <p className="mt-2 text-xs text-rose-500">⚠ {r.main_concern}</p>}
      <div className="mt-4 space-y-2">
        <Bar label="클릭 의향" value={r.click_intention} />
        <Bar label="구매 의향" value={r.purchase_intention} />
        <Bar label="타깃 적합도" value={r.audience_fit} />
      </div>
    </div>
  );
}

async function loadDashboard() {
  try {
    const { created, detail, report } = await runWalkingSkeleton("AD_A");
    return {
      source: "api" as const,
      engine: created.engine,
      reactions: detail.reactions,
      report,
    };
  } catch {
    return {
      source: "fallback" as const,
      engine: "mock",
      reactions: SAMPLE_REACTIONS,
      report: fallbackReport(),
    };
  }
}

export default async function Home() {
  const data = await loadDashboard();
  const rs = data.reactions;
  const report: SimulationReport = data.report;
  const ctrScore = Math.round(report.ctr_prediction.point);
  const negativeRatio = Math.round(report.rejection_rate);

  return (
    <div className="min-h-full bg-zinc-50 font-sans text-zinc-900">
      <header className="border-b border-black/[.06] bg-white">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-6 py-4">
          <Image
            src="/clicky-mascot.png"
            alt="Click Me 마스코트"
            width={38}
            height={48}
            priority
          />
          <span className="font-wordmark text-2xl font-bold tracking-tight text-brand-blue">
            Click Me
          </span>
          <span className="ml-2 hidden text-sm text-zinc-400 sm:inline">AI 광고 시뮬레이터</span>
          <span
            className={`ml-auto rounded-full px-3 py-1 text-xs font-medium ${
              data.source === "api"
                ? "bg-emerald-100 text-emerald-800"
                : "bg-amber-100 text-amber-700"
            }`}
          >
            {data.source === "api" ? `API · ${data.engine}` : "오프라인 Mock"}
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-10">
        <h1 className="text-xl font-semibold">광고 반응 시뮬레이션</h1>
        <p className="mt-1 text-sm text-zinc-500">
          페르소나 {report.n_personas}명 · Walking Skeleton (
          {data.source === "api" ? "FastAPI 스텁" : "로컬 Mock 폴백"})
        </p>

        <section className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Metric label="예측 클릭률" value={ctrScore} />
          <Metric label="응답 수" value={rs.length} suffix="명" />
          <Metric label="부정 반응 비율" value={negativeRatio} suffix="%" />
          <Metric label="예측 신뢰도" value={Math.round(report.confidence_score * 100)} suffix="%" />
        </section>

        <section className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {rs.map((r) => (
            <ReactionCard key={r.persona_id} r={r} />
          ))}
        </section>
      </main>
    </div>
  );
}
