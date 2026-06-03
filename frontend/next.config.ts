import type { NextConfig } from "next";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * 루트 .env 에서 키를 읽는다 — api 경로/설정을 루트 단일 .env(SSOT)에 통합하기 위함.
 * Next.js 는 기본적으로 frontend/.env 만 읽으므로, 루트 .env 를 직접 파싱한다.
 */
function readRootEnv(key: string): string | undefined {
  try {
    const txt = readFileSync(resolve(process.cwd(), "..", ".env"), "utf8");
    for (const line of txt.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (m && m[1] === key) return m[2].trim().replace(/^["']|["']$/g, "");
    }
  } catch {
    // .env 없거나 읽기 실패 시 기본값 사용
  }
  return undefined;
}

// 백엔드 위치 = 루트 .env 의 BACKEND_ORIGIN (없으면 로컬 기본값)
const backendOrigin =
  process.env.BACKEND_ORIGIN ?? readRootEnv("BACKEND_ORIGIN") ?? "http://127.0.0.1:8000";

const nextConfig: NextConfig = {
  // 브라우저는 같은 출처 /api/* 로 호출 → Next 가 백엔드로 포워딩 (CORS 우회, 키는 서버사이드)
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${backendOrigin}/api/:path*` },
      { source: "/health", destination: `${backendOrigin}/health` },
    ];
  },
};

export default nextConfig;
