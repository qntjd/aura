import "server-only";
import { LINES, TRANSFERS, findStations, stationName, type DayType, type Dir, type LineNo, type Train } from "./daegu-metro";

/**
 * 1·2·3호선 전체 열차 시각표로 계산 (API 없음).
 *  - 다음 열차와 행선지, 행선지별 막차
 *  - 출발역 → 도착역: 실제로 도착역까지 가는 열차만, 시각표의 도착 시각으로
 *  - 다른 호선이면 환승역(반월당·명덕·청라언덕)에서 갈아타는 경로
 * 홈페이지 "각역 첫차·막차" PDF와 대조: 1호선 213개, 2호선 154개, 3호선 120개 값 모두 일치.
 */
const DAY_SEC = 86400;
const DAY_KO: Record<DayType, string> = { WEEKDAY: "평일", SAT: "토요일", HOLIDAY: "일요일·공휴일" };

const block = (line: LineNo, day: DayType, dir: Dir) => LINES[line].tt.blocks[`${day}|${dir}`] ?? [];
const has = (t: Train, i: number) => t.a[i] >= 0 || t.d[i] >= 0;
const depAt = (t: Train, i: number) => (t.d[i] >= 0 ? t.d[i] : t.a[i]);
const arrAt = (t: Train, i: number) => (t.a[i] >= 0 ? t.a[i] : t.d[i]);
function terminalOf(t: Train, dir: Dir) {
  const n = t.a.length;
  if (dir === "DOWN") { for (let i = n - 1; i >= 0; i--) if (has(t, i)) return i; }
  else { for (let i = 0; i < n; i++) if (has(t, i)) return i; }
  return -1;
}
export const dirKo = (line: LineNo, dir: Dir) => `${dir === "DOWN" ? "하행" : "상행"}(${dir === "DOWN" ? LINES[line].down : LINES[line].up})`;

/** 한국 시간: 지금 초, 오늘·어제 요일 구분 (공휴일은 dayType 으로 지정) */
export function kstClock(now = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Seoul", weekday: "short", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23",
    }).formatToParts(now).map((x) => [x.type, x.value]),
  );
  const sec = Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second);
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  const typeOf = (w: number): DayType => (w === 6 ? "SAT" : w === 0 ? "HOLIDAY" : "WEEKDAY");
  return { sec, today: typeOf(wd), yesterday: typeOf((wd + 6) % 7) };
}

export const hhmm = (s: number) => `${Math.floor(s / 3600) % 24}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
const inMin = (s: number, now: number) => {
  const m = Math.floor((s - now) / 60);
  return m <= 0 ? "곧" : `${m}분 후`;
};
const withYeok = (n: string) => (n.endsWith("역") ? n : `${n}역`);

/** 역 i 에서 dir 방향으로 now 이후 출발하는 열차 (새벽 3시 전에는 전날 자정 넘은 열차 포함) */
function departures(line: LineNo, i: number, dir: Dir, day: DayType, prevDay: DayType, now: number) {
  const out: { dep: number; train: Train; term: number; shift: number }[] = [];
  const push = (trains: Train[], shift: number) => {
    for (const t of trains) {
      if (!has(t, i)) continue;
      const term = terminalOf(t, dir);
      if (term === i) continue; // 여기서 끝나는 열차는 탈 수 없음
      const dep = depAt(t, i) - shift;
      if (dep >= now) out.push({ dep, train: t, term, shift });
    }
  };
  push(block(line, day, dir), 0);
  if (now < 3 * 3600) push(block(line, prevDay, dir), DAY_SEC);
  return out.sort((x, y) => x.dep - y.dep);
}

function lastByTerminal(line: LineNo, i: number, dir: Dir, day: DayType) {
  const m = new Map<number, number>();
  for (const t of block(line, day, dir)) {
    if (!has(t, i)) continue;
    const term = terminalOf(t, dir);
    if (term === i) continue;
    m.set(term, Math.max(m.get(term) ?? 0, depAt(t, i)));
  }
  return [...m.entries()].sort((a, b) => a[1] - b[1]).map(([term, dep]) => ({ term, dep }));
}

/** 한 역의 다음 열차 + 막차 (방향 생략 시 양방향) */
export function metroNext(line: LineNo, index: number, opts: { dir?: Dir; dayType?: DayType; count?: number } = {}, now = new Date()) {
  const L = LINES[line];
  const name = stationName(line, index);
  const clk = kstClock(now);
  const day = opts.dayType ?? clk.today;
  const count = Math.min(Math.max(opts.count ?? 3, 1), 6);
  const dirs: Dir[] = opts.dir ? [opts.dir] : ["UP", "DOWN"];
  const lines: string[] = [];
  for (const dir of dirs) {
    if ((dir === "UP" && index === 0) || (dir === "DOWN" && index === L.stations.length - 1)) continue; // 종점
    const all = departures(line, index, dir, day, clk.yesterday, clk.sec);
    let next = all.slice(0, count);
    const closed = next.length > 0 && clk.sec < 5 * 3600 && next[0].dep - clk.sec > 90 * 60; // 새벽: 다음이 첫차
    if (closed) next = [];
    const lasts = lastByTerminal(line, index, dir, day).map((x) => `${stationName(line, x.term)}행 ${hhmm(x.dep)}`);
    const body = next.length
      ? next.map((x) => `${hhmm(x.dep)}(${inMin(x.dep, clk.sec)}, ${stationName(line, x.term)}행)`).join(", ")
      : `오늘 운행 종료${closed && all[0] ? ` · 첫차 ${hhmm(all[0].dep)}` : ""}`;
    lines.push(`${line}호선 ${withYeok(name)} ${dirKo(line, dir)}: ${body}\n  막차: ${lasts.join(", ") || "없음"}`);
  }
  return { station: name, text: `[${line}호선 열차시각표 기준, ${DAY_KO[day]}, 현재 ${hhmm(clk.sec)}]\n${lines.join("\n")}` };
}

/** 같은 호선 from → to 로 실제로 가는 그날의 모든 열차 (출발순, 그날 0시 기준 초) */
export function metroConnections(line: LineNo, fromName: string, toName: string, day: DayType) {
  const f = findStations(fromName, line)[0];
  const t = findStations(toName, line)[0];
  if (!f || !t || f.index === t.index) return null;
  const fi = f.index, ti = t.index;
  const dir: Dir = ti > fi ? "DOWN" : "UP";
  const reaches = (term: number) => (dir === "DOWN" ? term >= ti : term <= ti);
  const list = block(line, day, dir)
    .filter((tr) => has(tr, fi) && has(tr, ti) && reaches(terminalOf(tr, dir)))
    .map((tr) => ({ dep: depAt(tr, fi), arr: arrAt(tr, ti), dest: stationName(line, terminalOf(tr, dir)) }))
    .sort((a, b) => a.dep - b.dep);
  return { line, from: f.station.name, to: t.station.name, dir, dirKo: dirKo(line, dir), stops: Math.abs(ti - fi), list };
}

/** now 이후(새벽엔 전날 열차 포함) 탈 수 있는 연결: 시각은 오늘 0시 기준 초 */
function upcoming(line: LineNo, from: string, to: string, day: DayType, prevDay: DayType, now: number) {
  const today = metroConnections(line, from, to, day);
  if (!today) return null;
  const list = today.list.filter((x) => x.dep >= now);
  if (now < 3 * 3600) {
    const prev = metroConnections(line, from, to, prevDay)?.list ?? [];
    list.unshift(...prev.map((x) => ({ ...x, dep: x.dep - DAY_SEC, arr: x.arr - DAY_SEC })).filter((x) => x.dep >= now));
  }
  return { ...today, list: list.sort((a, b) => a.dep - b.dep) };
}

type Pick = { line: LineNo; name: string };
/** 출발·도착 역 이름 → 같은 호선이면 [그 호선], 아니면 환승 조합 */
function resolvePair(fromName: string, toName: string, line?: number) {
  const fs = findStations(fromName, line), ts = findStations(toName, line);
  if (!fs.length || !ts.length) return { error: [!fs.length && fromName, !ts.length && toName].filter(Boolean).join(", ") };
  for (const f of fs) for (const t of ts) if (f.line === t.line) return { direct: { line: f.line, from: f.station.name, to: t.station.name } };
  const routes: { a: Pick; b: Pick; x: (typeof TRANSFERS)[number] }[] = [];
  for (const f of fs) for (const t of ts) {
    const x = TRANSFERS.find((tr) => tr.lines.includes(f.line) && tr.lines.includes(t.line));
    if (x) routes.push({ a: { line: f.line, name: f.station.name }, b: { line: t.line, name: t.station.name }, x });
  }
  return { routes };
}

/** 출발역 → 도착역 (같은 호선 또는 환승 1회): 다음 출발 몇 개와 도착 시각 */
export function metroPlan(fromName: string, toName: string, opts: { dayType?: DayType; count?: number; line?: number } = {}, now = new Date()) {
  const r = resolvePair(fromName, toName, opts.line);
  if (r.error) return { ok: false as const, text: `대구 지하철 1·2·3호선에서 "${r.error}" 역을 찾지 못함. 역 이름을 확인해 달라고 할 것.` };
  const clk = kstClock(now);
  const day = opts.dayType ?? clk.today;
  const count = Math.min(Math.max(opts.count ?? 3, 1), 6);
  const head = `[대구 지하철 열차시각표 기준, ${DAY_KO[day]}, 현재 ${hhmm(clk.sec)}]`;

  if (r.direct) {
    const { line, from, to } = r.direct;
    if (from === to) return { ok: false as const, text: "출발역과 도착역이 같음" };
    const c = upcoming(line, from, to, day, clk.yesterday, clk.sec)!;
    const rows = c.list.slice(0, count).map((x) =>
      `- ${hhmm(x.dep)} 출발(${inMin(x.dep, clk.sec)}) → ${to} ${hhmm(x.arr)} 도착, ${Math.round((x.arr - x.dep) / 60)}분 (${x.dest}행)`);
    const last = metroConnections(line, from, to, day)!.list.at(-1);
    // 그 사이에 오지만 도착역까지 안 가는 열차 (타면 안 됨)
    const f = findStations(from, line)[0], t = findStations(to, line)[0];
    const until = c.list[Math.min(count, c.list.length) - 1]?.dep ?? Infinity;
    const skipped = departures(line, f.index, c.dir, day, clk.yesterday, clk.sec)
      .filter((x) => x.dep < until && (c.dir === "DOWN" ? x.term < t.index : x.term > t.index))
      .map((x) => `${hhmm(x.dep)} ${stationName(line, x.term)}행`);
    return {
      ok: true as const,
      text:
        `${head}\n${line}호선 ${from} → ${to}: ${c.dirKo} 탑승, ${c.stops}정거장\n` +
        (rows.length ? rows.join("\n") : "- 오늘은 더 이상 가는 열차가 없음") +
        (skipped.length ? `\n※ 그 사이 ${skipped.join(", ")} 열차는 ${to}까지 가지 않으니 타면 안 됨` : "") +
        (last ? `\n${to}까지 가는 막차: ${from} ${hhmm(last.dep)} 출발` : ""),
    };
  }

  if (!r.routes?.length) return { ok: false as const, text: "환승 경로를 찾지 못함" };
  // 환승: 첫 구간 열차마다 환승역 도착 + 환승 시간 이후 첫 열차를 이어 붙이고, 최종 도착이 빠른 순
  type Opt = { dep: number; arr: number; text: string };
  const opts2: Opt[] = [];
  for (const { a, b, x } of r.routes) {
    const leg1 = upcoming(a.line, a.name, x.name, day, clk.yesterday, clk.sec);
    if (!leg1) continue;
    for (const p of leg1.list.slice(0, count + 4)) {
      const leg2 = upcoming(b.line, x.name, b.name, day, clk.yesterday, p.arr + x.minutes * 60);
      const q = leg2?.list[0];
      if (!leg2 || !q) continue;
      opts2.push({
        dep: p.dep, arr: q.arr,
        text:
          `- ${hhmm(p.dep)} ${a.line}호선 ${a.name} 출발(${inMin(p.dep, clk.sec)}, ${p.dest}행) → ${x.name} ${hhmm(p.arr)} 도착` +
          ` → 환승(약 ${x.minutes}분) → ${hhmm(q.dep)} ${b.line}호선 ${leg2.dirKo} 탑승(${q.dest}행) → ${b.name} ${hhmm(q.arr)} 도착, 총 ${Math.round((q.arr - p.dep) / 60)}분`,
      });
    }
  }
  // 같은 도착 시각이면 가장 늦게 출발하는 것만 (일찍 나가 봐야 환승역에서 기다릴 뿐)
  const best = new Map<number, Opt>();
  for (const o of opts2) if (!best.has(o.arr) || best.get(o.arr)!.dep < o.dep) best.set(o.arr, o);
  const rows = [...best.values()].sort((p, q) => p.arr - q.arr).slice(0, count);
  const rt = r.routes[0];
  return {
    ok: true as const,
    text:
      `${head}\n${rt.a.name}(${rt.a.line}호선) → ${rt.b.name}(${rt.b.line}호선): ${rt.x.name}에서 환승\n` +
      (rows.length ? rows.map((o) => o.text).join("\n") : "- 오늘은 이어지는 열차가 없음 (막차가 지났거나 환승 열차가 끊김)") +
      `\n※ 환승 시간은 추정치. 실시간 위치가 아니라 시각표 기준.`,
  };
}

/**
 * 출발역 → 도착역을 경로 구간으로: 같은 호선이면 지하철 1구간, 다른 호선이면 지하철 + 환승 도보 + 지하철.
 * 환승 조합이 여럿이면(환승역이 출발/도착역인 경우 등) 지금 출발 기준 가장 빨리 도착하는 것을 고른다.
 */
export function metroLegs(fromName: string, toName: string, now = new Date()) {
  const r = resolvePair(fromName, toName);
  if (r.error) return null;
  if (r.direct) {
    if (r.direct.from === r.direct.to) return null;
    return { from: r.direct.from, to: r.direct.to, legs: [{ type: "subway" as const, line: r.direct.line, from: r.direct.from, to: r.direct.to }] };
  }
  const clk = kstClock(now);
  let best: { arr: number; rt: NonNullable<typeof r.routes>[number] } | null = null;
  for (const rt of r.routes ?? []) {
    const p = upcoming(rt.a.line, rt.a.name, rt.x.name, clk.today, clk.yesterday, clk.sec)?.list[0];
    const q = p && upcoming(rt.b.line, rt.x.name, rt.b.name, clk.today, clk.yesterday, p.arr + rt.x.minutes * 60)?.list[0];
    const arr = q ? q.arr : Infinity;
    if (!best || arr < best.arr) best = { arr, rt };
  }
  if (!best) return null;
  const { a, b, x } = best.rt;
  return {
    from: a.name, to: b.name,
    legs: [
      { type: "subway" as const, line: a.line, from: a.name, to: x.name },
      { type: "walk" as const, minutes: x.minutes, to: `${x.name} ${b.line}호선 환승` },
      { type: "subway" as const, line: b.line, from: x.name, to: b.name },
    ],
  };
}

/**
 * 일정 역산·실시간 안내용: 지하철 구간 하나(같은 호선)의 그날 열차 목록.
 * 기존 1호선 전용 함수와 같은 모양으로 돌려준다.
 */
export function legConnections(line: number, from: string, to: string, day: DayType) {
  return LINES[line as LineNo] ? metroConnections(line as LineNo, from, to, day) : null;
}

export { findStations, TRANSFERS };
export type { DayType, Dir, LineNo };
