/**
 * 대구교통공사 홈페이지 "각역 첫차·막차" PDF(텍스트 추출본)와 열차시각표 JSON을 대조한다.
 *   pdftotext -layout 1호선.pdf l1.txt && node scripts/check-daegu-pdf.mjs 1 l1.txt
 * PDF 열 배치는 호선마다 달라서 아래 LAYOUT 에 적어 둠 (1·2·3호선)
 * PDF는 분 단위(초 버림)라서 1분 이내 차이는 같은 것으로 본다.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [line, txtPath] = process.argv.slice(2);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tt = JSON.parse(readFileSync(join(root, `lib/server/transit/data/daegu-line${line}-timetable.json`), "utf8"));
const names = tt.stations;
const norm = (s) => s.replace(/\s+/g, "").replace(/\(.*$/, "").replace(/역$/, "");

// PDF 줄 → 역 이름 + 시각들. 역 이름이 시각 줄 앞에 있거나, 바로 윗줄에 있다
const lines = readFileSync(txtPath, "utf8").split("\n");
const rows = [];
let pendingName = null;
for (const l of lines) {
  const t = l.trim();
  if (!t) continue;
  const tokens = t.split(/\s{2,}/);
  if (t.includes("~")) { pendingName = null; continue; } // 뒤쪽 "운행 간격" 표는 건너뜀
  const isData = /(\d{2}:\d{2}|-)\s+.*\d{2}:\d{2}/.test(t) || /^\d{2}:\d{2}/.test(t) || /^\S+\s+\d{2}:\d{2}(\s+\S+)+$/.test(t);
  if (!isData) {
    const nm = norm(t);
    if (names.some((n) => norm(n) === nm)) pendingName = nm;
    continue;
  }
  let name = null;
  if (!/^(\d{2}:\d{2}|-)$/.test(tokens[0])) name = norm(tokens.shift());
  // 역 이름이 여러 줄이면 시각 줄 앞에 이름의 나머지 "(계명대학교", "검찰청입구)"가 붙는다 → 윗줄 이름 사용
  if (!name || !names.some((n) => norm(n) === name)) name = pendingName;
  pendingName = null;
  const idx = names.findIndex((n) => norm(n) === name);
  if (idx < 0) continue;
  rows.push({ idx, cells: tokens.flatMap((x) => x.split(/\s+/)) });
}

const toSec = (s) => (/^\d{2}:\d{2}$/.test(s) ? Number(s.slice(0, 2)) * 3600 + Number(s.slice(3)) * 60 : null);
const fix = (s) => (s != null && s < 4 * 3600 ? s + 86400 : s); // 00:02 → 24:02
const hm = (s) => (s == null ? "-" : `${String(Math.floor(s / 3600) % 24).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`);

// 시각표에서 같은 값 계산 (평일 기준)
// PDF는 "각역 출발시각 기준(단, 종착역은 도착시각)" → 그 역에서 끝나는 열차는 도착 시각으로 비교
function firstLast(idx, dir) {
  const trains = tt.blocks[`WEEKDAY|${dir}`];
  const all = trains
    .map((t) => ({ dep: t.d[idx] >= 0 ? t.d[idx] : t.a[idx], arr: t.a[idx] >= 0 ? t.a[idx] : t.d[idx], term: terminalOf(t, dir) }))
    .filter((x) => x.dep >= 0);
  const deps = all.filter((x) => x.term !== idx);
  const lineEnd = dir === "DOWN" ? idx === names.length - 1 : idx === 0;
  const pool = lineEnd ? all.map((x) => x.arr) : deps.map((x) => x.dep);
  const first = pool.length ? Math.min(...pool) : null;
  const lastTo = (ti) => {
    const ok = ti === idx ? all.filter((x) => x.term === idx).map((x) => x.arr) : deps.filter((x) => x.term === ti).map((x) => x.dep);
    return ok.length ? Math.max(...ok) : null;
  };
  return { first, lastTo };
}
function terminalOf(t, dir) {
  const has = (i) => t.a[i] >= 0 || t.d[i] >= 0;
  const idxs = names.map((_, i) => i).filter(has);
  return dir === "DOWN" ? Math.max(...idxs) : Math.min(...idxs);
}

const I = (n) => names.findIndex((x) => norm(x) === n);
// PDF 열 순서: [열 위치, 이름, 방향, first|last, 막차 행선지 역]
const LAYOUT = {
  "1": [[0, "하행 첫차", "DOWN", "first"], [1, "하양행 막차", "DOWN", "last", "하양"], [2, "안심행 막차", "DOWN", "last", "안심"], [3, "방촌행 막차", "DOWN", "last", "방촌"],
        [5, "상행 첫차", "UP", "first"], [6, "설화명곡행 막차", "UP", "last", "설화명곡"], [7, "교대행 막차", "UP", "last", "교대"]],
  "2": [[0, "하행 첫차", "DOWN", "first"], [1, "영남대행 막차", "DOWN", "last", "영남대"], [2, "수성구청행 막차", "DOWN", "last", "수성구청"],
        [4, "상행 첫차", "UP", "first"], [5, "문양행 막차", "UP", "last", "문양"], [6, "이곡행 막차", "UP", "last", "이곡"]],
  "3": [[0, "하행 첫차", "DOWN", "first"], [1, "용지행 막차", "DOWN", "last", "용지"],
        [4, "상행 첫차", "UP", "first"], [5, "칠곡경대병원행 막차", "UP", "last", "칠곡경대병원"]],
}[line];
if (!LAYOUT) throw new Error("1·2·3호선만 지원");
const need = Math.max(...LAYOUT.map((x) => x[0])) + 1;

let ok = 0, diff = 0;
const report = [];
for (const r of rows) {
  const c = r.cells;
  if (c.length < need) continue;
  const fl = { DOWN: firstLast(r.idx, "DOWN"), UP: firstLast(r.idx, "UP") };
  for (const [col, label, dir, kind, term] of LAYOUT) {
    const raw = toSec(c[col]);
    const p = dir === "UP" || kind === "last" ? fix(raw) : raw;
    const o = kind === "first" ? fl[dir].first : fl[dir].lastTo(I(term));
    if (p == null && o == null) continue;
    const endHere = kind === "first" ? (dir === "DOWN" ? r.idx === names.length - 1 : r.idx === 0) : I(term) === r.idx;
    if (p == null && endHere) continue; // 종착역 도착 시각은 PDF에 따라 "-"로만 적혀 있음
    const same = p != null && o != null && Math.floor(o / 60) * 60 - p >= -60 && Math.floor(o / 60) * 60 - p <= 60;
    if (same) ok++;
    else { diff++; report.push(`${names[r.idx]} ${label}: PDF ${hm(p)} / 시각표 ${hm(o)}`); }
  }
}
const seen = new Set(rows.map((r) => r.idx));
const missing = names.filter((_, i) => !seen.has(i));
console.log(`PDF 역 ${seen.size}/${names.length}개 대조 · 일치 ${ok} · 차이 ${diff}`);
if (missing.length) console.log(`  (PDF에서 줄을 못 읽은 역: ${missing.join(", ")})`);
report.forEach((x) => console.log("  - " + x));
