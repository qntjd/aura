"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

/**
 * 일정·경로 관리
 *  - 경로: 자주 가는 길을 구간(도보/버스/지하철)으로 한 번 등록
 *  - 일정: 날짜·도착 시각·경로 → 기상·준비·출발 시각을 거꾸로 계산
 *  - 설정: 준비 시간, 도착 여유, 정류장 대기, 승강장 여유
 *  - 장소: 현재 위치를 이름으로 저장 (실시간 안내에서 자동 단계 진행에 사용)
 */
type LegForm = {
  type: "walk" | "bus" | "subway";
  minutes?: string; to?: string;
  stopName?: string; bsId?: string; routeNo?: string; alight?: string; rideMinutes?: string;
  line?: string; from?: string;
};
type Profile = { prepMinutes: number; earlyMinutes: number; busWaitMinutes: number; platformMinutes: number };
type RouteT = { id: string; name: string; from: string; legs: Record<string, unknown>[] };
type EventT = {
  id: string; title: string; date: string; arriveBy: string; routeName?: string;
  plan: { wake: string; leave: string; arrive: string; warnings: string[]; steps: { time: string; title: string; detail: string }[] } | null;
};
type Place = { id: string; name: string; lat: number; lng: number };
type Candidate = {
  totalMinutes: number; payment: number; transfers: number; walkMeters: number; summary: string;
  legs: Record<string, unknown>[]; supported: boolean; note?: string;
};
type PointIn = string | { lat: number; lng: number; label: string };

const inputCls = "w-full rounded-md border border-line bg-black/30 px-2.5 py-1.5 text-[13px] focus:border-[var(--accent)] focus:outline-none";
const btnCls = "rounded-full px-3.5 py-1.5 text-[12.5px] font-medium text-ink disabled:opacity-30";
const ghostCls = "rounded-full border border-line px-3 py-1 text-[12px] text-fg/85 hover:border-[var(--accent)]";

function kstDate(offsetDays = 0) {
  const d = new Date(Date.now() + 9 * 3600e3 + offsetDays * 86400e3);
  return d.toISOString().slice(0, 10);
}

function legText(l: Record<string, unknown>) {
  if (l.type === "walk") return `도보 ${l.minutes}분 → ${l.to}`;
  if (l.type === "bus") return `${l.stopName}에서 ${l.routeNo}번 → ${l.alight} 하차 (${l.rideMinutes}분)`;
  return `${l.line}호선 ${l.from} → ${l.to}${l.rideMinutes ? ` (${l.rideMinutes}분)` : ""}`;
}

export default function PlansPage() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [routes, setRoutes] = useState<RouteT[]>([]);
  const [events, setEvents] = useState<EventT[]>([]);
  const [places, setPlaces] = useState<Place[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(() => {
    fetch("/api/plans", { cache: "no-store" }).then((r) => r.json()).then((d) => {
      setProfile(d.profile); setRoutes(d.routes); setEvents(d.events); setPlaces(d.places);
    }).catch(() => setMsg({ ok: false, text: "불러오지 못했어요" }));
  }, []);
  useEffect(load, [load]);

  const post = async (action: string, data: unknown, okText: string) => {
    const r = await fetch("/api/plans", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, data }) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? { ok: true, text: okText } : { ok: false, text: j.message ?? "저장 실패" });
    if (r.ok) load();
    return r.ok;
  };
  const del = async (kind: string, id: string) => {
    await fetch(`/api/plans?kind=${kind}&id=${id}`, { method: "DELETE" });
    load();
  };

  /* ---- 일정 추가 ---- */
  const [ev, setEv] = useState({ title: "", date: kstDate(1), arriveBy: "09:00", routeId: "", prepMinutes: "", holiday: false });
  /* ---- 경로 빌더 ---- */
  const [rName, setRName] = useState("");
  const [rFrom, setRFrom] = useState("집");
  const [legs, setLegs] = useState<LegForm[]>([{ type: "walk", minutes: "5", to: "" }]);
  const setLeg = (i: number, patch: Partial<LegForm>) => setLegs((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const [placeName, setPlaceName] = useState("집");

  /* ---- 경로 찾기 (ODsay) ---- */
  const [sFrom, setSFrom] = useState<PointIn>("집");
  const [sTo, setSTo] = useState("");
  const [searching, setSearching] = useState(false);
  const [found, setFound] = useState<{ candidates: Candidate[]; fromLabel: string; toLabel: string; cached?: boolean } | null>(null);
  const [usage, setUsage] = useState<{ configured: boolean; used: number; limit: number } | null>(null);
  const [saveName, setSaveName] = useState("");
  useEffect(() => {
    fetch("/api/plans/search", { cache: "no-store" }).then((r) => r.json()).then(setUsage).catch(() => {});
  }, []);

  const useHere = () => {
    if (!navigator.geolocation) return setMsg({ ok: false, text: "이 브라우저는 위치를 지원하지 않아요" });
    navigator.geolocation.getCurrentPosition(
      (p) => setSFrom({ lat: p.coords.latitude, lng: p.coords.longitude, label: "현재 위치" }),
      (e) => setMsg({ ok: false, text: `위치를 가져오지 못했어요 (${e.message})` }),
      { enableHighAccuracy: true, timeout: 15000 },
    );
  };

  const search = async () => {
    setSearching(true); setFound(null); setMsg(null);
    try {
      const r = await fetch("/api/plans/search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: sFrom, to: sTo }) });
      const j = await r.json();
      if (j.usage) setUsage((u) => ({ configured: u?.configured ?? true, ...j.usage }));
      if (!r.ok) return setMsg({ ok: false, text: j.error ?? "검색 실패" });
      setFound({ candidates: j.candidates, fromLabel: j.from.label, toLabel: j.to.label, cached: j.cached });
      if (!saveName) setSaveName(sTo ? `${sTo} 가는 길` : "");
      if (!j.candidates.length) setMsg({ ok: false, text: "대중교통 경로가 없어요. 가까우면 걸어서 가는 경로로 직접 만들어 주세요" });
    } catch {
      setMsg({ ok: false, text: "검색 중 오류가 났어요" });
    } finally {
      setSearching(false);
    }
  };

  const saveCandidate = async (c: Candidate) => {
    const name = saveName.trim() || `${found?.toLabel ?? "새"} 경로`;
    if (await post("route", { name, from: found?.fromLabel ?? "집", legs: c.legs }, `경로 "${name}" 저장됨 — 아래 '일정 추가'에서 고르면 돼요`)) {
      setFound(null); setSaveName("");
    }
  };

  /** 후보를 아래 '경로 만들기' 칸으로 옮겨 직접 고치기 */
  const editCandidate = (c: Candidate) => {
    setLegs(c.legs.map((l) => (
      l.type === "walk" ? { type: "walk", minutes: String(l.minutes), to: String(l.to) }
      : l.type === "bus" ? { type: "bus", stopName: String(l.stopName), bsId: String(l.bsId), routeNo: String(l.routeNo), alight: String(l.alight), rideMinutes: String(l.rideMinutes) }
      : { type: "subway", line: String(l.line), from: String(l.from), to: String(l.to) }
    )));
    setRName(saveName.trim());
    setRFrom(found?.fromLabel ?? "집");
    setShowBuilder(true);
    setTimeout(() => document.getElementById("route-builder")?.scrollIntoView({ behavior: "smooth" }), 50);
  };
  const [showBuilder, setShowBuilder] = useState(false);
  // 정류장 이름이 겹쳐 저장이 막혔을 때만 정류소 ID 칸을 보여 준다
  const needBsId = !!msg && !msg.ok && msg.text.includes("후보");

  const saveRoute = async () => {
    const data = {
      name: rName, from: rFrom,
      legs: legs.map((l) =>
        l.type === "walk" ? { type: "walk", minutes: Number(l.minutes), to: l.to }
        : l.type === "bus" ? { type: "bus", stopName: l.stopName, bsId: l.bsId || undefined, routeNo: l.routeNo, alight: l.alight, rideMinutes: Number(l.rideMinutes) }
        : { type: "subway", line: l.line ? Number(l.line) : undefined, from: l.from, to: l.to }),
    };
    if (await post("route", data, `경로 "${rName}" 저장됨`)) { setRName(""); setLegs([{ type: "walk", minutes: "5", to: "" }]); }
  };

  const savePlaceHere = () => {
    if (!navigator.geolocation) return setMsg({ ok: false, text: "이 브라우저는 위치를 지원하지 않아요" });
    navigator.geolocation.getCurrentPosition(
      (p) => post("place", { name: placeName, lat: p.coords.latitude, lng: p.coords.longitude }, `"${placeName}" 위치 저장됨`),
      (e) => setMsg({ ok: false, text: `위치를 가져오지 못했어요 (${e.message})` }),
      { enableHighAccuracy: true, timeout: 15000 },
    );
  };

  return (
    <main className="mx-auto max-w-3xl overflow-y-auto px-4 py-8 text-[14px] leading-6" style={{ height: "100svh" }}>
      <Link href="/" className="text-[12px] text-mute hover:text-fg">← AURA로 돌아가기</Link>
      <h1 className="mt-3 text-2xl font-medium">일정 · 출발 안내</h1>
      <p className="mt-1 text-[13px] text-mute">도착 시각만 정하면 기상·준비·출발 시각을 거꾸로 계산하고, 출발하면 단계별 카드로 실시간 안내해요.</p>
      {msg && <p className={`mt-3 text-[13px] ${msg.ok ? "" : "text-amber-300/90"}`} style={msg.ok ? { color: "var(--accent)" } : undefined}>{msg.text}</p>}

      {/* 일정 목록 */}
      <h2 className="mt-7 text-lg font-medium">일정</h2>
      {events.length === 0 ? <p className="mt-1 text-mute">아직 없어요. 아래 &apos;경로 찾기&apos;로 경로를 먼저 저장하고 일정을 추가하세요.</p> : (
        <ul className="mt-2 space-y-3">
          {events.map((e) => (
            <li key={e.id} className="rounded-xl border border-line p-3.5">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-[15px] font-medium">{e.title}</span>
                <span className="text-[12px] text-mute">{e.date} · {e.arriveBy}까지 · {e.routeName}</span>
                <span className="ml-auto flex gap-2">
                  <Link href={`/trip/${e.id}`} className={btnCls} style={{ background: "var(--accent)" }}>출발 안내 시작</Link>
                  <button type="button" onClick={() => del("event", e.id)} className={ghostCls}>삭제</button>
                </span>
              </div>
              {e.plan && (
                <>
                  <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 font-[family-name:var(--font-mono)] text-[12.5px]">
                    <span>기상 <b style={{ color: "var(--accent)" }}>{e.plan.wake}</b></span>
                    <span>출발 <b style={{ color: "var(--accent)" }}>{e.plan.leave}</b></span>
                    <span>도착 <b style={{ color: "var(--accent)" }}>{e.plan.arrive}</b></span>
                  </div>
                  <ol className="mt-2 space-y-0.5 border-l border-line pl-3 text-[12.5px] text-fg/80">
                    {e.plan.steps.slice(1).map((s, i) => <li key={i}><span className="font-[family-name:var(--font-mono)] text-mute">{s.time}</span> {s.title} · <span className="text-mute">{s.detail}</span></li>)}
                  </ol>
                  {e.plan.warnings.length > 0 && <p className="mt-1 text-[12px] text-amber-300/90">{e.plan.warnings.join(" / ")}</p>}
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {/* 일정 추가 */}
      <section className="mt-5 rounded-xl border border-line p-3.5">
        <h3 className="font-medium">일정 추가</h3>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <input className={inputCls} placeholder="제목 (예: 출근)" aria-label="일정 제목" value={ev.title} onChange={(x) => setEv({ ...ev, title: x.target.value })} />
          <input className={inputCls} type="date" aria-label="날짜" value={ev.date} onChange={(x) => setEv({ ...ev, date: x.target.value })} />
          <input className={inputCls} type="time" aria-label="도착 시각" value={ev.arriveBy} onChange={(x) => setEv({ ...ev, arriveBy: x.target.value })} />
          <select className={inputCls} aria-label="경로" value={ev.routeId} onChange={(x) => setEv({ ...ev, routeId: x.target.value })}>
            <option value="">경로 선택</option>
            {routes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <input className={inputCls} type="number" min={0} placeholder={`준비 시간(기본 ${profile?.prepMinutes ?? 60}분)`} aria-label="준비 시간" value={ev.prepMinutes} onChange={(x) => setEv({ ...ev, prepMinutes: x.target.value })} />
          <label className="flex items-center gap-2 text-[12.5px] text-mute"><input type="checkbox" checked={ev.holiday} onChange={(x) => setEv({ ...ev, holiday: x.target.checked })} /> 공휴일</label>
        </div>
        <button type="button" className={`${btnCls} mt-2.5`} style={{ background: "var(--accent)" }}
          disabled={!ev.title || !ev.routeId}
          onClick={async () => { if (await post("event", { ...ev, dayType: ev.holiday ? "HOLIDAY" : undefined }, `"${ev.title}" 일정 추가됨`)) setEv({ ...ev, title: "" }); }}>
          추가하고 시각 계산
        </button>
      </section>

      {/* 경로 */}
      <h2 className="mt-8 text-lg font-medium">경로</h2>
      <ul className="mt-2 space-y-2">
        {routes.map((r) => (
          <li key={r.id} className="rounded-lg border border-line px-3 py-2 text-[13px]">
            <div className="flex items-center gap-2"><b>{r.name}</b><span className="text-mute">({r.from}에서 출발)</span>
              <button type="button" onClick={() => del("route", r.id)} className="ml-auto text-mute hover:text-fg" aria-label="경로 삭제">✕</button></div>
            <ol className="mt-1 list-decimal pl-5 text-fg/80">{r.legs.map((l, i) => <li key={i}>{legText(l)}</li>)}</ol>
          </li>
        ))}
      </ul>

      <section className="mt-3 rounded-xl border p-3.5" style={{ borderColor: "color-mix(in oklab, var(--accent) 45%, transparent)" }}>
        <div className="flex items-baseline gap-2">
          <h3 className="font-medium">경로 찾기</h3>
          <span className="text-[12px] text-mute">출발·도착만 넣으면 버스·지하철 경로를 찾아 줘요</span>
          {usage?.configured && <span className="ml-auto font-[family-name:var(--font-mono)] text-[11px] text-mute">오늘 {usage.used}/{usage.limit}회</span>}
        </div>
        {usage && !usage.configured ? (
          <p className="mt-2 text-[12.5px] text-amber-300/90">ODsay 키가 없어요. <code>.env.local</code>에 <code>ODSAY_API_KEY</code>를 넣고 다시 시작하세요. (아래에서 직접 만들 수도 있어요)</p>
        ) : (
          <>
            <datalist id="place-names">{places.map((p) => <option key={p.id} value={p.name} />)}</datalist>
            <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <div className="flex gap-1.5">
                <input className={inputCls} list="place-names" placeholder="출발 (저장한 장소·정류장·역)" aria-label="출발"
                  value={typeof sFrom === "string" ? sFrom : `📍 ${sFrom.label}`} onChange={(x) => setSFrom(x.target.value.replace(/^📍 /, ""))} />
                <button type="button" className={`${ghostCls} shrink-0`} onClick={useHere} title="현재 위치에서 출발">📍</button>
              </div>
              <input className={inputCls} list="place-names" placeholder="도착 (예: 계명대, 범어역, 회사)" aria-label="도착" value={sTo} onChange={(x) => setSTo(x.target.value)}
                onKeyDown={(x) => { if (x.key === "Enter" && sTo && !searching) search(); }} />
              <button type="button" className={btnCls} style={{ background: "var(--accent)" }} disabled={!sTo || !sFrom || searching} onClick={search}>
                {searching ? "찾는 중…" : "찾기"}
              </button>
            </div>
            <p className="mt-1.5 text-[11.5px] text-mute">장소는 아래 &apos;장소&apos;에 현재 위치로 저장한 이름을 쓸 수 있어요. 같은 출발·도착은 7일 동안 저장해 둔 결과를 써서 횟수가 줄지 않아요.</p>
          </>
        )}
        {found && found.candidates.length > 0 && (
          <div className="mt-3">
            <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
              <span className="text-mute">{found.fromLabel} → {found.toLabel}{found.cached ? " · 저장된 결과" : ""}</span>
              <input className={`${inputCls} ml-auto max-w-[220px]`} placeholder="저장할 경로 이름" aria-label="저장할 경로 이름" value={saveName} onChange={(x) => setSaveName(x.target.value)} />
            </div>
            <ul className="mt-2 space-y-2">
              {found.candidates.slice(0, 6).map((c, i) => (
                <li key={i} className={`rounded-lg border border-line px-3 py-2.5 ${c.supported ? "" : "opacity-50"}`}>
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <b className="text-[14px]">{c.summary}</b>
                    <span className="font-[family-name:var(--font-mono)] text-[12.5px]" style={{ color: "var(--accent)" }}>{c.totalMinutes}분</span>
                    <span className="text-[12px] text-mute">환승 {c.transfers}회 · 도보 {c.walkMeters}m · {c.payment.toLocaleString()}원</span>
                    <span className="ml-auto flex gap-1.5">
                      {c.supported ? (<>
                        <button type="button" className={ghostCls} onClick={() => editCandidate(c)}>고쳐서 저장</button>
                        <button type="button" className={btnCls} style={{ background: "var(--accent)" }} onClick={() => saveCandidate(c)}>이 경로 저장</button>
                      </>) : <span className="text-[12px] text-mute">{c.note}</span>}
                    </span>
                  </div>
                  <ol className="mt-1 list-decimal pl-5 text-[12.5px] text-fg/80">{c.legs.map((l, j) => <li key={j}>{legText(l)}</li>)}</ol>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <button type="button" className="mt-3 text-[12.5px] text-mute hover:text-fg" onClick={() => setShowBuilder((v) => !v)} aria-expanded={showBuilder}>
        {showBuilder ? "▾" : "▸"} 직접 만들기 (구간을 하나씩 입력)
      </button>
      {showBuilder && <section id="route-builder" className="mt-2 rounded-xl border border-line p-3.5">
        <h3 className="font-medium">경로 만들기</h3>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <input className={inputCls} placeholder="경로 이름 (예: 출근)" aria-label="경로 이름" value={rName} onChange={(x) => setRName(x.target.value)} />
          <input className={inputCls} placeholder="출발 장소 (예: 집)" aria-label="출발 장소" value={rFrom} onChange={(x) => setRFrom(x.target.value)} />
        </div>
        <ol className="mt-3 space-y-2">
          {legs.map((l, i) => (
            <li key={i} className="rounded-lg border border-line p-2.5">
              <div className="flex items-center gap-2 text-[12px]">
                <span className="text-mute">{i + 1}.</span>
                <select className="rounded-md border border-line bg-black/30 px-2 py-1" aria-label={`${i + 1}번째 구간 종류`} value={l.type} onChange={(x) => setLeg(i, { type: x.target.value as LegForm["type"] })}>
                  <option value="walk">도보</option><option value="bus">버스</option><option value="subway">지하철</option>
                </select>
                <button type="button" className="ml-auto text-mute hover:text-fg" onClick={() => setLegs((ls) => ls.filter((_, j) => j !== i))} aria-label="구간 삭제">✕</button>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {l.type === "walk" && (<>
                  <input className={inputCls} type="number" min={1} placeholder="걷는 시간(분)" value={l.minutes ?? ""} onChange={(x) => setLeg(i, { minutes: x.target.value })} />
                  <input className={inputCls} placeholder="어디까지 (예: 반월당역)" value={l.to ?? ""} onChange={(x) => setLeg(i, { to: x.target.value })} />
                </>)}
                {l.type === "bus" && (<>
                  <input className={inputCls} placeholder="타는 정류장 이름" value={l.stopName ?? ""} onChange={(x) => setLeg(i, { stopName: x.target.value })} />
                  {l.bsId ? <span className="self-center font-[family-name:var(--font-mono)] text-[11px] text-mute">정류소 {l.bsId} <button type="button" className="underline" onClick={() => setLeg(i, { bsId: "" })}>지우기</button></span>
                    : needBsId ? <input className={inputCls} placeholder="정류소 ID (위 후보 중)" value={l.bsId ?? ""} onChange={(x) => setLeg(i, { bsId: x.target.value })} /> : null}
                  <input className={inputCls} placeholder="버스 번호 (예: 937)" value={l.routeNo ?? ""} onChange={(x) => setLeg(i, { routeNo: x.target.value })} />
                  <input className={inputCls} placeholder="내리는 정류장" value={l.alight ?? ""} onChange={(x) => setLeg(i, { alight: x.target.value })} />
                  <input className={inputCls} type="number" min={1} placeholder="타고 가는 시간(분)" value={l.rideMinutes ?? ""} onChange={(x) => setLeg(i, { rideMinutes: x.target.value })} />
                </>)}
                {l.type === "subway" && (<>
                  <input className={inputCls} placeholder="타는 역" value={l.from ?? ""} onChange={(x) => setLeg(i, { from: x.target.value })} />
                  <input className={inputCls} placeholder="내리는 역" value={l.to ?? ""} onChange={(x) => setLeg(i, { to: x.target.value })} />
                  <select className={inputCls} aria-label="호선" value={l.line ?? ""} onChange={(x) => setLeg(i, { line: x.target.value })}>
                    <option value="">호선 자동</option><option value="1">1호선</option><option value="2">2호선</option><option value="3">3호선</option>
                  </select>
                </>)}
              </div>
            </li>
          ))}
        </ol>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className={ghostCls} onClick={() => setLegs((ls) => [...ls, { type: "walk", minutes: "3" }])}>+ 도보</button>
          <button type="button" className={ghostCls} onClick={() => setLegs((ls) => [...ls, { type: "bus" }])}>+ 버스</button>
          <button type="button" className={ghostCls} onClick={() => setLegs((ls) => [...ls, { type: "subway" }])}>+ 지하철</button>
          <button type="button" className={`${btnCls} ml-auto`} style={{ background: "var(--accent)" }} disabled={!rName || !legs.length} onClick={saveRoute}>경로 저장</button>
        </div>
        <p className="mt-2 text-[12px] text-mute">지하철(1·2·3호선)은 시각표로 실제 열차를 맞추고, 버스는 실시간 도착 정보로 안내해요. 호선은 역 이름으로 알아서 정하고, 갈아탈 때는 환승역(반월당·명덕·청라언덕)에서 지하철 구간을 둘로 나눠 주세요.</p>
      </section>}

      {/* 설정 */}
      <h2 className="mt-8 text-lg font-medium">내 설정</h2>
      {profile && (
        <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {([["prepMinutes", "준비 시간"], ["earlyMinutes", "도착 여유"], ["busWaitMinutes", "정류장 대기"], ["platformMinutes", "승강장 여유"]] as const).map(([k, label]) => (
            <label key={k} className="text-[12px] text-mute">{label}(분)
              <input className={`${inputCls} mt-1`} type="number" min={0} value={profile[k]}
                onChange={(x) => setProfile({ ...profile, [k]: Number(x.target.value) })}
                onBlur={() => post("profile", profile, "설정 저장됨")} />
            </label>
          ))}
        </div>
      )}

      {/* 장소 */}
      <h2 className="mt-8 text-lg font-medium">장소</h2>
      <p className="mt-1 text-[12.5px] text-mute">지금 있는 곳을 이름으로 저장해 두면, 안내 중에 그 장소 근처에 오면 다음 단계로 자동으로 넘어가요. (버스 정류장은 자동)</p>
      <div className="mt-2 flex gap-2">
        <input className={inputCls} value={placeName} onChange={(x) => setPlaceName(x.target.value)} aria-label="장소 이름" />
        <button type="button" className={`${btnCls} shrink-0`} style={{ background: "var(--accent)" }} onClick={savePlaceHere}>현재 위치로 저장</button>
      </div>
      <ul className="mt-2 space-y-1 pb-12">
        {places.map((p) => (
          <li key={p.id} className="flex items-center gap-2 text-[13px]">
            <span>{p.name}</span><span className="font-[family-name:var(--font-mono)] text-[11px] text-mute">{p.lat.toFixed(5)}, {p.lng.toFixed(5)}</span>
            <button type="button" onClick={() => del("place", p.id)} className="ml-auto text-mute hover:text-fg" aria-label="장소 삭제">✕</button>
          </li>
        ))}
      </ul>
    </main>
  );
}
