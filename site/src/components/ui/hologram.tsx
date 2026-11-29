import { useEffect, useRef, useState } from "react";
import type * as THREE from "three";
import bustUrl from "../../assets/bust.glb?url";

/**
 * A holographic bust. The model is a real 3D scan-style head and shoulders (generated from Piyush's photo, decimated to ~120k triangles
 * and split into head + body so the head can follow the pointer on its own). Its photo texture is re-coloured with a cyan duotone,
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
  float L = pow(dot(tx, vec3(0.299, 0.587, 0.114)), 0.75) * 0.95 + 0.05;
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
  { k: "Studying", v: "B.Tech CE · Year 4", d: "K.J. Somaiya", look: -1, pos: "md:left-4 md:top-[16%]" },
  { k: "Internships", v: "3 so far", d: "SBI ×2 · Mazagon Dock", look: 1, pos: "md:right-4 md:top-[30%]" },
  { k: "Learning", v: "Cloud · NLP · 3D", d: "3D for an anime project", look: -1, pos: "md:left-4 md:top-[52%]" },
  { k: "Status", v: "Open to internships", d: "Email is quickest", look: 1, pos: "md:right-4 md:top-[66%]" },
];

/** Turns the head so the face looks straight at the camera (the source photo was slightly turned). */
const HEAD_YAW = 0;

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

        // the bust: swap the PBR material for the hologram shader, keep the photo texture
        const figure = gltf.scene;
        const SCALE = 1.5;
        figure.scale.setScalar(SCALE);
        figure.position.y = -1.75 + 0.952 * SCALE;
        root.add(figure);
        const head = figure.getObjectByName("head")!;
        let map: THREE.Texture | null = null;
        figure.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh) map = (m.material as THREE.MeshStandardMaterial).map ?? map;
        });
        if (map) {
          (map as THREE.Texture).colorSpace = T.NoColorSpace;
          (map as THREE.Texture).needsUpdate = true;
        }
        const mModel = new T.ShaderMaterial({
          vertexShader: VERT_MODEL,
          fragmentShader: FRAG_MODEL,
          side: T.DoubleSide,
          transparent: true,
          uniforms: { ...shared, uMap: { value: map }, uPulse: { value: 0 }, uFade: { value: new T.Vector2(-1.75, -1.3) } },
        });
        figure.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh) {
            m.material = mModel;
            m.frustumCulled = false;
          }
        });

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
        let drag = false, lastX = 0, hover = false, lastMove = 0, pulse = 0, glitch = 0, nextGlitch = 3, nod = 0;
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
          mModel.uniforms.uPulse.value = pulse;
          const rc = el.getBoundingClientRect();
          const scroll = Math.max(-0.6, Math.min(0.6, 0.5 - (rc.top + rc.height / 2) / window.innerHeight));
          if (word.current) word.current.style.transform = `translate3d(${(-hx * 22).toFixed(1)}px, ${(-hy * 10 + scroll * 40).toFixed(1)}px, 0)`;
          figure.rotation.y = dragYaw + (reduced ? 0 : hx * 0.12 + scroll * 0.3);
          head.rotation.y = HEAD_YAW + hx * 0.3;
          head.rotation.x = hy * 0.25 + Math.sin(nod * Math.PI) * 0.14;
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
    setActive(i);
    look.current = i === null ? null : { x: CHIPS[i].look * 0.7, y: 0.1 };
  };

  return (
    <figure
      role="group"
      aria-label="Interactive holographic portrait. Move the pointer to make it look around, drag to spin it, tap to glitch it."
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
        {touch ? "Drag to spin · tap to glitch" : "Move to look · drag to spin · tap to glitch · hover a chip"}
      </figcaption>
    </figure>
  );
}
