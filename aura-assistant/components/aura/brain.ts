import * as THREE from "three";

/* ------------------------------------------------------------------ */
/*  결정적 난수 + 3D 값 노이즈 (주름/고랑 패턴용)                        */
/* ------------------------------------------------------------------ */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash3(x: number, y: number, z: number) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise(x: number, y: number, z: number) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz);
  return (
    l(
      l(l(c(0, 0, 0), c(1, 0, 0), u), l(c(0, 1, 0), c(1, 1, 0), u), v),
      l(l(c(0, 0, 1), c(1, 0, 1), u), l(c(0, 1, 1), c(1, 1, 1), u), v),
      w,
    ) * 2 - 1
  );
}

/** 0~1, 1에 가까울수록 뇌 주름(이랑)의 능선 */
function ridged(x: number, y: number, z: number) {
  let sum = 0, amp = 0.62, f = 1;
  for (let o = 0; o < 3; o++) {
    const n = 1 - Math.abs(valueNoise(x * f + o * 7.1, y * f - o * 3.3, z * f + o * 1.7));
    sum += n * n * n * amp;
    f *= 2.03;
    amp *= 0.5;
  }
  return Math.min(1, sum / 0.95);
}

/* ------------------------------------------------------------------ */
/*  뇌 표면 포인트 클라우드                                              */
/* ------------------------------------------------------------------ */
export type BrainBuffers = {
  position: Float32Array; // 최종(뇌) 위치
  start: Float32Array; // 인트로 시작 위치(흩어진 구 껍질)
  normal: Float32Array; // 표면 바깥 방향
  seed: Float32Array; // 0~1 난수
  ridge: Float32Array; // 0~1 주름 능선 강도 → 밝기
  part: Float32Array; // 0 대뇌, 1 소뇌, 2 뇌간, 3 내부 코어
  count: number;
  cortex: number[]; // 대뇌 표면 포인트 인덱스 (시냅스 아크용)
};

const HEMI = { cx: 0.34, r: new THREE.Vector3(0.64, 0.84, 1.2) };

/** 반구 하나의 표면 점(+법선). side = ±1 */
function hemispherePoint(rand: () => number, side: number) {
  // 구면 균일 방향
  const u = rand() * 2 - 1;
  const th = rand() * Math.PI * 2;
  const s = Math.sqrt(1 - u * u);
  const d = new THREE.Vector3(s * Math.cos(th), u, s * Math.sin(th));

  const p = new THREE.Vector3(d.x * HEMI.r.x, d.y * HEMI.r.y, d.z * HEMI.r.z);
  // 안쪽(정중면) 면은 납작하게 → 두 반구 사이 틈
  if (p.x * side < 0) p.x *= 0.46;
  // 앞쪽(전두엽)은 살짝 좁고 낮게, 뒤쪽(후두엽)은 둥글게
  const front = THREE.MathUtils.smoothstep(p.z, 0.2, 1.2);
  p.x *= 1 - front * 0.18;
  p.y -= front * 0.1;
  // 바닥 평평하게
  if (p.y < -0.42) p.y = -0.42 + (p.y + 0.42) * 0.35;
  // 측두엽: 옆·아래·앞쪽으로 불룩
  const temporal =
    THREE.MathUtils.smoothstep(p.x * side, 0.2, 0.6) *
    (1 - Math.abs(p.z - 0.15) / 0.75) *
    THREE.MathUtils.smoothstep(-p.y, 0.05, 0.4);
  if (temporal > 0) p.y -= temporal * 0.22;
  // 위쪽은 좀 더 둥글게 부풀림
  p.y += Math.max(0, d.y) * 0.08;

  p.x += HEMI.cx * side;

  // 주름 변위
  const n = ridged(p.x * 3.1 + side * 11, p.y * 3.1, p.z * 3.1);
  const normal = p.clone().sub(new THREE.Vector3(HEMI.cx * side, 0, 0)).normalize();
  p.addScaledVector(normal, (n - 0.5) * 0.07);

  // 큰 고랑: 중심고랑(정수리를 옆으로 가로지름), 외측고랑(옆면 대각선)
  const central = Math.abs(p.z - (0.05 - p.y * 0.35));
  const lateral = Math.abs(p.y - (-0.08 + p.z * 0.32)) + Math.max(0, -p.z - 0.4);
  let carve = 1;
  if (central < 0.035 && p.y > -0.1) carve = 0.15;
  if (lateral < 0.03 && p.x * side > 0.45) carve = 0.15;
  // 정중면 근처 윗부분(반구 사이 틈) 가장자리는 조금 어둡게
  const medial = Math.abs(p.x) < 0.1 ? 0.5 : 1;

  return { p, normal, ridge: n, keep: carve * medial };
}

export function buildBrain(count = 22000, seed = 7): BrainBuffers {
  const rand = mulberry32(seed);
  const position = new Float32Array(count * 3);
  const start = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const seedA = new Float32Array(count);
  const ridgeA = new Float32Array(count);
  const part = new Float32Array(count);
  const cortex: number[] = [];

  const put = (i: number, p: THREE.Vector3, n: THREE.Vector3, r: number, pt: number) => {
    position.set([p.x, p.y, p.z], i * 3);
    normal.set([n.x, n.y, n.z], i * 3);
    ridgeA[i] = r;
    part[i] = pt;
    seedA[i] = rand();
    // 흩어진 시작점: 큰 구 껍질 + 약간의 방향 유지
    const dir = p.clone().normalize().lerp(
      new THREE.Vector3(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1).normalize(),
      0.7,
    ).normalize();
    const R = 3.2 + rand() * 3.5;
    start.set([dir.x * R, dir.y * R * 0.8, dir.z * R], i * 3);
  };

  const nCortex = Math.floor(count * 0.8);
  const nCereb = Math.floor(count * 0.1);
  const nStem = Math.floor(count * 0.025);
  let i = 0;

  // 대뇌: 능선 위 점을 더 많이 남기는 rejection sampling → 주름이 선으로 읽힘
  let guard = 0;
  while (i < nCortex && guard++ < count * 40) {
    const side = rand() < 0.5 ? -1 : 1;
    const h = hemispherePoint(rand, side);
    const accept = (0.08 + 0.92 * Math.pow(h.ridge, 2.2)) * h.keep;
    if (rand() > accept) continue;
    put(i, h.p, h.normal, h.ridge, 0);
    cortex.push(i);
    i++;
  }

  // 소뇌: 뒤·아래, 가로 줄무늬
  const cc = new THREE.Vector3(0, -0.5, -0.88);
  const cr = new THREE.Vector3(0.72, 0.3, 0.4);
  guard = 0;
  while (i < nCortex + nCereb && guard++ < count * 40) {
    const u = rand() * 2 - 1, th = rand() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    const d = new THREE.Vector3(s * Math.cos(th), u, s * Math.sin(th));
    if (Math.abs(d.x) < 0.08) d.x *= 2.5; // 가운데 오목
    const p = new THREE.Vector3(d.x * cr.x, d.y * cr.y, d.z * cr.z).add(cc);
    const stripe = 0.5 + 0.5 * Math.sin(p.y * 70 + Math.sin(p.x * 4) * 2);
    if (rand() > 0.15 + 0.85 * stripe * stripe) continue;
    put(i, p, d.clone().normalize(), 0.55 + stripe * 0.4, 1);
    i++;
  }

  // 뇌간
  while (i < nCortex + nCereb + nStem) {
    const t = rand();
    const a = rand() * Math.PI * 2;
    const r = 0.15 - t * 0.04;
    const c = new THREE.Vector3(0, -0.42 - t * 0.78, -0.42 - t * 0.12);
    const n = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    put(i, c.clone().addScaledVector(n, r), n, 0.45, 2);
    i++;
  }

  // 내부 코어: 흐릿한 신경망 안개
  while (i < count) {
    const side = rand() < 0.5 ? -1 : 1;
    const h = hemispherePoint(rand, side);
    const k = Math.pow(rand(), 0.6) * 0.8;
    const p = new THREE.Vector3(HEMI.cx * side, 0, 0).lerp(h.p, k);
    put(i, p, h.normal, 0.15, 3);
    i++;
  }

  return { position, start, normal, seed: seedA, ridge: ridgeA, part, count: i, cortex };
}

/* ------------------------------------------------------------------ */
/*  시냅스 아크: 표면 위 가까운 두 점을 바깥으로 휜 곡선으로 연결          */
/* ------------------------------------------------------------------ */
export function buildSynapses(b: BrainBuffers, arcs = 320, seg = 14, seed = 3) {
  const rand = mulberry32(seed);
  const pos: number[] = [];
  const along: number[] = [];
  const aSeed: number[] = [];
  const P = (k: number) => new THREE.Vector3(b.position[k * 3], b.position[k * 3 + 1], b.position[k * 3 + 2]);

  let made = 0, guard = 0;
  while (made < arcs && guard++ < arcs * 50) {
    const a = b.cortex[Math.floor(rand() * b.cortex.length)];
    const c = b.cortex[Math.floor(rand() * b.cortex.length)];
    const pa = P(a), pc = P(c);
    const dist = pa.distanceTo(pc);
    if (dist < 0.12 || dist > 0.48) continue;
    const mid = pa.clone().add(pc).multiplyScalar(0.5);
    const lift = mid.clone().normalize().multiplyScalar(dist * 0.45);
    const ctrl = mid.add(lift);
    const curve = new THREE.QuadraticBezierCurve3(pa, ctrl, pc);
    const pts = curve.getPoints(seg);
    const s = rand();
    for (let j = 0; j < seg; j++) {
      const p0 = pts[j], p1 = pts[j + 1];
      pos.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
      along.push(j / seg, (j + 1) / seg);
      aSeed.push(s, s);
    }
    made++;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("aAlong", new THREE.Float32BufferAttribute(along, 1));
  g.setAttribute("aSeed", new THREE.Float32BufferAttribute(aSeed, 1));
  return g;
}

/* ------------------------------------------------------------------ */
/*  궤도 링 (HUD 느낌의 점선 고리)                                       */
/* ------------------------------------------------------------------ */
export function buildRings() {
  const rings = [
    { r: 2.05, n: 420, dash: 0.62, tilt: [1.32, 0, 0.18] },
    { r: 2.3, n: 240, dash: 0.35, tilt: [1.05, 0.4, -0.35] },
    { r: 2.62, n: 520, dash: 0.85, tilt: [1.5, -0.2, 0.55] },
  ];
  return rings.map((R, ri) => {
    const pos: number[] = [];
    const angle: number[] = [];
    for (let k = 0; k < R.n; k++) {
      const a = (k / R.n) * Math.PI * 2;
      // 점선: 구간마다 끊김
      const segPhase = (k / R.n) * 24 + ri * 0.3;
      if (segPhase % 1 > R.dash) continue;
      pos.push(Math.cos(a) * R.r, Math.sin(a) * R.r, 0);
      angle.push(a);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("aAngle", new THREE.Float32BufferAttribute(angle, 1));
    return { geometry: g, tilt: new THREE.Euler(...(R.tilt as [number, number, number])), index: ri };
  });
}

/* ------------------------------------------------------------------ */
/*  구체(원자형) 목표 위치: 같은 점들이 뇌 ↔ 구체로 모핑한다              */
/*  대뇌 점 → 위도선 위주의 구 껍질, 소뇌·뇌간 → 핵, 내부 → 안쪽 껍질   */
/* ------------------------------------------------------------------ */
export function buildSphereTargets(b: BrainBuffers, seed = 11) {
  const rand = mulberry32(seed);
  const out = new Float32Array(b.count * 3);
  const LAT = 22;
  for (let i = 0; i < b.count; i++) {
    const part = b.part[i];
    let x: number, y: number, z: number;
    if (part === 0) {
      const R = 1.02 + (rand() - 0.5) * 0.02;
      const th = rand() * Math.PI * 2;
      let u: number;
      if (rand() < 0.72) {
        // 위도선 위에 정렬 → 구조가 읽히는 껍질
        // 둘레가 긴 적도 쪽 위도선에 점을 더 배분 → 극점에 몰리지 않게
        let k = 0;
        do { k = Math.floor(rand() * LAT) + 0.5; } while (rand() > Math.sin((k / LAT) * Math.PI));
        u = Math.cos((k / LAT) * Math.PI) + (rand() - 0.5) * 0.01;
      } else {
        u = rand() * 2 - 1;
      }
      const s = Math.sqrt(Math.max(0, 1 - u * u));
      x = s * Math.cos(th) * R; y = u * R; z = s * Math.sin(th) * R;
    } else if (part === 3) {
      const R = 0.55 + (rand() - 0.5) * 0.08;
      const u = rand() * 2 - 1, th = rand() * Math.PI * 2, s = Math.sqrt(1 - u * u);
      x = s * Math.cos(th) * R; y = u * R; z = s * Math.sin(th) * R;
    } else {
      // 핵: 중심 쪽으로 몰린 덩어리
      const R = 0.27 * Math.cbrt(rand());
      const u = rand() * 2 - 1, th = rand() * Math.PI * 2, s = Math.sqrt(1 - u * u);
      x = s * Math.cos(th) * R; y = u * R; z = s * Math.sin(th) * R;
    }
    out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = z;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  자기력선(쌍극자) 루프: 구체 모드에서 대뇌 점들이 이 선을 따라 흐른다   */
/*  r = L·sin²θ — 핵에서 나와 바깥으로 휘었다 반대 극으로 돌아오는 고리   */
/*  aField = (L, φ, 시작 위상, 흐름 속도)                               */
/* ------------------------------------------------------------------ */
export function buildFieldLines(b: BrainBuffers, seed = 19) {
  const rand = mulberry32(seed);
  const shells = [0.62, 0.78, 0.9, 1.0, 1.08];
  const perShell = 24;
  const lines: { L: number; phi: number; dir: number; bright: number }[] = [];
  shells.forEach((L, si) => {
    for (let k = 0; k < perShell; k++) {
      lines.push({
        L: L * (0.97 + rand() * 0.06),
        phi: ((k + (si % 2) * 0.5) / perShell) * Math.PI * 2 + (rand() - 0.5) * 0.08,
        dir: rand() < 0.5 ? -1 : 1,
        bright: 0.55 + rand() * 0.45,
      });
    }
  });
  const field = new Float32Array(b.count * 4);
  for (let i = 0; i < b.count; i++) {
    const l = lines[Math.floor(rand() * lines.length)];
    field[i * 4] = l.L;
    field[i * 4 + 1] = l.phi + (rand() - 0.5) * 0.015;
    field[i * 4 + 2] = rand();
    field[i * 4 + 3] = l.dir * (0.025 + rand() * 0.03) * l.bright;
  }
  return field;
}
