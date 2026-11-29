import { useEffect, useRef, useState } from "react";
import type * as THREE from "three";
import bustUrl from "../../assets/bust.glb?url";

/**
 * A holographic bust. The model is a real 3D head and shoulders (generated from Piyush's photo, decimated to ~120k triangles and split into
 * hair, head, shirt and two jacket halves). Scrolling the About section pulls the parts apart like an exploded product diagram, each part
 * labelled by a callout chip; the head also follows the pointer on its own. Its photo texture is re-coloured with a cyan duotone,
 * scan lines, a rim light, a sweeping band and a dithered dissolve at the base. Three.js and the model load only when the panel
 * nears the screen, and the render loop stops while it is off screen. Reduced motion gets one still frame.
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

const VERT_MODEL = /* glsl */ `
uniform float uTime;
uniform float uGlitch;
varying vec3 vW;
varying vec3 vN;
varying vec2 vUv;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  float row = floor(w.y * 14.0);
  float g = step(0.55, fract(sin(row * 12.9 + floor(uTime * 18.0)) * 4375.5)) * uGlitch;
  w.x += g * 0.14 * (fract(sin(row * 3.1) * 999.0) - 0.5) * 2.0;
  vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const FRAG_MODEL = /* glsl */ `
uniform sampler2D uMap;
uniform float uTime;
uniform float uPulse;
uniform vec2 uFade;
uniform float uHi;
uniform float uDim;
uniform float uBoost;
varying vec3 vW;
varying vec3 vN;
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  float fade = smoothstep(uFade.x, uFade.y, vW.y);
  if (fade < hash(gl_FragCoord.xy)) discard;
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  vec3 V = normalize(cameraPosition - vW);
  float fres = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 2.5);
  vec3 tx = texture2D(uMap, vUv).rgb;
  float L = pow(min(dot(tx, vec3(0.299, 0.587, 0.114)) * uBoost, 1.0), 0.75) * 0.95 + 0.05;
  vec3 deep = vec3(0.03, 0.11, 0.19);
  vec3 mid = vec3(0.10, 0.52, 0.70);
  vec3 hi = vec3(0.80, 0.99, 1.0);
  vec3 c = L < 0.5 ? mix(deep, mid, L * 2.0) : mix(mid, hi, (L - 0.5) * 2.0);
  c = mix(c, tx * vec3(0.6, 1.0, 1.15), 0.25);
  float lam = 0.7 + 0.3 * max(dot(n, normalize(vec3(-0.5, 0.8, 0.7))), 0.0);
  float scanl = 0.93 + 0.07 * sin(vW.y * 120.0 - uTime * 2.0);
  float y0 = mix(0.8, -1.8, fract(uTime * 0.12));
  float band = smoothstep(0.08, 0.0, abs(vW.y - y0));
  c = c * lam * scanl + vec3(0.1, 0.6, 0.85) * fres * 0.85 + vec3(0.5, 0.95, 1.0) * band * 0.35 + vec3(0.2, 0.7, 0.9) * uPulse * 0.25;
  c *= mix(1.0, 0.6, uDim);
  c += (vec3(0.15, 0.55, 0.75) * fres * 1.3 + vec3(0.05, 0.22, 0.3)) * uHi;
  c *= 0.97 + 0.03 * sin(uTime * 40.0);
  gl_FragColor = vec4(c, 0.96);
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
  { k: "Learning", v: "Cloud · NLP · 3D", d: "3D for an anime project", part: "hair", side: -1, pos: "md:left-4 md:top-[10%]" },
  { k: "Studying", v: "B.Tech CE · Year 4", d: "K.J. Somaiya", part: "head", side: 1, pos: "md:right-4 md:top-[26%]" },
  { k: "Internships", v: "3 so far", d: "SBI ×2 · Mazagon Dock", part: "shirt", side: -1, pos: "md:left-4 md:top-[50%]" },
  { k: "Status", v: "Open to internships", d: "Email is quickest", part: "jacket", side: 1, pos: "md:right-4 md:top-[72%]" },
] as const;

/** Where each part moves when pulled apart (model units, before scaling). */
const SPREAD: Record<string, [number, number, number]> = {
  hair: [0, 0.62, -0.1],
  head: [0, 0.2, 0],
  shirt: [0, -0.3, 0.6],
  jacketL: [-0.72, -0.1, -0.1],
  jacketR: [0.72, -0.1, -0.1],
};
/** Brightens parts whose photo texture is nearly black, so their shape still reads. */
const BOOST: Record<string, number> = { hair: 1.8, jacketL: 2.1, jacketR: 2.1, shirt: 2.1 };
/** The neck, where the head turns. Matches the model file. */
const NECK: [number, number, number] = [0.023, 0.053, -0.052];

/** Turns the head so the face looks straight at the camera (the source photo was slightly turned). */
const HEAD_YAW = 0;

export default function Hologram({ reduced = false }: { reduced?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const word = useRef<HTMLParagraphElement>(null);
  const look = useRef<{ x: number; y: number } | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const chipEls = useRef<(HTMLLIElement | null)[]>([]);
  const lineEls = useRef<(SVGLineElement | null)[]>([]);
  const dotEls = useRef<(SVGCircleElement | null)[]>([]);
  const manual = useRef<number | null>(null);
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
        const [T, { GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
          import("three"),
          import("three/examples/jsm/loaders/GLTFLoader.js"),
          import("three/examples/jsm/libs/meshopt_decoder.module.js"),
        ]);
        const loader = new GLTFLoader();
        loader.setMeshoptDecoder(MeshoptDecoder);
        const gltf = await loader.loadAsync(bustUrl);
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
        const root = new T.Group();
        scene.add(root);

        // the bust: rebuild the part nodes into rigs, and swap the PBR material for the hologram shader (keeping the photo texture)
        const figure = gltf.scene;
        const SCALE = 1.5;
        root.add(figure);
        let map: THREE.Texture | null = null;
        figure.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh) map = (m.material as THREE.MeshStandardMaterial).map ?? map;
        });
        if (map) {
          (map as THREE.Texture).colorSpace = T.NoColorSpace;
          (map as THREE.Texture).needsUpdate = true;
        }
        const pulseU = { value: 0 };
        const partMat: Record<string, THREE.ShaderMaterial> = {};
        const makeMat = () => {
          const m = new T.ShaderMaterial({
            vertexShader: VERT_MODEL,
            fragmentShader: FRAG_MODEL,
            side: T.DoubleSide,
            transparent: true,
            uniforms: { ...shared, uMap: { value: map }, uPulse: pulseU, uFade: { value: new T.Vector2(-1.75, -1.3) }, uHi: { value: 0 }, uDim: { value: 0 }, uBoost: { value: 1 } },
          });
          return m;
        };
        const neck = new T.Vector3(...NECK);
        const rig = new T.Group(); // turns the head and hair together at the neck
        rig.position.copy(neck);
        const wrap: Record<string, THREE.Group> = {};
        for (const name of Object.keys(SPREAD)) {
          const node = figure.getObjectByName(name);
          if (!node) throw new Error(`missing part ${name}`);
          const g = new T.Group();
          const mat = makeMat();
          partMat[name] = mat;
          mat.uniforms.uBoost.value = BOOST[name] ?? 1;
          node.traverse((o) => {
            const m = o as THREE.Mesh;
            if (m.isMesh) {
              m.material = mat;
              m.frustumCulled = false;
            }
          });
          if (name === "head" || name === "hair") {
            node.position.sub(neck);
            g.add(node);
            rig.add(g);
          } else {
            g.add(node);
            figure.add(g);
          }
          wrap[name] = g;
        }
        figure.add(rig);
        // anchor of each part (for the leader lines), in figure space at rest
        figure.scale.setScalar(SCALE);
        figure.position.y = -1.75 + 0.952 * SCALE;
        root.updateMatrixWorld(true);
        const anchor: Record<string, THREE.Vector3> = {};
        for (const name of Object.keys(SPREAD)) {
          const c = new T.Box3().setFromObject(wrap[name]).getCenter(new T.Vector3());
          anchor[name] = figure.worldToLocal(c);
        }
        const partOf = (i: number) => (CHIPS[i].part === "jacket" ? "jacketR" : CHIPS[i].part);
        const hi: Record<string, number> = {};
        const dim: Record<string, number> = {};

        // projector base, rings, beam
        const baseMat = new T.MeshBasicMaterial({ color: 0x7fe6ff, transparent: true, opacity: 0.5, blending: T.AdditiveBlending, depthWrite: false });
        const rings: THREE.Mesh[] = [];
        [[0.95, 0.007], [1.25, 0.005], [1.55, 0.004]].forEach(([r, w], i) => {
          const ring = new T.Mesh(new T.TorusGeometry(r, w, 6, 140), baseMat.clone());
          ring.rotation.x = Math.PI / 2;
          ring.position.y = -1.85;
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
        root.add(beam);

        const resize = () => {
          const r = el.getBoundingClientRect();
          const w = Math.max(1, r.width), h = Math.max(1, r.height);
          renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
          renderer.setSize(w, h, false);
          camera.aspect = w / h;
          camera.fov = w / h < 0.8 ? 44 : w / h < 1.1 ? 34 : 30;
          camera.updateProjectionMatrix();
        };
        resize();
        const ro = new ResizeObserver(() => {
          resize();
          if (!raf) render(last);
        });
        ro.observe(el);

        // interaction: the head follows the pointer anywhere on the page; drag spins the whole bust; a click glitches and nods
        let nx = 0, ny = 0, hx = 0, hy = 0, dragYaw = 0, vel = 0;
        let drag = false, lastX = 0, hover = false, lastMove = 0, pulse = 0, glitch = 0, nextGlitch = 3, nod = 0, ex = 0, shown: number | null = null;
        const smooth = (a: number, b: number, x: number) => {
          const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
          return t * t * (3 - 2 * t);
        };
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
          nod = 1;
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
              // ease back to facing the camera, taking the shortest way round
              const turns = Math.round(dragYaw / (Math.PI * 2));
              dragYaw -= (dragYaw - turns * Math.PI * 2) * Math.min(1, dt * 0.9);
            }
            const k = Math.min(1, dt * 4);
            hx += (nx - hx) * k;
            hy += (ny - hy) * k;
            pulse = Math.max(0, pulse - dt * 1.5);
            glitch = Math.max(0, glitch - dt * 5);
            nod = Math.max(0, nod - dt * 1.6);
            if (time > nextGlitch) {
              glitch = 1;
              nextGlitch = time + 5 + Math.random() * 5;
            }
          }
          const t = reduced ? 1.2 : time;
          shared.uTime.value = t;
          shared.uGlitch.value = glitch;
          pulseU.value = pulse;
          const rc = el.getBoundingClientRect();
          const scroll = Math.max(-0.6, Math.min(0.6, 0.5 - (rc.top + rc.height / 2) / window.innerHeight));
          // how far apart the parts are: through the pinned About section on desktop, by how centred the stage is on phones
          let target = 0;
          if (!reduced) {
            const sec = el.closest("section");
            if (window.innerWidth >= 768 && sec) {
              const sr = sec.getBoundingClientRect();
              const run = sr.height - window.innerHeight;
              if (run > 200) {
                const p = Math.max(0, Math.min(1, -sr.top / run));
                target = smooth(0.1, 0.34, p) * (1 - smooth(0.8, 0.96, p));
              }
            } else {
              const mid = (rc.top + rc.height / 2) / window.innerHeight;
              target = smooth(0.0, 0.55, 1 - Math.abs(mid - 0.45) / 0.45);
            }
          }
          ex += (target - ex) * Math.min(1, dt * 5);
          // which part is called out: the chip being pointed at, else the parts take turns while pulled apart
          const auto = ex > 0.85 ? Math.floor(time / 2.4) % CHIPS.length : null;
          const act = manual.current ?? auto;
          if (act !== shown) {
            shown = act;
            setActive(act);
          }
          for (const name of Object.keys(SPREAD)) {
            const part = CHIPS.find((c) => (c.part === "jacket" ? name.startsWith("jacket") : c.part === name));
            const idx = part ? CHIPS.indexOf(part) : -1;
            const on = act === idx ? 1 : 0;
            const off = act !== null && act !== idx && ex > 0.3 ? 1 : 0;
            hi[name] = (hi[name] ?? 0) + (on * Math.max(ex, 0.4) - (hi[name] ?? 0)) * Math.min(1, dt * 8);
            dim[name] = (dim[name] ?? 0) + (off - (dim[name] ?? 0)) * Math.min(1, dt * 8);
          }
          const sp = SCALE * (1 - 0.3 * ex);
          figure.scale.setScalar(sp);
          figure.position.y = -1.75 + 0.952 * sp + 0.35 * ex;
          if (word.current) word.current.style.transform = `translate3d(${(-hx * 22).toFixed(1)}px, ${(-hy * 10 + scroll * 40).toFixed(1)}px, 0)`;
          figure.rotation.y = dragYaw + (reduced ? 0 : hx * 0.12 + scroll * 0.3);
          for (const name of Object.keys(SPREAD)) {
            const o = SPREAD[name];
            wrap[name].position.set(o[0] * ex, o[1] * ex, o[2] * ex);
          }
          wrap.hair.rotation.x = -0.18 * ex;
          wrap.jacketL.rotation.y = -0.3 * ex;
          wrap.jacketR.rotation.y = 0.3 * ex;
          rig.rotation.y = HEAD_YAW + hx * 0.3 * (1 - 0.5 * ex);
          rig.rotation.x = hy * 0.25 * (1 - 0.5 * ex) + Math.sin(nod * Math.PI) * 0.14;
          for (const name of Object.keys(SPREAD)) {
            partMat[name].uniforms.uHi.value = hi[name] ?? 0;
            partMat[name].uniforms.uDim.value = dim[name] ?? 0;
          }
          // leader lines from each chip to its part (desktop only)
          const st = stage.current;
          if (st && window.innerWidth >= 768) {
            const sr = st.getBoundingClientRect();
            figure.updateMatrixWorld(true);
            CHIPS.forEach((c, i) => {
              const ln = lineEls.current[i], dot = dotEls.current[i], chip = chipEls.current[i];
              if (!ln || !dot || !chip) return;
              const nm = partOf(i);
              const o = SPREAD[nm];
              const v = anchor[nm].clone().add(new T.Vector3(o[0] * ex, o[1] * ex, o[2] * ex));
              figure.localToWorld(v);
              v.project(camera);
              const ax = (v.x * 0.5 + 0.5) * rc.width + (rc.left - sr.left);
              const ay = (-v.y * 0.5 + 0.5) * rc.height + (rc.top - sr.top);
              const cr = chip.getBoundingClientRect();
              const bx = (c.side < 0 ? cr.right : cr.left) - sr.left;
              const by = cr.top + cr.height / 2 - sr.top;
              const a = ex * (act === i ? 1 : 0.4);
              ln.setAttribute("x1", bx.toFixed(1));
              ln.setAttribute("y1", by.toFixed(1));
              ln.setAttribute("x2", ax.toFixed(1));
              ln.setAttribute("y2", ay.toFixed(1));
              ln.style.opacity = a.toFixed(2);
              dot.setAttribute("cx", ax.toFixed(1));
              dot.setAttribute("cy", ay.toFixed(1));
              dot.style.opacity = a.toFixed(2);
            });
          }
          root.position.y = Math.sin(t * 1.3) * 0.012;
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
          (map as THREE.Texture | null)?.dispose();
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
    manual.current = i;
    setActive(i);
    look.current = i === null ? null : { x: CHIPS[i].side * 0.5, y: 0.1 };
  };

  return (
    <figure
      role="group"
      aria-label="Interactive holographic portrait. Move the pointer to make it look around, drag to spin it, tap to glitch it."
      className="m-0"
    >
      <div ref={stage} className="stage relative overflow-hidden rounded-3xl border hairline bg-ink-2/50">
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
        <svg className="pointer-events-none absolute inset-0 hidden h-full w-full md:block" aria-hidden="true">
          {CHIPS.map((c, i) => (
            <g key={c.k} className="text-signal">
              <line ref={(n) => void (lineEls.current[i] = n)} stroke="currentColor" strokeWidth="1" strokeDasharray="3 3" style={{ opacity: 0 }} />
              <circle ref={(n) => void (dotEls.current[i] = n)} r="3.5" fill="currentColor" style={{ opacity: 0 }} />
            </g>
          ))}
        </svg>
        <ul className="relative z-10 flex flex-wrap gap-2 p-4 pt-1 md:pointer-events-none md:absolute md:inset-0 md:block md:p-0">
          {CHIPS.map((c, i) => (
            <li key={c.k} ref={(n) => void (chipEls.current[i] = n)} className={`md:absolute md:pointer-events-auto ${c.pos}`}>
              <button
                type="button"
                onMouseEnter={() => aim(i)}
                onMouseLeave={() => aim(null)}
                onFocus={() => aim(i)}
                onBlur={() => aim(null)}
                onClick={() => {
                  if (touch) aim(manual.current === i ? null : i);
                }}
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
        {touch ? "Drag to spin · tap to glitch" : "Move to look · drag to spin · tap to glitch · hover a chip"}
      </figcaption>
    </figure>
  );
}
