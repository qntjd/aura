"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { buildBrain, buildFieldLines, buildRings, buildSphereTargets, buildSynapses } from "./brain";
import { bus, initAuraForm, type AuraState } from "@/lib/bus";

/* ------------------------------------------------------------------ */
/*  상태별 연출 값 — 색은 선형 0~1 범위, 밝기는 블룸이 담당             */
/* ------------------------------------------------------------------ */
type Look = {
  a: string; b: string; hi: string;
  listen: number; swirl: number; speak: number; breath: number;
  rot: number; synapse: number; bloom: number; core: number;
};
const LOOKS: Record<AuraState, Look> = {
  idle: { a: "#1c8fe6", b: "#5b4dff", hi: "#a9e6ff", listen: 0, swirl: 0, speak: 0, breath: 1, rot: 0.11, synapse: 0.35, bloom: 0.62, core: 0.09 },
  listening: { a: "#12c9f0", b: "#00d6a0", hi: "#8ff4ff", listen: 1, swirl: 0, speak: 0, breath: 0.4, rot: 0.06, synapse: 0.55, bloom: 0.62, core: 0.11 },
  thinking: { a: "#7a4dff", b: "#e636c0", hi: "#f0a8ff", listen: 0, swirl: 1, speak: 0, breath: 0.2, rot: 0.34, synapse: 1, bloom: 0.68, core: 0.12 },
  speaking: { a: "#f2902a", b: "#ff4f38", hi: "#ffc978", listen: 0, swirl: 0, speak: 1, breath: 0.3, rot: 0.13, synapse: 0.7, bloom: 0.62, core: 0.12 },
};

const T_INTRO = 2.4; // 점들이 모여 뇌가 되는 시간
const T_RINGS = 1.1; // 궤도 링이 그려지기 시작
const T_SYN = 1.9; // 시냅스 신호 시작

/* ------------------------------------------------------------------ */
const pointsVert = /* glsl */ `
uniform float uTime, uIntro, uAmp, uListen, uSwirl, uSpeak, uBreath, uSize, uPR, uMorph;
uniform vec3 uColA, uColB, uColHi;
attribute vec3 aStart;
attribute vec3 aSphere;
attribute vec4 aField;
attribute vec3 aNormal;
attribute float aSeed, aRidge, aPart;
varying vec3 vColor;
varying float vAlpha;

float easeOut(float x){ x = clamp(x, 0.0, 1.0); return 1.0 - pow(1.0 - x, 3.0); }

void main(){
  float delay = aSeed * 0.42 + (aPart > 2.5 ? 0.18 : 0.0);
  float k = easeOut((uIntro - delay) / 0.58);

  // 뇌 ↔ 구체 모핑: 점마다 시차를 두고 출렁이며 이동
  float mk = smoothstep(aSeed * 0.35, aSeed * 0.35 + 0.65, uMorph);
  // 구체: 대뇌 점은 자기력선 고리를 따라 계속 흐르고, 나머지는 핵/안쪽 껍질
  float flow = uTime * aField.w * (1.0 + uSwirl * 2.0 + uAmp * 1.5);
  float th = mix(0.16, 2.9816, fract(aField.z + flow));
  float rr = aField.x * pow(sin(th), 0.55) * (1.0 + uAmp * 0.12);   // 둥글게 부푼 고리 → 구체 실루엣
  vec3 fieldPos = vec3(rr * sin(th) * cos(aField.y), rr * cos(th), rr * sin(th) * sin(aField.y));
  float ct = cos(0.32), st = sin(0.32);                    // 축을 살짝 기울임
  fieldPos.yz = vec2(ct * fieldPos.y - st * fieldPos.z, st * fieldPos.y + ct * fieldPos.z);
  vec3 orbPos = aPart < 0.5 ? fieldPos : aSphere;
  vec3 target = mix(position, orbPos, mk);
  target += normalize(target + 0.001) * sin(mk * 3.14159) * 0.35 * (0.5 + aSeed);
  vec3 nrm = normalize(mix(aNormal, normalize(orbPos + 0.001), mk));
  vec3 p = mix(aStart, target, k);
  float sw = (1.0 - k) * 2.4;                       // 날아오며 휘감기
  p.xz = mat2(cos(sw), -sin(sw), sin(sw), cos(sw)) * p.xz;

  float r = length(target);
  vec3 q = target;

  // 대기: 숨쉬기
  p += nrm * sin(uTime * 1.3 + aSeed * 6.283) * 0.006;
  p *= 1.0 + sin(uTime * 0.9) * 0.012 * uBreath;

  // 듣기: 마이크 크기에 따라 표면이 물결침
  float wave = sin(r * 9.0 - uTime * 7.0 + aSeed * 0.8);
  p += nrm * wave * uListen * (0.01 + uAmp * 0.08) * (0.4 + aRidge);

  // 말하기: 중심에서 바깥으로 퍼지는 파동
  float shell = fract(uTime * 0.55);
  float ring = exp(-pow((r / 1.45 - shell) * 7.0, 2.0)) * uSpeak;
  float shell2 = fract(uTime * 0.55 + 0.5);
  ring += exp(-pow((r / 1.45 - shell2) * 7.0, 2.0)) * uSpeak * 0.6;
  p += nrm * ring * (0.025 + uAmp * 0.09);

  // 생각: 앞뒤로 훑는 띠 + 나선 신호
  float front = sin(uTime * 1.7) * 1.25;
  float band = exp(-pow((q.z - front) * 4.5, 2.0)) * uSwirl;
  float spiral = pow(0.5 + 0.5 * sin(atan(q.y, q.x) * 3.0 + q.z * 5.0 - uTime * 4.0), 10.0) * uSwirl;
  p += nrm * band * 0.025;

  // 반짝임 (뉴런 발화)
  float rate = 0.986 - uSwirl * 0.035 - uAmp * 0.02;
  float spark = step(rate, fract(aSeed * 97.13 + floor(uTime * 7.0 + aSeed * 5.0) * 0.618));

  float hi = band * 0.45 + spiral * 0.4 + ring * 0.55 + spark * 0.7
           + uListen * max(wave, 0.0) * uAmp * 0.45;

  vec3 col = mix(uColA, uColB, clamp(smoothstep(0.15, 1.0, aRidge) * 0.75 + 0.18 * sin(q.y * 2.2 + uTime * 0.5), 0.0, 1.0));
  col = mix(col, uColHi, clamp(hi, 0.0, 1.0));
  vColor = col;

  float base = aPart > 2.5 ? 0.16 : (0.22 + 0.78 * aRidge);
  // 구체일 때: 핵(소뇌·뇌간 점)은 밝게, 껍질은 고르게
  float orbBase = aPart > 2.5 ? 0.12 : (aPart > 0.5 ? 0.85 : (0.32 + 0.4 * aRidge) * (0.55 + 0.45 * sin(th)));
  base = mix(base, orbBase, mk);
  vAlpha = base * (0.6 + min(hi, 1.2) * 0.7);
  vAlpha *= smoothstep(0.0, 0.2, uIntro - delay * 0.4);       // 처음 0.3초 안에 이미 보이게
  vAlpha *= 1.0 + (1.0 - k) * 0.5;                              // 날아오는 동안 살짝 더 밝게

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = uSize * uPR * (0.55 + aRidge * 0.55 + min(hi, 1.0) * 0.3) / -mv.z;
}
`;

const pointsFrag = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main(){
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.05, d);
  a *= a;
  gl_FragColor = vec4(vColor, a * vAlpha);
}
`;

const synVert = /* glsl */ `
attribute float aAlong, aSeed;
varying float vAlong, vSeed;
void main(){
  vAlong = aAlong; vSeed = aSeed;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;
const synFrag = /* glsl */ `
uniform float uTime, uAct, uOn;
uniform vec3 uCol, uHi;
varying float vAlong, vSeed;
void main(){
  float speed = 0.35 + vSeed * 0.9 + uAct * 0.6;
  float head = fract(uTime * speed * 0.5 + vSeed * 7.0) * 1.4 - 0.2;
  float d = vAlong - head;
  float glow = exp(-pow(d * 16.0, 2.0));
  float trail = step(d, 0.0) * smoothstep(-0.3, 0.0, d) * 0.35;
  float gate = step(0.62 - uAct * 0.45, fract(vSeed * 13.7 + floor(uTime * 0.45 + vSeed * 3.0) * 0.37));
  float a = (0.02 + (glow * 0.8 + trail) * gate) * uOn * (0.35 + uAct * 0.5);
  vec3 c = mix(uCol, uHi, glow);
  gl_FragColor = vec4(c, a);
}
`;

const ringVert = /* glsl */ `
uniform float uTime, uDraw, uSpeed, uPR;
attribute float aAngle;
varying float vA;
void main(){
  float u = aAngle / 6.28318;
  float drawn = step(u, uDraw);
  float comet = pow(0.5 + 0.5 * cos(aAngle - uTime * uSpeed), 18.0);
  vA = drawn * (0.24 + comet * 0.7);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = (2.2 + comet * 3.0) * uPR * 3.0 / -mv.z;
}
`;
const ringFrag = /* glsl */ `
uniform vec3 uCol, uHi;
varying float vA;
void main(){
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.0, d);
  gl_FragColor = vec4(mix(uCol, uHi, clamp(vA - 0.2, 0.0, 1.0)), a * vA);
}
`;

/* ------------------------------------------------------------------ */
function glowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, "rgba(255,255,255,1)");
  grd.addColorStop(0.25, "rgba(255,255,255,0.35)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export type LayoutMode = "wide" | "narrow";

export default function AuraScene({ onFail }: { onFail?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const failRef = useRef(onFail);
  useEffect(() => {
    failRef.current = onFail;
  }, [onFail]);

  useEffect(() => {
    const host = ref.current!;
    const fail = () => failRef.current?.();
    const params = new URLSearchParams(location.search);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const pinT = params.get("t");
    let T = reduce ? 10 : 0;
    let frozen = false;
    if (pinT !== null) {
      T = parseFloat(pinT) || 0;
      frozen = true;
      const w = window as unknown as { __pinT: (v: number) => void; __pinState: (s: AuraState, a: number) => void };
      w.__pinT = (v) => (T = v);
      // 연출 영상 캡처용: 고정 상태에서 비서 상태와 음성 크기를 바꾼다
      w.__pinState = (s, a) => { bus.state = s; bus.level = a; bus.pinned = true; };
    }
    initAuraForm();
    const smoothPin = params.get("smooth") === "1";
    if (params.get("panel") === "1") bus.panel = true;
    if (params.get("route")) bus.route = true;
    const pinState = params.get("state") as AuraState | null;
    if (pinState && pinState in LOOKS) {
      bus.state = pinState;
      bus.level = parseFloat(params.get("amp") ?? "0.6");
      bus.pinned = true;
    }

    /* 렌더러 */
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: "high-performance" });
    } catch {
      fail();
      return;
    }
    const coarse = matchMedia("(pointer: coarse)").matches;
    const PR = Math.min(devicePixelRatio, coarse ? 1.5 : 2);
    renderer.setPixelRatio(PR);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.85;
    renderer.setClearColor(0x03050a, 1);
    host.appendChild(renderer.domElement);
    renderer.domElement.style.display = "block";

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 100);
    camera.position.set(0, 0.25, 6.4);

    /* 뇌 */
    const B = buildBrain(coarse ? 15000 : 22000);
    const gBrain = new THREE.BufferGeometry();
    gBrain.setAttribute("position", new THREE.BufferAttribute(B.position, 3));
    gBrain.setAttribute("aStart", new THREE.BufferAttribute(B.start, 3));
    gBrain.setAttribute("aSphere", new THREE.BufferAttribute(buildSphereTargets(B), 3));
    gBrain.setAttribute("aField", new THREE.BufferAttribute(buildFieldLines(B), 4));
    gBrain.setAttribute("aNormal", new THREE.BufferAttribute(B.normal, 3));
    gBrain.setAttribute("aSeed", new THREE.BufferAttribute(B.seed, 1));
    gBrain.setAttribute("aRidge", new THREE.BufferAttribute(B.ridge, 1));
    gBrain.setAttribute("aPart", new THREE.BufferAttribute(B.part, 1));

    const look0 = LOOKS[bus.state];
    const U = {
      uTime: { value: 0 }, uIntro: { value: 0 }, uAmp: { value: 0 },
      uListen: { value: look0.listen }, uSwirl: { value: look0.swirl }, uSpeak: { value: look0.speak }, uBreath: { value: look0.breath },
      uSize: { value: coarse ? 15 : 17 }, uPR: { value: PR }, uMorph: { value: bus.form === 1 && bus.state !== "thinking" ? 1 : 0 },
      uColA: { value: new THREE.Color(look0.a) }, uColB: { value: new THREE.Color(look0.b) }, uColHi: { value: new THREE.Color(look0.hi) },
    };
    const mBrain = new THREE.ShaderMaterial({
      uniforms: U, vertexShader: pointsVert, fragmentShader: pointsFrag,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const brain = new THREE.Points(gBrain, mBrain);
    brain.frustumCulled = false;

    const pivot = new THREE.Group(); // 기울기/마우스
    const spin = new THREE.Group(); // 자전
    pivot.add(spin);
    spin.add(brain);
    scene.add(pivot);
    pivot.rotation.x = 0.16;

    /* 시냅스 */
    const gSyn = buildSynapses(B);
    const SU = {
      uTime: U.uTime, uAct: { value: look0.synapse }, uOn: { value: 0 },
      uCol: { value: new THREE.Color(look0.a) }, uHi: { value: new THREE.Color(look0.hi) },
    };
    const mSyn = new THREE.ShaderMaterial({
      uniforms: SU, vertexShader: synVert, fragmentShader: synFrag,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const syn = new THREE.LineSegments(gSyn, mSyn);
    syn.frustumCulled = false;
    spin.add(syn);

    /* 궤도 링 */
    const ringObjs = buildRings().map((R) => {
      const m = new THREE.ShaderMaterial({
        uniforms: {
          uTime: U.uTime, uDraw: { value: 0 }, uSpeed: { value: [0.9, -1.4, 0.6][R.index] }, uPR: U.uPR,
          uCol: { value: new THREE.Color(look0.a) }, uHi: { value: new THREE.Color(look0.hi) },
        },
        vertexShader: ringVert, fragmentShader: ringFrag,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const pts = new THREE.Points(R.geometry, m);
      pts.frustumCulled = false;
      const holder = new THREE.Group();
      holder.rotation.copy(R.tilt);
      holder.add(pts);
      pivot.add(holder);
      return { pts, m, holder, spinRate: [0.05, -0.08, 0.03][R.index] };
    });

    /* 코어 글로우 (약하게) */
    const glowTex = glowTexture();
    const core = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTex, color: new THREE.Color(look0.a), transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    core.scale.setScalar(4.4);
    pivot.add(core);

    /* 떠다니는 먼지 */
    const DUST = coarse ? 400 : 650;
    const dPos = new Float32Array(DUST * 3);
    for (let i = 0; i < DUST; i++) {
      const r = 3 + Math.random() * 9;
      const a = Math.random() * Math.PI * 2, u = Math.random() * 2 - 1, s = Math.sqrt(1 - u * u);
      dPos.set([Math.cos(a) * s * r, u * r * 0.6, Math.sin(a) * s * r - 2], i * 3);
    }
    const gDust = new THREE.BufferGeometry();
    gDust.setAttribute("position", new THREE.BufferAttribute(dPos, 3));
    const mDust = new THREE.PointsMaterial({
      size: 0.035, color: 0x6c86b8, transparent: true, opacity: 0.22,
      depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true,
    });
    const dust = new THREE.Points(gDust, mDust);
    scene.add(dust);

    /* 후처리 */
    const composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), look0.bloom, 0.5, 0.42);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());

    /* 레이아웃: 넓은 화면은 오른쪽 대화 패널을 피해 왼쪽, 좁은 화면은 위쪽 */
    /* 레이아웃: 패널이 닫혀 있으면 화면 중앙, 열리면 패널을 피해 이동 (k: 0 닫힘 ~ 1 열림) */
    let panelK = bus.panel ? 1 : 0;
    let routeK = bus.route ? 1 : 0; // 경로 카드: 구체를 작게 줄여 비켜 둔다
    const applyView = () => {
      const w = innerWidth, h = innerHeight;
      const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const L = THREE.MathUtils.lerp;
      let ox: number, oy: number, z: number;
      if (w >= 1024) {
        const panel = Math.min(440, w * 0.34) + 24;
        ox = L(0, panel / 2, panelK);
        oy = h * 0.07;
        const zClosed = Math.max(6.4, 1.55 / (tan * camera.aspect));
        const zOpen = Math.max(6.4, 1.55 / (tan * ((w - panel) / h)));
        z = L(zClosed, zOpen, panelK);
        // 경로 카드는 오른쪽(대화 패널이 열려 있으면 그 왼쪽) → 구체는 왼쪽에 절반 크기
        const card = 400 + (bus.panel ? panel : 0) + w * 0.06;
        ox = L(ox, Math.min(card / 2 + w * 0.08, w * 0.36), routeK);
        oy = L(oy, h * 0.02, routeK);
        z = L(z, zClosed * 1.9, routeK);
      } else {
        // 닫힘: 상태 문구 위 중앙 / 열림: 헤더와 대화 시트 사이 위쪽에 작게
        ox = 0;
        oy = L(h * 0.09, h * 0.28, panelK);
        const zClosed = Math.max(7, 1.35 / (tan * camera.aspect * 0.8));
        const zOpen = Math.max(9, 1.3 / (tan * camera.aspect * 0.6), 1.3 / (tan * 0.27));
        z = L(zClosed, zOpen, panelK);
        // 경로 카드는 아래 시트 → 구체는 맨 위에 작게
        oy = L(oy, h * 0.385, routeK);
        z = L(z, zOpen * 1.35, routeK);
      }
      camera.setViewOffset(w, h, ox, oy, w, h);
      camera.position.z = z;
      camera.updateProjectionMatrix();
    };
    const resize = () => {
      const w = innerWidth, h = innerHeight;
      renderer.setSize(w, h);
      composer.setSize(w, h);
      bloom.resolution.set(w, h);
      camera.aspect = w / h;
      applyView();
    };
    resize();
    addEventListener("resize", resize);

    /* 포인터 기울기 */
    const pointer = { x: 0, y: 0 };
    const onMove = (e: PointerEvent) => {
      pointer.x = e.clientX / innerWidth - 0.5;
      pointer.y = e.clientY / innerHeight - 0.5;
    };
    addEventListener("pointermove", onMove);

    /* HUD (state 없이 textContent) */
    const hudSig = document.getElementById("hud-signal");
    const hudMode = document.getElementById("hud-mode");
    let lastSig = "", lastMode = "";

    let lost = false;
    const onLost = (e: Event) => { e.preventDefault(); lost = true; fail(); };
    renderer.domElement.addEventListener("webglcontextlost", onLost);

    const tmpA = new THREE.Color(), tmpB = new THREE.Color(), tmpH = new THREE.Color();
    let amp = 0;
    const YAW = 1.45;
    let yawPhase = 0;
    let curRot = look0.rot;
    let raf = 0;
    let last = performance.now();

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (lost || document.hidden) { last = now; return; }
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!frozen) T += dt;

      const look = LOOKS[bus.state];
      const f = 1 - Math.exp(-dt * 4.5);
      const fFast = 1 - Math.exp(-dt * (bus.level > amp ? 18 : 6));
      // ?smooth=1 이면 고정 모드에서도 1/14초 단위로 보간 (프레임 캡처용)
      const stepF = frozen ? (smoothPin ? 1 - Math.exp(-(1 / 14) * 4.5) : 1) : f;
      amp += (bus.level - amp) * (frozen ? (smoothPin ? 0.6 : 1) : fFast);

      // 상태 보간
      U.uListen.value += (look.listen - U.uListen.value) * stepF;
      U.uSwirl.value += (look.swirl - U.uSwirl.value) * stepF;
      U.uSpeak.value += (look.speak - U.uSpeak.value) * stepF;
      U.uBreath.value += (look.breath - U.uBreath.value) * stepF;
      U.uColA.value.lerp(tmpA.set(look.a), stepF);
      U.uColB.value.lerp(tmpB.set(look.b), stepF);
      U.uColHi.value.lerp(tmpH.set(look.hi), stepF);
      SU.uAct.value += (look.synapse - SU.uAct.value) * f;
      SU.uCol.value.copy(U.uColA.value);
      SU.uHi.value.copy(U.uColHi.value);

      const pk = bus.panel ? 1 : 0;
      const rk = bus.route ? 1 : 0;
      if (Math.abs(pk - panelK) > 0.0005 || Math.abs(rk - routeK) > 0.0005) {
        const e = frozen ? 1 : 1 - Math.exp(-dt * 5);
        panelK += (pk - panelK) * e;
        routeK += (rk - routeK) * e;
        applyView();
      }

      U.uTime.value = T;
      U.uIntro.value = T / T_INTRO;
      U.uAmp.value = amp;
      // 구체 모드라도 생각하는 동안은 뇌로 모였다가, 끝나면 다시 구체로
      const morphTarget = bus.form === 1 && bus.state !== "thinking" ? 1 : 0;
      const morphRate = morphTarget < U.uMorph.value ? 2.6 : 1.8;
      U.uMorph.value += (morphTarget - U.uMorph.value) * (frozen && !smoothPin ? 1 : 1 - Math.exp(-dt * morphRate));
      const morph = U.uMorph.value;
      SU.uOn.value = THREE.MathUtils.smoothstep(T, T_SYN, T_SYN + 0.8) * Math.max(0, 1 - morph * 1.6);

      // 링 그려지기 + 회전
      const draw = THREE.MathUtils.smoothstep(T, T_RINGS, T_RINGS + 1.2);
      ringObjs.forEach((r, i) => {
        r.m.uniforms.uDraw.value = Math.min(1, draw * 1.05 - i * 0.03);
        r.m.uniforms.uCol.value.copy(U.uColA.value);
        r.m.uniforms.uHi.value.copy(U.uColHi.value);
        r.pts.rotation.z = T * r.spinRate * (1 + U.uSwirl.value * 2.5) * (1 + morph * 2);
        // 구체일 때 링이 전자 궤도처럼 안쪽으로 조여짐
        r.holder.scale.setScalar(1 - morph * (0.2 + i * 0.04));
      });

      // 코어
      const coreOn = THREE.MathUtils.smoothstep(T, 1.6, 2.6);
      const coreMat = core.material as THREE.SpriteMaterial;
      coreMat.color.copy(U.uColA.value);
      coreMat.opacity = coreOn * (look.core + amp * 0.05 + Math.sin(T * 1.3) * 0.015);
      core.scale.setScalar(4.2 + amp * 0.6);

      // 자전·기울기
      // 정면은 두 덩어리로 보여 뇌로 안 읽힌다 → 옆모습 기준으로 좌우로 천천히 흔든다
      if (frozen) yawPhase = T * look.rot * 2;
      else yawPhase += dt * curRot * 2;
      curRot += (look.rot - curRot) * f;
      const introSwing = (1 - THREE.MathUtils.smoothstep(T, 0, T_INTRO)) * 1.2;
      spin.rotation.y = YAW + Math.sin(yawPhase) * 0.5 - introSwing;
      pivot.rotation.x += (0.16 + pointer.y * 0.22 - pivot.rotation.x) * f;
      pivot.rotation.z += (-pointer.x * 0.08 - pivot.rotation.z) * f;
      pivot.position.y = Math.sin(T * 0.8) * 0.04;
      dust.rotation.y = T * 0.01;

      // 블룸: 상태별 + 음성 크기만큼 살짝
      bloom.strength += (look.bloom + amp * 0.12 - bloom.strength) * stepF;

      composer.render();

      // HUD
      const sig = amp.toFixed(2);
      if (sig !== lastSig && hudSig) { hudSig.textContent = sig; lastSig = sig; }
      const mode = bus.state.toUpperCase();
      if (mode !== lastMode && hudMode) { hudMode.textContent = mode; lastMode = mode; }
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      removeEventListener("resize", resize);
      removeEventListener("pointermove", onMove);
      renderer.domElement.removeEventListener("webglcontextlost", onLost);
      [gBrain, gSyn, gDust].forEach((g) => g.dispose());
      [mBrain, mSyn, mDust, core.material].forEach((m) => m.dispose());
      ringObjs.forEach((r) => { r.pts.geometry.dispose(); r.m.dispose(); });
      glowTex.dispose();
      composer.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return <div ref={ref} aria-hidden className="fixed inset-0 z-0" />;
}
