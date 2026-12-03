import "server-only";
import { promises as fs } from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { DEFAULT_PROFILE, type Place, type PlanEvent, type Profile, type Route } from "./types";

/**
 * 일정·경로·장소·설정 저장 (data/plans.json). 개인용이라 파일 하나.
 * Spring Boot로 옮길 때는 Route/Leg, PlanEvent, Place, Profile 엔티티로 나누면 된다.
 */
type Data = { profile: Profile; places: Place[]; routes: Route[]; events: PlanEvent[] };

const FILE = path.join(process.cwd(), "data", "plans.json");
let cache: Data | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function load(): Promise<Data> {
  if (cache) return cache;
  try {
    const d = JSON.parse(await fs.readFile(FILE, "utf8")) as Partial<Data>;
    cache = {
      profile: { ...DEFAULT_PROFILE, ...(d.profile ?? {}) },
      places: d.places ?? [], routes: d.routes ?? [], events: d.events ?? [],
    };
  } catch {
    cache = { profile: { ...DEFAULT_PROFILE }, places: [], routes: [], events: [] };
  }
  return cache;
}

function mutate<T>(fn: (d: Data) => T): Promise<T> {
  const run = queue.then(async () => {
    const d = await load();
    const out = fn(d);
    await fs.mkdir(path.dirname(FILE), { recursive: true });
    const tmp = `${FILE}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(d, null, 1), "utf8");
    await fs.rename(tmp, FILE);
    return out;
  });
  queue = run.catch(() => {});
  return run;
}

const id = () => randomUUID().slice(0, 8);
const now = () => new Date().toISOString();

export const getAll = () => load();

export const setProfile = (p: Partial<Profile>) =>
  mutate((d) => {
    for (const k of Object.keys(DEFAULT_PROFILE) as (keyof Profile)[]) {
      const v = p[k];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 600) d.profile[k] = Math.round(v);
    }
    return d.profile;
  });

export const savePlace = (name: string, lat: number, lng: number) =>
  mutate((d) => {
    const ex = d.places.find((p) => p.name === name);
    if (ex) Object.assign(ex, { lat, lng });
    else d.places.push({ id: id(), name, lat, lng });
    return d.places.find((p) => p.name === name)!;
  });

/** 같은 이름이면 덮어쓴다 (말로 "경로 다시 등록"해도 중복이 안 생기게) */
export const saveRoute = (r: Omit<Route, "id" | "createdAt">) =>
  mutate((d) => {
    const ex = d.routes.find((x) => x.name === r.name);
    if (ex) {
      Object.assign(ex, r);
      return ex;
    }
    const v = { ...r, id: id(), createdAt: now() };
    d.routes.push(v);
    return v;
  });

export const addEvent = (e: Omit<PlanEvent, "id" | "createdAt">) =>
  mutate((d) => {
    const v = { ...e, id: id(), createdAt: now() };
    d.events.push(v);
    d.events.sort((a, b) => `${a.date} ${a.arriveBy}`.localeCompare(`${b.date} ${b.arriveBy}`));
    return v;
  });

export const remove = (kind: "place" | "route" | "event", key: string) =>
  mutate((d) => {
    const list = kind === "place" ? d.places : kind === "route" ? d.routes : d.events;
    const i = list.findIndex((x) => x.id === key);
    if (i < 0) return false;
    list.splice(i, 1);
    if (kind === "route") d.events = d.events.filter((e) => e.routeId !== key);
    return true;
  });

export async function findRoute(nameOrId: string) {
  const d = await load();
  const q = nameOrId.replace(/\s+/g, "");
  return d.routes.find((r) => r.id === nameOrId || r.name.replace(/\s+/g, "") === q)
    ?? d.routes.find((r) => r.name.replace(/\s+/g, "").includes(q)) ?? null;
}

export async function getEvent(eventId: string) {
  const d = await load();
  const ev = d.events.find((e) => e.id === eventId) ?? null;
  const route = ev ? d.routes.find((r) => r.id === ev.routeId) ?? null : null;
  return { ev, route, profile: d.profile, places: d.places };
}
