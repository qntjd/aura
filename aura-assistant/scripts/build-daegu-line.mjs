/**
 * 대구교통공사 "역 구간정보" CSV(CP949) → lib/server/transit/data/daegu-line{N}.json
 *
 *   node scripts/build-daegu-line.mjs 1 scripts/daegu-line1-sections.csv
 *
 * 공공데이터포털 데이터는 1년에 한 번 갱신되니, 새 CSV를 받으면 이 스크립트만 다시 돌리면 된다.
 * 별칭(예: "경북대입구" → 신천)은 data/daegu-line{N}-names.json 에서 가져온다.
 *
 * CSV 열: 역코드, 역종류, 역명, …, 상행키로, 하행키로, 정차시간, 상행시간, 하행시간, 회차여부, …
 *   하행시간 = 이 역 → 다음 역(하행 방향) 소요 시간, 상행시간 = 이 역 → 이전 역 소요 시간
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [line, csvPath] = process.argv.slice(2);
if (!line || !csvPath) {
  console.error("사용법: node scripts/build-daegu-line.mjs <호선> <CSV 경로>");
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = join(root, "lib/server/transit/data");
const raw = readFileSync(csvPath);
// 공공데이터 CSV는 대부분 CP949(EUC-KR). UTF-8로 저장된 파일이면 그대로 읽는다
let text = new TextDecoder("utf-8", { fatal: false }).decode(raw);
if (!text.includes("역명")) text = new TextDecoder("euc-kr").decode(raw);

const rows = text.trim().split(/\r?\n/).map((l) => l.split(",").map((c) => c.trim()));
const header = rows[0];
const col = (name) => {
  const i = header.findIndex((h) => h.replace(/\s/g, "") === name);
  if (i < 0) throw new Error(`열을 찾을 수 없음: ${name}`);
  return i;
};
const C = {
  code: col("역코드"), kind: col("역종류"), name: col("역명"),
  km: col("상_하행별정보(km)"), dwell: col("정차시간"),
  up: col("상행시간"), down: col("하행시간"), turn: col("회차여부"),
};
const sec = (hms) => {
  const [h, m, s] = (hms || "0:0:0").split(":").map(Number);
  return (h || 0) * 3600 + (m || 0) * 60 + (s || 0);
};

const namesFile = join(dataDir, `daegu-line${line}-names.json`);
const names = existsSync(namesFile) ? JSON.parse(readFileSync(namesFile, "utf8")) : {};

const stations = rows
  .slice(1)
  .filter((r) => r[C.kind] === "일반역") // 차량기지 제외
  .map((r) => {
    const csvName = r[C.name];
    const base = csvName.replace(/\d+$/, ""); // 환승역 "반월당1" → "반월당"
    const info = names[base] ?? {};
    return {
      code: r[C.code],
      name: base,
      official: info.official ?? base,
      en: info.en ?? "",
      aliases: info.aliases ?? [],
      km: Number(r[C.km]),
      dwellSec: sec(r[C.dwell]),
      toNextSec: sec(r[C.down]), // 하행 방향 다음 역까지
      turnback: r[C.turn] === "Y",
    };
  })
  .sort((a, b) => a.km - b.km);

const missing = Object.keys(names).filter((n) => !stations.some((s) => s.name === n));
if (missing.length) console.warn("이름 목록에는 있는데 구간정보에 없는 역:", missing.join(", "));

const out = join(dataDir, `daegu-line${line}.json`);
writeFileSync(out, JSON.stringify({ line: Number(line), source: csvPath.split(/[\\/]/).pop(), stations }, null, 1));
console.log(`${stations.length}개 역 → ${out}`);
