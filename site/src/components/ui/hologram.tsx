import { useEffect, useRef, useState } from "react";
import type * as THREE from "three";

/**
 * A holographic bust. The face is a 3D mesh (478 landmarks measured from a photo) wearing a duotone scan of that photo's skin texture;
 * hair, blazer and shirt are stylised primitives.
 * Faceted low-poly surfaces with a hologram shader (rim light, scan lines, a sweeping band,
 * dithered dissolve at the base) plus wireframe edges. It blinks, breathes, looks at the pointer,
 * and spins when dragged. Skill tags orbit it. Three.js loads only when the panel nears the screen,
 * and the render loop stops while it is off screen. Reduced motion gets one still frame.
 */

const VERT = /* glsl */ `
uniform float uTime;
uniform float uGlitch;
varying vec3 vW;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  float row = floor(w.y * 14.0);
  float g = step(0.55, fract(sin(row * 12.9 + floor(uTime * 18.0)) * 4375.5)) * uGlitch;
  w.x += g * 0.14 * (fract(sin(row * 3.1) * 999.0) - 0.5) * 2.0;
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const VERT_UV = /* glsl */ `
uniform float uTime;
uniform float uGlitch;
varying vec3 vW;
varying vec2 vUv;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  float row = floor(w.y * 14.0);
  float g = step(0.55, fract(sin(row * 12.9 + floor(uTime * 18.0)) * 4375.5)) * uGlitch;
  w.x += g * 0.14 * (fract(sin(row * 3.1) * 999.0) - 0.5) * 2.0;
  vW = w.xyz;
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const FRAG_FACE = /* glsl */ `
uniform sampler2D uMap;
uniform float uTime;
uniform float uPulse;
varying vec3 vW;
varying vec2 vUv;
void main() {
  vec3 n = normalize(cross(dFdx(vW), dFdy(vW)));
  vec3 V = normalize(cameraPosition - vW);
  float fres = pow(1.0 - abs(dot(n, V)), 2.0);
  vec3 tx = texture2D(uMap, vUv).rgb;
  float L = pow(dot(tx, vec3(0.299, 0.587, 0.114)), 0.8) * 0.92 + 0.06;
  vec3 deep = vec3(0.03, 0.13, 0.22);
  vec3 mid = vec3(0.10, 0.52, 0.70);
  vec3 hi = vec3(0.80, 0.99, 1.0);
  vec3 c = L < 0.5 ? mix(deep, mid, L * 2.0) : mix(mid, hi, (L - 0.5) * 2.0);
  c = mix(c, tx * vec3(0.6, 1.0, 1.15), 0.2);
  float lam = 0.78 + 0.22 * max(dot(n, normalize(vec3(-0.5, 0.8, 0.7))), 0.0);
  float scanl = 0.94 + 0.06 * sin(vW.y * 95.0 - uTime * 2.0);
  float y0 = mix(1.2, -0.3, fract(uTime * 0.12));
  float band = smoothstep(0.08, 0.0, abs(vW.y - y0));
  c = c * lam * scanl + vec3(0.1, 0.55, 0.75) * fres * 0.3 + vec3(0.5, 0.95, 1.0) * band * 0.35 + vec3(0.2, 0.7, 0.9) * uPulse * 0.25;
  c *= 0.97 + 0.03 * sin(uTime * 40.0);
  gl_FragColor = vec4(c, 0.97);
}
`;

const FRAG_BODY = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uGlow;
uniform float uOpacity;
varying vec3 vW;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec3 n = normalize(cross(dFdx(vW), dFdy(vW)));
  vec3 V = normalize(cameraPosition - vW);
  float nd = abs(dot(n, V));
  float fres = pow(1.0 - nd, 2.2);
  float lam = 0.25 + 0.75 * max(dot(n, normalize(vec3(-0.5, 0.8, 0.7))), 0.0);
  float scanl = 0.82 + 0.18 * sin(vW.y * 110.0 - uTime * 2.5);
  float y0 = mix(1.0, -2.0, fract(uTime * 0.12));
  float band = smoothstep(0.09, 0.0, abs(vW.y - y0));
  float fade = smoothstep(-2.0, -1.15, vW.y);
  if (fade < hash(gl_FragCoord.xy)) discard;
  vec3 c = uColor * (0.16 + lam * 0.55) + uColor * fres * 1.1 + vec3(0.6, 1.0, 1.0) * band * 0.45 + uColor * uGlow;
  c *= scanl * (0.97 + 0.03 * sin(uTime * 40.0));
  gl_FragColor = vec4(c, 0.9 * uOpacity);
}
`;

const FRAG_LINE = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uOpacity;
varying vec3 vW;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  float fade = smoothstep(-2.0, -1.15, vW.y);
  if (fade < hash(gl_FragCoord.xy)) discard;
  float y0 = mix(1.0, -2.0, fract(uTime * 0.12));
  float band = smoothstep(0.14, 0.0, abs(vW.y - y0));
  gl_FragColor = vec4(uColor * (0.8 + band * 1.2), (0.3 + band * 0.5) * uOpacity);
}
`;

const FRAG_GLOW = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
varying vec3 vW;
void main() {
  float a = smoothstep(2.2, -1.9, vW.y) * smoothstep(-2.1, -1.6, vW.y) * 0.10;
  a *= 0.8 + 0.2 * sin(uTime * 2.0 + vW.y * 6.0);
  gl_FragColor = vec4(uColor, a);
}
`;

const CHIPS = [
  { k: "Studying", v: "B.Tech CE · Year 4", d: "K.J. Somaiya", look: -1, pos: "md:left-4 md:top-[16%]" },
  { k: "Internships", v: "3 so far", d: "SBI ×2 · Mazagon Dock", look: 1, pos: "md:right-4 md:top-[30%]" },
  { k: "Learning", v: "Cloud · NLP · 3D", d: "3D for an anime project", look: -1, pos: "md:left-4 md:top-[52%]" },
  { k: "Status", v: "Open to internships", d: "Email is quickest", look: 1, pos: "md:right-4 md:top-[66%]" },
];

export default function Hologram({ reduced = false }: { reduced?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const word = useRef<HTMLParagraphElement>(null);
  const look = useRef<{ x: number; y: number } | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const el = box.current!;
    let dead = false;
    let started = false;
    let visible = false;
    let raf = 0;
    let cleanup = () => {};
    let kick = () => {};

    const start = async () => {
      if (started) return;
      started = true;
      try {
        const [T, { FACE_P, FACE_T, FACE_UV, UV_AFF, HAIR_PROFILE, FACE_TEX }] = await Promise.all([import("three"), import("./face-data")]);
        if (dead) return;
        const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, powerPreference: "low-power" });
        renderer.setClearColor(0x000000, 0);
        el.appendChild(renderer.domElement);
        renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%;touch-action:pan-y;";

        const scene = new T.Scene();
        const camera = new T.PerspectiveCamera(28, 1, 0.1, 50);
        camera.position.set(0, -0.05, 6.4);
        camera.lookAt(0, -0.6, 0);

        const shared = { uTime: { value: 0 }, uGlitch: { value: 0 } };
        const body = (color: number, glow = 0, opacity = 1) =>
          new T.ShaderMaterial({
            vertexShader: VERT,
            fragmentShader: FRAG_BODY,
            transparent: true,
            uniforms: { ...shared, uColor: { value: new T.Color(color) }, uGlow: { value: glow }, uOpacity: { value: opacity } },
            polygonOffset: true,
            polygonOffsetFactor: 1,
            polygonOffsetUnits: 1,
          });
        const lineMat = new T.ShaderMaterial({
          vertexShader: VERT,
          fragmentShader: FRAG_LINE,
          transparent: true,
          depthWrite: false,
          blending: T.AdditiveBlending,
          uniforms: { ...shared, uColor: { value: new T.Color(0x7fe6ff) }, uOpacity: { value: 1 } },
        });
        const mSkin = body(0x3fb6d4);
        const mJacket = body(0x103a6c);
        const mShirt = body(0x1d5a8a);
        const mTie = body(0x0a2548);
        const mLapel = body(0x14437a);

        const add = (parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, edges = true, thr = 18) => {
          const mesh = new T.Mesh(geo, mat);
          parent.add(mesh);
          if (edges) mesh.add(new T.LineSegments(new T.EdgesGeometry(geo, thr), lineMat));
          return mesh;
        };

        const root = new T.Group();
        scene.add(root);
        const figure = new T.Group();
        root.add(figure);

        // torso and shoulders
        const torsoGeo = new T.SphereGeometry(1, 22, 14);
        torsoGeo.scale(1.18, 0.66, 0.5);
        const torso = add(figure, torsoGeo, mJacket, true, 22);
        torso.position.set(0, -1.38, 0);
        // shirt V and lapels
        const shirtShape = new T.Shape();
        shirtShape.moveTo(-0.2, 0);
        shirtShape.lineTo(0.2, 0);
        shirtShape.lineTo(0, -0.62);
        shirtShape.closePath();
        const shirt = add(figure, new T.ShapeGeometry(shirtShape), mShirt, false);
        shirt.position.set(0, -0.78, 0.37);
        shirt.rotation.x = -0.28;
        const tieShape = new T.Shape();
        tieShape.moveTo(-0.045, 0.02);
        tieShape.lineTo(0.045, 0.02);
        tieShape.lineTo(0.06, -0.06);
        tieShape.lineTo(0.085, -0.5);
        tieShape.lineTo(0, -0.6);
        tieShape.lineTo(-0.085, -0.5);
        tieShape.lineTo(-0.06, -0.06);
        tieShape.closePath();
        const tie = add(figure, new T.ShapeGeometry(tieShape), mTie, true, 5);
        tie.position.set(0, -0.8, 0.385);
        tie.rotation.x = -0.28;
        const lapel = (s: number) => {
          const sh = new T.Shape();
          sh.moveTo(0, 0);
          sh.lineTo(0.3 * s, 0.02);
          sh.lineTo(0.12 * s, -0.78);
          sh.lineTo(0.02 * s, -0.7);
          sh.closePath();
          const l = add(figure, new T.ShapeGeometry(sh), mLapel, true, 5);
          l.position.set(s * 0.1, -0.78, 0.375);
          l.rotation.set(-0.28, s * -0.2, s * 0.04);
        };
        lapel(1);
        lapel(-1);
        // neck
        const neck = add(figure, new T.CylinderGeometry(0.19, 0.25, 0.46, 10, 1), mSkin, true, 25);
        neck.position.set(0, -0.78, 0);

        // head pivots at the neck so it can look around
        const headPivot = new T.Group();
        headPivot.position.set(0, -0.62, 0);
        figure.add(headPivot);
        const H = new T.Group();
        H.position.set(0, 0.6, 0);
        H.scale.setScalar(1.08);
        headPivot.add(H);

        // the face: landmark numbers measured from a photo, drawn as a faceted mesh with a wire overlay
        const base = Float32Array.from(FACE_P);
        const live = Float32Array.from(FACE_P);
        const posAttr = new T.BufferAttribute(live, 3);
        const faceGeo = new T.BufferGeometry();
        faceGeo.setAttribute("position", posAttr);
        faceGeo.setIndex(FACE_T);
        faceGeo.computeBoundingSphere();
        faceGeo.setAttribute("uv", new T.BufferAttribute(Float32Array.from(FACE_UV), 2));
        const faceTex = new T.TextureLoader().load(FACE_TEX, () => {
          if (!raf) render(last);
        });
        const mFace = new T.ShaderMaterial({
          vertexShader: VERT_UV,
          fragmentShader: FRAG_FACE,
          side: T.DoubleSide,
          uniforms: { ...shared, uMap: { value: faceTex }, uPulse: { value: 0 } },
        });
        const faceMesh = new T.Mesh(faceGeo, mFace);
        faceMesh.frustumCulled = false;
        H.add(faceMesh);
        const seen = new Set<number>();
        const edge: number[] = [];
        for (let k = 0; k < FACE_T.length; k += 3) {
          for (let c = 0; c < 3; c++) {
            const e0 = FACE_T[k + c], e1 = FACE_T[k + ((c + 1) % 3)];
            const key = e0 < e1 ? e0 * 1000 + e1 : e1 * 1000 + e0;
            if (!seen.has(key)) {
              seen.add(key);
              edge.push(e0, e1);
            }
          }
        }
        const edgeGeo = new T.BufferGeometry();
        edgeGeo.setAttribute("position", posAttr);
        edgeGeo.setIndex(edge);
        const faceLine = new T.ShaderMaterial({
          vertexShader: VERT,
          fragmentShader: FRAG_LINE,
          transparent: true,
          depthWrite: false,
          blending: T.AdditiveBlending,
          uniforms: { ...shared, uColor: { value: new T.Color(0x7fe6ff) }, uOpacity: { value: 0.22 } },
        });
        const faceLines = new T.LineSegments(edgeGeo, faceLine);
        faceLines.frustumCulled = false;
        H.add(faceLines);

        // eyelid and mouth-corner vertices that blink and smile
        const LID: [number, number][] = [[161, 163], [160, 144], [159, 145], [158, 153], [157, 154], [173, 155], [388, 390], [387, 373], [386, 374], [385, 380], [384, 381], [398, 382]];
        const smileVerts: { i: number; w: number; s: number }[] = [];
        for (const [c, s] of [[61, -1], [291, 1]]) {
          for (let i = 0; i < 468; i++) {
            const d = Math.hypot(base[i * 3] - base[c * 3], base[i * 3 + 1] - base[c * 3 + 1], base[i * 3 + 2] - base[c * 3 + 2]);
            if (d < 0.14) smileVerts.push({ i, w: (1 - d / 0.14) ** 2, s });
          }
        }
        const updateFace = (bk: number, sk: number) => {
          live.set(base);
          if (bk > 0) {
            for (const [u, l] of LID) for (let k = 0; k < 3; k++) live[u * 3 + k] = base[u * 3 + k] + (base[l * 3 + k] - base[u * 3 + k]) * bk;
          }
          if (sk > 0) {
            for (const v of smileVerts) {
              live[v.i * 3] += v.s * 0.022 * v.w * sk;
              live[v.i * 3 + 1] += 0.04 * v.w * sk;
            }
          }
          posAttr.needsUpdate = true;
        };

        // back of the head, ears and hair (stylised, sized to the face)
        const shellGeo = new T.SphereGeometry(1, 30, 22);
        const sp = shellGeo.attributes.position as THREE.BufferAttribute;
        for (let i = 0; i < sp.count; i++) {
          let x = sp.getX(i) * 0.43, y = sp.getY(i) * 0.58 + 0.04, z = sp.getZ(i) * 0.54;
          if (y < 0) {
            const t = Math.min(1, -y / 0.5);
            x *= 1 - 0.42 * t * t;
            z *= 1 - 0.1 * t;
          }
          sp.setXYZ(i, x, y, Math.min(z, 0.03));
        }
        shellGeo.computeVertexNormals();
        add(H, shellGeo, mSkin, true, 30);
        for (const s of [-1, 1]) {
          const ear = add(H, new T.IcosahedronGeometry(0.08, 0), mSkin, true, 20);
          ear.position.set(s * 0.44, 0.0, -0.04);
          ear.scale.set(0.45, 1.15, 0.8);
        }
        // hair: a scalp shell with a swept-up front. The photo is projected onto it, so the quiff and parting read as his.
        const prof: [number, number][] = [...HAIR_PROFILE.filter((r) => r[0] >= 0.3).map((r): [number, number] => [r[0], ((r[2] - r[1]) / 2) * 0.8]), [0.1, 0.46]];
        const hw = (y: number) => {
          for (let i = 1; i < prof.length; i++) {
            if (y >= prof[i][0]) {
              const f = (y - prof[i][0]) / (prof[i - 1][0] - prof[i][0]);
              return prof[i][1] + (prof[i - 1][1] - prof[i][1]) * f;
            }
          }
          return prof[prof.length - 1][1];
        };
        const THETA = 1.5;
        const hairGeo = new T.SphereGeometry(1, 36, 22, 0, Math.PI * 2, 0, THETA);
        const hp = hairGeo.attributes.position as THREE.BufferAttribute;
        const yTop = prof[0][0], yRim = prof[prof.length - 1][0];
        for (let i = 0; i < hp.count; i++) {
          const ux = hp.getX(i), uy = hp.getY(i), uz = hp.getZ(i);
          const st = Math.hypot(ux, uz);
          const y = yTop + (yRim - yTop) * ((1 - uy) / (1 - Math.cos(THETA)));
          const r = hw(y);
          hp.setXYZ(i, st < 1e-6 ? 0 : (ux / st) * r, y, st < 1e-6 ? -0.1 : (uz / st) * r * 0.8 - 0.1);
        }
        const huv = new Float32Array(hp.count * 2);
        for (let i = 0; i < hp.count; i++) {
          const x = hp.getX(i), y = hp.getY(i);
          huv[i * 2] = UV_AFF[0] * x + UV_AFF[1] * y + UV_AFF[2];
          huv[i * 2 + 1] = UV_AFF[3] * x + UV_AFF[4] * y + UV_AFF[5];
        }
        hairGeo.setAttribute("uv", new T.BufferAttribute(huv, 2));
        const hidx = hairGeo.index!;
        const keep: number[] = [];
        for (let k = 0; k < hidx.count; k += 3) {
          let cy = 0, cz = 0;
          for (let c = 0; c < 3; c++) {
            cy += hp.getY(hidx.getX(k + c)) / 3;
            cz += hp.getZ(hidx.getX(k + c)) / 3;
          }
          if (cz > 0.05 && cy < 0.47) continue;
          keep.push(hidx.getX(k), hidx.getX(k + 1), hidx.getX(k + 2));
        }
        hairGeo.setIndex(keep);
        const hairMesh = new T.Mesh(hairGeo, mFace);
        hairMesh.frustumCulled = false;
        H.add(hairMesh);
        const hairLines = new T.LineSegments(new T.EdgesGeometry(hairGeo, 14), faceLine);
        H.add(hairLines);

        // projector base, rings, beam
        const baseMat = new T.MeshBasicMaterial({ color: 0x7fe6ff, transparent: true, opacity: 0.5, blending: T.AdditiveBlending, depthWrite: false });
        const rings: THREE.Mesh[] = [];
        [[0.95, 0.007], [1.25, 0.005], [1.55, 0.004]].forEach(([r, w], i) => {
          const ring = new T.Mesh(new T.TorusGeometry(r, w, 6, 140), baseMat.clone());
          ring.rotation.x = Math.PI / 2;
          ring.position.y = -1.95;
          (ring.material as THREE.MeshBasicMaterial).opacity = 0.55 - i * 0.14;
          root.add(ring);
          rings.push(ring);
        });
        const beam = new T.Mesh(
          new T.CylinderGeometry(1.0, 1.25, 4.1, 40, 1, true),
          new T.ShaderMaterial({
            vertexShader: VERT,
            fragmentShader: FRAG_GLOW,
            transparent: true,
            depthWrite: false,
            blending: T.AdditiveBlending,
            side: T.DoubleSide,
            uniforms: { ...shared, uColor: { value: new T.Color(0x4fd0ee) } },
          }),
        );
        beam.position.y = 0.0;
        root.add(beam);

        const resize = () => {
          const r = el.getBoundingClientRect();
          const w = Math.max(1, r.width), h = Math.max(1, r.height);
          renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
          renderer.setSize(w, h, false);
          camera.aspect = w / h;
          camera.fov = w / h < 0.8 ? 40 : w / h < 1.1 ? 34 : 30;
          camera.updateProjectionMatrix();
        };
        resize();
        const ro = new ResizeObserver(() => {
          resize();
          if (!raf) render(last);
        });
        ro.observe(el);

        // interaction: the head follows the pointer anywhere on the page; drag spins; a click glitches and smiles
        let nx = 0, ny = 0, hx = 0, hy = 0, yaw = 0, dragYaw = 0, vel = 0;
        let drag = false, lastX = 0, hover = false, lastMove = 0, pulse = 0, glitch = 0, nextGlitch = 3;
        let blink = 0, nextBlink = 2, smileT = 0, lastBk = -1, lastSk = -1;
        const onWinMove = (e: PointerEvent) => {
          if (!visible || drag || e.pointerType === "touch") return;
          const r = el.getBoundingClientRect();
          nx = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / (window.innerWidth * 0.5)));
          ny = Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height * 0.3)) / (window.innerHeight * 0.5)));
          hover = true;
          lastMove = performance.now();
        };
        const onMove = (e: PointerEvent) => {
          if (!drag) return;
          const d = (e.clientX - lastX) * 0.012;
          dragYaw += d;
          vel = d;
          lastX = e.clientX;
        };
        const onDown = (e: PointerEvent) => {
          drag = true;
          lastX = e.clientX;
          el.setPointerCapture(e.pointerId);
          pulse = 1;
          glitch = 1;
          smileT = 1.6;
          blink = 0.16;
        };
        const onUp = () => (drag = false);
        window.addEventListener("pointermove", onWinMove, { passive: true });
        el.addEventListener("pointermove", onMove);
        el.addEventListener("pointerdown", onDown);
        el.addEventListener("pointerup", onUp);
        el.addEventListener("pointercancel", onUp);

        let last = performance.now();
        let time = 0;
        const render = (now: number) => {
          raf = 0;
          const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
          last = now;
          if (!reduced) {
            time += dt;
            if (hover && performance.now() - lastMove > 4000) hover = false;
            const lk = look.current;
            if (lk) {
              nx = lk.x;
              ny = lk.y;
            } else if (!hover && !drag) {
              nx = Math.sin(time * 0.5) * 0.55;
              ny = Math.sin(time * 0.33) * 0.2;
            }
            if (!drag) {
              dragYaw += vel;
              vel *= 0.94;
              dragYaw *= 1 - Math.min(1, dt * 0.9);
            }
            const k = Math.min(1, dt * 4);
            hx += (nx - hx) * k;
            hy += (ny - hy) * k;
            pulse = Math.max(0, pulse - dt * 1.5);
            glitch = Math.max(0, glitch - dt * 5);
            if (time > nextGlitch) {
              glitch = 1;
              nextGlitch = time + 5 + Math.random() * 5;
            }
            if (time > nextBlink) {
              blink = 0.16;
              nextBlink = time + 2.2 + Math.random() * 3;
            }
            blink = Math.max(0, blink - dt);
            smileT = Math.max(0, smileT - dt);
          }
          const t = reduced ? 1.2 : time;
          shared.uTime.value = t;
          shared.uGlitch.value = glitch;
          const rc = el.getBoundingClientRect();
          const scroll = Math.max(-0.6, Math.min(0.6, 0.5 - (rc.top + rc.height / 2) / window.innerHeight));
          yaw = hx * 0.3 + dragYaw + (reduced ? 0 : scroll * 0.55);
          if (word.current) word.current.style.transform = `translate3d(${(-hx * 22).toFixed(1)}px, ${(-hy * 10 + scroll * 40).toFixed(1)}px, 0)`;
          mFace.uniforms.uPulse.value = pulse;
          figure.rotation.y = Math.max(-0.3, Math.min(0.3, yaw));
          headPivot.rotation.y = Math.max(-0.2, Math.min(0.2, hx * 0.3));
          headPivot.rotation.x = hy * 0.25;
          figure.position.y = Math.sin(t * 1.3) * 0.012;
          figure.scale.setScalar(1 + Math.sin(t * 1.3) * 0.004);
          const bk = blink > 0 ? 1 - Math.abs(blink - 0.08) / 0.08 : 0;
          const sk = Math.min(1, smileT);
          if (bk !== lastBk || sk !== lastSk) {
            updateFace(bk, sk);
            lastBk = bk;
            lastSk = sk;
          }
          rings.forEach((r, i) => {
            r.rotation.z = t * (0.18 + i * 0.07) * (i % 2 ? -1 : 1);
            const s = 1 + pulse * (0.35 + i * 0.12);
            r.scale.set(s, s, 1);
            (r.material as THREE.MeshBasicMaterial).opacity = (0.55 - i * 0.14) * (0.8 + 0.2 * Math.sin(t * 2 + i)) + pulse * 0.4;
          });
          renderer.render(scene, camera);
          if (visible && !document.hidden && !reduced) raf = requestAnimationFrame(render);
        };
        kick = () => {
          if (!raf && visible && !document.hidden) {
            last = performance.now();
            raf = requestAnimationFrame(render);
          }
        };
        const onVis = () => kick();
        document.addEventListener("visibilitychange", onVis);
        setReady(true);
        render(performance.now());
        kick();

        cleanup = () => {
          cancelAnimationFrame(raf);
          ro.disconnect();
          document.removeEventListener("visibilitychange", onVis);
          el.removeEventListener("pointermove", onMove);
          el.removeEventListener("pointerdown", onDown);
          el.removeEventListener("pointerup", onUp);
          el.removeEventListener("pointercancel", onUp);
          window.removeEventListener("pointermove", onWinMove);
          scene.traverse((o) => {
            const m = o as THREE.Mesh;
            m.geometry?.dispose?.();
            const mat = m.material as THREE.Material | THREE.Material[] | undefined;
            (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => x.dispose());
          });
          renderer.dispose();
          renderer.domElement.remove();
        };
      } catch {
        if (!dead) setFailed(true);
      }
    };

    const io = new IntersectionObserver(
      ([e]) => {
        visible = e.isIntersecting;
        if (visible) {
          start();
          kick();
        }
      },
      { rootMargin: "300px 0px" },
    );
    io.observe(el);
    return () => {
      dead = true;
      io.disconnect();
      cleanup();
    };
  }, [reduced]);

  const touch = typeof window !== "undefined" && window.matchMedia("(hover: none)").matches;
  const aim = (i: number | null) => {
    setActive(i);
    look.current = i === null ? null : { x: CHIPS[i].look * 0.7, y: 0.1 };
  };

  return (
    <figure
      role="group"
      aria-label="Interactive holographic portrait. Move the pointer to make it look around, drag to tilt it, tap to glitch it."
      className="m-0"
    >
      <div className="stage relative overflow-hidden rounded-3xl border hairline bg-ink-2/50">
        {/* backdrop: giant outlined name and a perspective floor grid */}
        <p
          ref={word}
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-[8%] select-none text-center font-display text-[clamp(5rem,19vw,10rem)] font-bold leading-none tracking-[-0.06em] text-transparent will-change-transform [-webkit-text-stroke:1px_rgba(127,214,230,0.22)]"
        >
          PIYUSH
        </p>
        <div className="stage-floor pointer-events-none absolute inset-x-0 bottom-0 h-[38%]" aria-hidden="true" />

        <div ref={box} className="holo relative h-[24rem] w-full select-none sm:h-[30rem] md:h-[38rem]">
          {failed && <p className="absolute inset-0 grid place-items-center font-mono text-xs uppercase tracking-[0.16em] text-paper-dim">3D unavailable</p>}
        </div>

        {/* corner brackets and status */}
        {["left-3 top-3 border-l border-t", "right-3 top-3 border-r border-t", "left-3 bottom-3 border-b border-l", "right-3 bottom-3 border-b border-r"].map((c) => (
          <span key={c} aria-hidden="true" className={`pointer-events-none absolute h-4 w-4 border-signal/60 ${c}`} />
        ))}
        <span className="pointer-events-none absolute left-7 top-4 font-mono text-[0.62rem] uppercase tracking-[0.16em] text-signal">
          <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-signal align-middle motion-safe:animate-pulse" />
          {ready || failed ? "Live hologram" : "Booting"}
        </span>
        <span className="pointer-events-none absolute bottom-4 right-7 hidden font-mono text-[0.62rem] uppercase tracking-[0.16em] text-paper-dim sm:block" aria-hidden="true">
          ID · Piyush Chaudhary
        </span>

        {/* callout chips: around the head on desktop, a row under it on phones. Hover or focus makes the head look at one. */}
        <ul className="relative z-10 flex flex-wrap gap-2 p-4 pt-1 md:pointer-events-none md:absolute md:inset-0 md:block md:p-0">
          {CHIPS.map((c, i) => (
            <li key={c.k} className={`md:absolute md:pointer-events-auto ${c.pos}`}>
              <button
                type="button"
                onMouseEnter={() => aim(i)}
                onMouseLeave={() => aim(null)}
                onFocus={() => aim(i)}
                onBlur={() => aim(null)}
                aria-pressed={active === i}
                className={`group flex min-h-[44px] flex-col items-start rounded-xl border px-3 py-1.5 text-left backdrop-blur-md transition-colors motion-safe:md:animate-[chipfloat_6s_ease-in-out_infinite] ${
                  active === i ? "border-signal bg-ink/80" : "hairline bg-ink/55"
                }`}
                style={{ animationDelay: `${i * -1.4}s` }}
              >
                <span className="font-mono text-[0.58rem] uppercase tracking-[0.16em] text-signal">{c.k}</span>
                <span className="text-sm text-paper">{c.v}</span>
                <span className={`font-mono text-[0.62rem] text-paper-dim transition-all duration-300 ${active === i ? "max-h-6 opacity-100" : "max-h-0 overflow-hidden opacity-0 md:max-h-0"}`}>{c.d}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <figcaption className="mt-2 font-mono text-[0.62rem] uppercase tracking-[0.14em] text-paper-dim">
        {touch ? "Drag to tilt · tap to glitch" : "Move to look · drag to tilt · tap to glitch · hover a chip"}
      </figcaption>
    </figure>
  );
}
