export type LocState = {
  status: "idle" | "asking" | "ok" | "denied" | "unsupported" | "error";
  lat?: number; lng?: number; accuracy?: number; label?: string | null; at?: number;
};

let state: LocState = { status: "idle" };
const listeners = new Set<() => void>();
let watchId: number | null = null;
let lastLookup: { lat: number; lng: number } | null = null;

const emit = (patch: Partial<LocState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const dist = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
  Math.hypot((a.lng - b.lng) * Math.cos((a.lat * Math.PI) / 180), a.lat - b.lat) * 111_320;

async function lookup(lat: number, lng: number) {
  lastLookup = { lat, lng };
  try {
    const r = await fetch(`/api/where?lat=${lat}&lng=${lng}`, { cache: "no-store" });
    const j = (await r.json()) as { label?: string | null };
    emit({ label: j.label ?? null });
  } catch {  }
}

export function startLocation() {
  if (typeof window === "undefined" || watchId != null) return;
  if (!("geolocation" in navigator)) return emit({ status: "unsupported" });
  emit({ status: state.status === "ok" ? "ok" : "asking" });
  watchId = navigator.geolocation.watchPosition(
    (p) => {
      const lat = p.coords.latitude, lng = p.coords.longitude;
      emit({ status: "ok", lat, lng, accuracy: Math.round(p.coords.accuracy), at: Date.now() });
      if (!lastLookup || dist(lastLookup, { lat, lng }) > 50) lookup(lat, lng);
    },
    (e) => {
      watchId = null;
      emit({ status: e.code === e.PERMISSION_DENIED ? "denied" : "error" });
    },
    { enableHighAccuracy: true, maximumAge: 30_000, timeout: 20_000 },
  );
}


export function refreshLocationLabel() {
  if (state.status === "ok" && state.lat != null && state.lng != null) lookup(state.lat, state.lng);
}

export const getLocation = () => state;
export function subscribeLocation(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}
const SERVER: LocState = { status: "idle" };
export const getServerLocation = () => SERVER;
