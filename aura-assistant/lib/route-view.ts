
export type SegKind = "walk" | "bus" | "subway";

export type RouteSegment = {
  kind: SegKind;
  title: string; 
  sub: string; 
  minutes: number;
  start: string;
  end: string;
  live?: string; 
  liveLevel?: "ok" | "warn"; 
  line?: number;
  routeNo?: string; 
};


export type RouteShape = { kind: SegKind; line?: number; points: [number, number][] };
export type LatLng = { lat: number; lng: number };

export type RouteOption = {
  summary: string; 
  totalMinutes: number; 
  depart: string;
  arrive: string;
  transfers: number;
  walkMeters?: number;
  payment?: number;
  segments: RouteSegment[];
  shape?: RouteShape[]; 
  legs: Record<string, unknown>[]; 
};

export type RouteView = {
  kind: "route";
  from: string;
  to: string;
  at: string; 
  source: "odsay" | "metro";
  fromPt?: LatLng;
  toPt?: LatLng;
  options: RouteOption[];
};


export const LINE_COLOR: Record<number, string> = { 1: "#e8484f", 2: "#1fb36b", 3: "#f2b417" };
