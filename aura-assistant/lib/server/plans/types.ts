/** 일정·경로 데이터 형태 (서버·화면 공용, 순수 타입) */

export type WalkLeg = { type: "walk"; minutes: number; to: string };
export type BusLeg = {
  type: "bus"; bsId: string; stopName: string; routeNo: string;
  alight: string; rideMinutes: number;
};
export type SubwayLeg = { type: "subway"; line: number; from: string; to: string; rideMinutes?: number };
export type Leg = WalkLeg | BusLeg | SubwayLeg;

export type Route = { id: string; name: string; from: string; legs: Leg[]; createdAt: string };

export type DayType = "WEEKDAY" | "SAT" | "HOLIDAY";

export type PlanEvent = {
  id: string;
  title: string;
  date: string; // YYYY-MM-DD (한국 날짜)
  arriveBy: string; // HH:MM
  routeId: string;
  prepMinutes?: number; // 없으면 설정의 기본값
  dayType?: DayType; // 공휴일이면 HOLIDAY 로 덮어쓰기
  createdAt: string;
};

export type Place = { id: string; name: string; lat: number; lng: number };

export type Profile = {
  prepMinutes: number; // 일어나서 나가기까지
  earlyMinutes: number; // 도착 여유
  busWaitMinutes: number; // 정류장에 미리 가 있는 시간 (버스는 시간표가 없어서)
  platformMinutes: number; // 역에 들어가 승강장까지
};

export const DEFAULT_PROFILE: Profile = { prepMinutes: 60, earlyMinutes: 5, busWaitMinutes: 5, platformMinutes: 2 };

/** 계획 단계 (앞에서부터 순서대로) */
export type StepKind = "wake" | "prep" | "walk" | "bus" | "subway" | "arrive";
export type PlanStep = {
  kind: StepKind;
  legIndex: number | null;
  title: string;
  detail: string;
  start: number; // 그날 0시 기준 초 (전날이면 음수)
  end: number;
  /** 지하철: 탈 열차 */
  train?: { dep: number; arr: number; dest: string };
};

export type Plan = {
  eventId: string;
  dayType: DayType;
  wake: number;
  leave: number;
  arrive: number;
  arriveBy: number;
  steps: PlanStep[];
  warnings: string[];
};

/** 실시간 카드 */
export type CardState = "done" | "active" | "next" | "upcoming";
export type LiveCard = {
  step: number;
  kind: StepKind;
  title: string;
  time: string; // 계획 시각 "8:05" 또는 "8:05 → 8:12"
  state: CardState;
  live?: string; // 실시간 정보 한 줄
  alert?: { level: "ok" | "warn" | "urgent"; text: string };
  distanceM?: number;
};

export type LiveTrip = {
  eventId: string;
  title: string;
  now: string;
  current: number; // 지금 단계 (서버가 시간·위치로 보정한 값)
  projectedArrive: string | null;
  arriveBy: string;
  status: { level: "ok" | "warn" | "urgent"; text: string };
  cards: LiveCard[];
  speak?: string; // 이번에 새로 읽어 줄 문장 (단계가 바뀌었을 때)
};
