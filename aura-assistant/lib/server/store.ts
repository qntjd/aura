import "server-only";
import { promises as fs } from "fs";
import path from "path";
import { randomUUID } from "crypto";

//기억 저장
export type Memory = {
  id: string;
  content: string;
  category: string; 
  createdAt: string;
  updatedAt: string;
};
export type StoredMessage = { role: "user" | "assistant"; text: string; at: string };

type Data = {
  memories: Memory[];
  sessions: Record<string, { updatedAt: string; messages: StoredMessage[] }>;
};

const FILE = process.env.AURA_DATA_FILE || path.join(process.cwd(), "data", "aura.json");
const MAX_SESSION_MESSAGES = 40; 
const MAX_SESSIONS = 50;

let cache: Data | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function load(): Promise<Data> {
  if (cache) return cache;
  try {
    const raw = await fs.readFile(FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<Data>;
    cache = { memories: parsed.memories ?? [], sessions: parsed.sessions ?? {} };
  } catch {
    cache = { memories: [], sessions: {} };
  }
  return cache;
}

async function save(d: Data) {
  await fs.mkdir(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(d, null, 2), "utf8");
  await fs.rename(tmp, FILE);
}


function mutate<T>(fn: (d: Data) => T): Promise<T> {
  const run = queue.then(async () => {
    const d = await load();
    const out = fn(d);
    await save(d);
    return out;
  });
  queue = run.catch(() => {});
  return run;
}

const now = () => new Date().toISOString();


export async function listMemories() {
  const d = await load();
  return [...d.memories].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function addMemory(content: string, category = "etc") {
  return mutate((d) => {
    const clean = content.trim().slice(0, 500);
    //중복 내용 갱신 시각만 바꿈
    const dup = d.memories.find((m) => m.content === clean);
    if (dup) {
      dup.updatedAt = now();
      return dup;
    }
    const m: Memory = { id: randomUUID().slice(0, 8), content: clean, category, createdAt: now(), updatedAt: now() };
    d.memories.push(m);
    return m;
  });
}

export function updateMemory(id: string, content: string) {
  return mutate((d) => {
    const m = d.memories.find((x) => x.id === id);
    if (!m) return null;
    m.content = content.trim().slice(0, 500);
    m.updatedAt = now();
    return m;
  });
}

export function deleteMemory(id: string) {
  return mutate((d) => {
    const i = d.memories.findIndex((x) => x.id === id);
    if (i < 0) return null;
    return d.memories.splice(i, 1)[0];
  });
}

export async function searchMemories(query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const all = await listMemories();
  return all.filter((m) => words.some((w) => m.content.toLowerCase().includes(w)));
}

/* ---------------- 대화 기록 ---------------- */
export async function getHistory(sessionId: string, limit = 20) {
  const d = await load();
  return (d.sessions[sessionId]?.messages ?? []).slice(-limit);
}

export function appendHistory(sessionId: string, msgs: { role: "user" | "assistant"; text: string }[]) {
  return mutate((d) => {
    const s = (d.sessions[sessionId] ??= { updatedAt: now(), messages: [] });
    s.messages.push(...msgs.map((m) => ({ ...m, at: now() })));
    s.messages = s.messages.slice(-MAX_SESSION_MESSAGES);
    s.updatedAt = now();
    // 오래된 세션 정리
    const ids = Object.keys(d.sessions).sort((a, b) => d.sessions[b].updatedAt.localeCompare(d.sessions[a].updatedAt));
    ids.slice(MAX_SESSIONS).forEach((id) => delete d.sessions[id]);
  });
}
