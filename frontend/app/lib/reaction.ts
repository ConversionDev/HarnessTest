/**
 * 반응 Mock 데이터.
 *
 * 타입은 손으로 정의하지 않고 계약에서 자동생성된 것을 쓴다 → 드리프트 0.
 * SSOT 체인: backend/app/schemas/reaction.py
 *   → contracts/reaction.schema.json  (uv run python backend/scripts/export_contracts.py)
 *   → contracts/reaction.schema.d.ts  (pnpm gen:types)
 */
import type { Reaction } from "./contracts/reaction.schema";

export type { Reaction };

/** contracts/reaction.example.json 과 동일 (계약 검증 겸 Mock) */
export const SAMPLE_REACTION: Reaction = {
  persona_id: "P_01",
  scroll_behavior: "pause_3sec",
  first_emotion: "호기심",
  click_intention: 62,
  purchase_intention: 38,
  trust_score: 55,
  memorability: 70,
  rejection_feeling: 18,
  audience_fit: 66,
  first_impression_text:
    "여름에 시원해 보여서 눈길이 갔어요. 근데 가격이 안 보여서 살지는 좀 망설여지네요.",
  main_concern: "가격 정보가 없어서 실제 구매까지는 고민됨",
  action_taken: "screenshot",
  confidence: 0.72,
};

/** 집계 데모용 추가 반응 (Mock — 픽스처 페르소나 P_01~03 기준, 실제 엔진 연결 전 자리표시) */
export const SAMPLE_REACTIONS: Reaction[] = [
  SAMPLE_REACTION,
  {
    persona_id: "P_02",
    scroll_behavior: "pass",
    first_emotion: "무관심",
    click_intention: 24,
    purchase_intention: 12,
    trust_score: 40,
    memorability: 33,
    rejection_feeling: 55,
    audience_fit: 30,
    first_impression_text: "광고 같아서 그냥 넘겼어요. 저랑은 상관없어 보여요.",
    main_concern: "나와 관련 없는 광고로 느껴짐",
    action_taken: "ignore",
    confidence: 0.81,
  },
  {
    persona_id: "P_03",
    scroll_behavior: "stop_and_read",
    first_emotion: "끌림",
    click_intention: 84,
    purchase_intention: 61,
    trust_score: 70,
    memorability: 78,
    rejection_feeling: 9,
    audience_fit: 88,
    first_impression_text: "딱 제가 찾던 느낌이에요. 후기까지 보고 싶어서 눌러봤어요.",
    main_concern: null,
    action_taken: "click",
    confidence: 0.69,
  },
];
