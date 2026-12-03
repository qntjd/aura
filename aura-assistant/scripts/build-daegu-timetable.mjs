/**
 * 대구교통공사 "열차시각표" CSV(상선·하선, CP949) → lib/server/transit/data/daegu-line{N}-timetable.json
 *
 *   node scripts/build-daegu-timetable.mjs 1 <하선 CSV> <상선 CSV>
 *
 * CSV 형식: 요일별(평일(하)/토요일(상)…), 역명, 구분(도착/출발), 그다음 열마다 열차 하나.
 *   → 같은 열 = 같은 열차라서, 한 열차를 역마다 따라가며 정확한 도착 시각과 종착역을 알 수 있다.
 * 역 순서는 daegu-line{N}.json(구간정보)의 순서를 따른다. 먼저 build-daegu-line.mjs 를 돌려 둘 것.
 *
 * 출력(용량을 줄이려고 초 단위 정수 배열):
 *   blocks["WEEKDAY|DOWN"] = [ { a: [도착초…], d: [출발초…] }, … ]   역 순서 인덱스, 없으면 -1
 *   자정을 넘는 시각은 24시간을 더해 연속값으로 저장 (예: 00:02 → 24:02 = 86520초)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [line, ...files] = process.argv.slice(2);
if (!line || files.length === 0) {
  console.error("사용법: node scripts/build-daegu-timetable.mjs <호선> <CSV 파일들(상선/하선)>");
  process.exit(1);
}
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = join(root, "lib/server/transit/data");
const lineData = JSON.parse(readFileSync(join(dataDir, `daegu-line${line}.json`), "utf8"));
const stations = lineData.stations;

const norm = (s) => s.replace(/\s+/g, "").replace(/\(.*\)$/, "").replace(/\d+$/, "").replace(/역$/, "");
const stationIndex = (name) => {
  const n = norm(name);
  const i = stations.findIndex((s) => norm(s.name) === n || s.aliases?.some((a) => norm(a) === n));
  if (i < 0) throw new Error(`구간정보에 없는 역: ${name}`);
  return i;
};
const sec = (t) => {
  const m = t.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0) : null;
};
const DAY = { 평일: "WEEKDAY", 토요일: "SAT", 휴일: "HOLIDAY" };
const DIR = { 하: "DOWN", 상: "UP" };

function readCsv(path) {
  const raw = readFileSync(path);
  let text = new TextDecoder("utf-8").decode(raw);
  if (!text.includes("요일별")) text = new TextDecoder("euc-kr").decode(raw);
  return text.trim().split(/\r?\n/).map((l) => l.split(","));
}

const blocks = {};
const N = stations.length;
for (const file of files) {
  const rows = readCsv(file).slice(1).filter((r) => r.length > 3 && r[0].trim());
  // 파일 하나 = 한 방향. 원본에 방향 표기가 잘못된 줄이 섞여 있어서(2호선 하선 휴일이 "(상)") 다수결로 정한다
  const votes = { 상: 0, 하: 0 };
  for (const r of rows) {
    const m = r[0].trim().match(/\((상|하)\)$/);
    if (m) votes[m[1]]++;
  }
  const fileDir = votes.하 >= votes.상 ? "하" : "상";
  const wrong = rows.filter((r) => !r[0].trim().endsWith(`(${fileDir})`)).length;
  if (wrong) console.warn(`  ${file.split(/[\\/]/).pop()}: 방향 표기가 다른 ${wrong}줄을 (${fileDir})으로 보정`);
  const groups = new Map();
  for (const r of rows) {
    const m = r[0].trim().match(/^(평일|토요일|휴일)\((상|하)\)$/);
    if (!m) throw new Error(`알 수 없는 요일별 값: ${r[0]}`);
    const key = `${DAY[m[1]]}|${DIR[fileDir]}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  for (const [key, rs] of groups) {
    const width = Math.max(...rs.map((r) => r.length));
    const trains = [];
    for (let c = 3; c < width; c++) {
      const a = new Array(N).fill(-1);
      const d = new Array(N).fill(-1);
      let any = false;
      for (const r of rs) {
        const t = sec(r[c] ?? "");
        if (t == null) continue;
        const i = stationIndex(r[1]);
        (r[2].trim() === "도착" ? a : d)[i] = t;
        any = true;
      }
      if (!any) continue;
      // 진행 방향 순서대로 보면서 시각이 줄어들면 자정을 넘긴 것 → +24h
      const order = key.endsWith("DOWN") ? [...Array(N).keys()] : [...Array(N).keys()].reverse();
      let last = -1;
      for (const i of order) {
        for (const arr of [a, d]) {
          if (arr[i] < 0) continue;
          while (last >= 0 && arr[i] < last - 6 * 3600) arr[i] += 24 * 3600;
          last = arr[i];
        }
      }
      trains.push({ a, d });
    }
    // 출발역 기준 시각순 정렬
    const firstTime = (t) => Math.min(...t.d.filter((x) => x >= 0), ...t.a.filter((x) => x >= 0));
    trains.sort((x, y) => firstTime(x) - firstTime(y));
    blocks[key] = trains;
    console.log(`${key}: 열차 ${trains.length}편`);
  }
}

const out = join(dataDir, `daegu-line${line}-timetable.json`);
writeFileSync(
  out,
  JSON.stringify({
    line: Number(line),
    sources: files.map((f) => f.split(/[\\/]/).pop()),
    stations: stations.map((s) => s.name),
    blocks,
  }),
);
console.log(`→ ${out}`);
