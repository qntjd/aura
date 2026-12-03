export type AuraState = "idle" | "listening" | "thinking" | "speaking";

export const bus = {
  state: "idle" as AuraState,
  level: 0,
  form: 1 as 0 | 1,
  panel: false,
  route: false,
  pinned: false,
};

export function setAuraState(s: AuraState) {
  if (!bus.pinned) bus.state = s;
}

export function setAuraLevel(v: number) {
  if (!bus.pinned) bus.level = Math.max(0, Math.min(1, v));
}


export type AuraForm = "brain" | "orb";
const formListeners = new Set<() => void>();
let formInit = false;


export function initAuraForm() {
  if (formInit || typeof window === "undefined") return;
  formInit = true;
  let f = new URLSearchParams(location.search).get("form");
  if (!f) {
    try { f = localStorage.getItem("aura-form"); } catch { f = null; }
  }
  bus.form = f === "brain" ? 0 : 1;
}

export function setAuraForm(f: AuraForm) {
  bus.form = f === "orb" ? 1 : 0;
  try { localStorage.setItem("aura-form", f); } catch { }
  formListeners.forEach((l) => l());
}

export function subscribeForm(l: () => void) {
  initAuraForm();
  formListeners.add(l);
  return () => { formListeners.delete(l); };
}
export const getForm = (): AuraForm => (bus.form === 1 ? "orb" : "brain");
