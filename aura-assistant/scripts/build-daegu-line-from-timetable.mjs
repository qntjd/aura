/**
 * 구간정보 CSV가 없는 호선(2·3호선)의 역 순서 파일을 열차시각표 하선 CSV에서 만든다.
 *   node scripts/build-daegu-line-from-timetable.mjs 2 <하선 CSV>
 *   → lib/server/transit/data/daegu-line{N}.json  (build-daegu-timetable.mjs 가 이 순서를 쓴다)
 *
 * 하선(하행) CSV는 역이 진행 순서대로 적혀 있어서 그 순서를 그대로 쓴다.
 * 역명 뒤 숫자(환승역 표시: 반월당2, 청라언덕3)는 떼고, 별칭은 아래 ALIASES 에서 붙인다.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [line, file] = process.argv.slice(2);
if (!line || !file) {
  console.error("사용법: node scripts/build-daegu-line-from-timetable.mjs <호선> <하선 CSV>");
  process.exit(1);
}
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// 예전 이름·흔히 부르는 이름 (2026.10 기준)
const ALIASES = {
  청라언덕: ["신남"],
  수성알파시티: ["대공원"],
  대구은행: ["iM뱅크", "아이엠뱅크"],
  경대병원: ["경북대병원"],
  계명대: ["계명대학교"],
  영남대: ["영남대학교"],
  칠곡경대병원: ["칠곡경북대병원"],
  수성못: ["수성유원지"],
  어린이세상: ["어린이회관"],
  서문시장: ["서문"],
  달성공원: ["달성"],
};

const raw = readFileSync(file);
let text = new TextDecoder("utf-8").decode(raw);
if (!text.includes("요일별")) text = new TextDecoder("euc-kr").decode(raw);
const rows = text.trim().split(/\r?\n/).slice(1).map((l) => l.split(",")).filter((r) => /^평일/.test(r[0]?.trim() ?? ""));
const clean = (s) => s.trim().replace(/\d+$/, "").replace(/역$/, "");

const names = [];
for (const r of rows) {
  const n = clean(r[1]);
  if (names[names.length - 1] !== n) names.push(n);
}

// 구간 시간: 평일 첫 번째 "전 구간 운행" 열차의 출발→다음 역 도착
const sec = (t) => {
  const m = (t ?? "").trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0) : null;
};
const width = Math.max(...rows.map((r) => r.length));
let col = -1;
for (let c = 3; c < width && col < 0; c++) {
  if (rows.every((r) => sec(r[c]) != null || (r[2].trim() === "도착" && clean(r[1]) === names[0]) || (r[2].trim() === "출발" && clean(r[1]) === names[names.length - 1]))) col = c;
}
const at = (name, kind) => {
  const r = rows.find((x) => clean(x[1]) === name && x[2].trim() === kind);
  return r && col >= 0 ? sec(r[col]) : null;
};

const stations = names.map((name, i) => {
  const dep = at(name, "출발") ?? at(name, "도착");
  const arrNext = i < names.length - 1 ? at(names[i + 1], "도착") ?? at(names[i + 1], "출발") : null;
  const arr = at(name, "도착");
  return {
    name,
    official: name,
    en: "",
    aliases: ALIASES[name] ?? [],
    dwellSec: arr != null && at(name, "출발") != null ? at(name, "출발") - arr : 0,
    toNextSec: dep != null && arrNext != null ? arrNext - dep : 0,
  };
});

const out = join(root, `lib/server/transit/data/daegu-line${line}.json`);
writeFileSync(out, JSON.stringify({ line: Number(line), source: file.split(/[\\/]/).pop(), stations }, null, 1));
console.log(`${line}호선 ${stations.length}개 역: ${names.join(" ")}\n→ ${out}`);
