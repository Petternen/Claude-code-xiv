/** Shows the rendered panorama full screen: sky, dragging, zooming, motion control and image export. */
import type { Label } from '../render/labels';
import { lightAt, type SunPosition } from '../geo/sun';
import { gameSky, SUN, type Layout, type Style } from '../render/panorama';
import type { TrailPoint } from '../render/trail';
import type { Sink } from '../render/engine';
import { orientationBasis, type Basis } from './orientation';
import { drawGroundRose, drawOverlay, LAYERS, type Frame, type Layers, type SunPath } from './overlay';

const RAD = Math.PI / 180;

const VERT = `#version 300 es
out vec2 uv;
void main() {
  uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D pano;
uniform bool ready;
uniform bool equirect;
uniform vec2 halfSize;
uniform vec3 right, up, forward;
uniform vec4 layout_; // width, coarse rows, rows, top pitch
const float PI = 3.14159265358979;
uniform vec3 SUN, haze, middle, top, gameHaze, gameTop, glow;
uniform float day;
uniform bool digital;
float hash(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x * 7.13);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float clouds(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= 0.5; }
  return v;
}
vec3 naturalSky(vec3 dir, float s) {
  vec3 sky = mix(haze, middle, smoothstep(0.0, 0.28, s));
  sky = mix(sky, top, smoothstep(0.2, 1.0, s));
  float c = max(0.0, dot(dir, SUN));
  if (day < 0.3 && dir.z > 0.0) {
    vec2 g = vec2(atan(dir.x, dir.y) * 90.0, asin(dir.z) * 90.0);
    g.x *= max(0.1, cos(asin(dir.z)));
    vec2 cell = floor(g), at = 0.3 + 0.4 * vec2(hash(cell + 7.0), hash(cell + 31.0));
    float bright = hash(cell + 3.0);
    sky += smoothstep(0.93, 1.0, bright) * smoothstep(0.12, 0.0, length(fract(g) - at)) * smoothstep(0.3, 0.12, day) * smoothstep(0.0, 0.15, dir.z);
  }
  if (dir.z > 0.01) {
    // A flat layer of cloud far overhead, thinning out towards the horizon where the air is thick.
    vec2 p = dir.xy / (dir.z + 0.08) * 0.9;
    float cover = clouds(p + 3.7);
    float a = smoothstep(0.48, 0.78, cover) * smoothstep(0.02, 0.22, dir.z);
    float lit = clamp(0.75 + 1.6 * (cover - clouds(p + 3.7 + SUN.xy * 0.18)), 0.0, 1.0);
    sky = mix(sky, mix(vec3(0.68, 0.72, 0.78), vec3(1.0, 0.99, 0.96) * glow, lit) * day, a * 0.82);
  }
  // After sunset the glow stays low over the place where the sun went down.
  float low = smoothstep(0.35, 0.0, SUN.z) * smoothstep(-0.14, 0.0, SUN.z);
  sky += vec3(0.42, 0.17, 0.02) * low * pow(max(0.0, dot(normalize(dir.xy + 1e-5), normalize(SUN.xy))), 3.0) * exp(-9.0 * max(0.0, dir.z));
  return sky + vec3(1.0, 0.92, 0.78) * glow * (0.15 * pow(c, 10.0) + 0.35 * pow(c, 220.0) + smoothstep(0.99990, 0.99996, c));
}
vec3 digitalSky(vec3 dir, float s) {
  float band = floor(sqrt(s) * 7.0) / 7.0;
  vec3 sky = mix(gameHaze, gameTop, band);
  if (dir.z > 0.0) {
    // Hard-edged clouds made of a few rounded blobs.
    float az = atan(dir.x, dir.y) / (2.0 * PI) * 14.0 + 14.0, el = degrees(asin(dir.z));
    float cell = floor(az);
    float base = 15.0 + 16.0 * hash(vec2(cell, 4.0));
    vec2 q = vec2((fract(az) - 0.5) * 25.7 * cos(radians(el)), el - base);
    if (hash(vec2(cell, 9.0)) > 0.35 && q.y > -1.2) {
      float r = min(min(length(q) - 3.2, length(q - vec2(3.4, -0.6)) - 2.2), length(q + vec2(3.6, 0.4)) - 2.5);
      if (r < 0.0) sky = (q.y < 0.3 ? vec3(0.86, 0.93, 1.0) : vec3(1.0)) * mix(vec3(day), glow, 0.4 * step(0.6, day));
    }
  }
  float c = dot(dir, SUN);
  if (glow.x > 0.0 && c > 0.9925) sky = mix(sky, vec3(1.0, 0.93, 0.55), 0.55);
  if (glow.x > 0.0 && c > 0.9965) sky = vec3(1.0, 0.95, 0.62);
  return sky;
}
void main() {
  vec3 dir;
  if (equirect) {
    float a = (uv.x - 0.5) * 2.0 * PI, e = (uv.y - 0.5) * PI;
    dir = vec3(sin(a) * cos(e), cos(a) * cos(e), sin(e));
  } else {
    vec2 p = (uv * 2.0 - 1.0) * halfSize;
    dir = normalize(forward + p.x * right + p.y * up);
  }
  float el = degrees(asin(clamp(dir.z, -1.0, 1.0)));
  float s = clamp(el / 90.0, 0.0, 1.0);
  vec3 sky = digital ? digitalSky(dir, s) : naturalSky(dir, s);
  vec4 land = vec4(0.0);
  if (ready) {
    float row = el < -25.0 ? (el + 90.0) / 65.0 * layout_.y : layout_.y + (el + 25.0) * layout_.x / 360.0;
    if (row < layout_.z) land = textureLod(pano, vec2(atan(dir.x, dir.y) / (2.0 * PI), row / layout_.z), 0.0);
  }
  color = vec4(land.rgb + sky * (1.0 - land.a), 1.0);
}`;

interface Pano {
  texture: WebGLTexture;
  layout: Layout;
  style: Style;
}

export interface Look {
  az: number;
  el: number;
  fov: number;
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const norm = (a: number) => ((a % 360) + 360) % 360;

export class PanoView implements Sink {
  static readonly MIN_FOV = 12;
  static readonly MAX_FOV = 100;
  look: Look = { az: 0, el: -2, fov: 75 };
  onLook: (l: Look) => void = () => {};
  labels: Label[] = [];
  layers: Layers = LAYERS;
  /** Null means the fixed light. */
  sun: SunPosition | null = null;
  sunPath: SunPath | null = null;
  trails: TrailPoint[][] = [];
  onMotionLost: () => void = () => {};
  readonly maxTexture: number;

  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly at: (n: string) => WebGLUniformLocation | null;
  private shown: Pano | null = null;
  private pending: Pano | null = null;
  private frame = 0;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private spin = { az: 0, el: 0 };
  private lastMove = 0;
  private motion: { offset: number; basis: Basis | null; stop: () => void } | null = null;
  private readonly cleanup = new AbortController();
  private readonly resize: ResizeObserver;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly overlay: HTMLCanvasElement,
  ) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('Nettleseren støtter ikke WebGL 2, som 3D-visningen trenger.');
    this.gl = gl;
    this.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const p = gl.createProgram();
    for (const [type, src] of [
      [gl.VERTEX_SHADER, VERT],
      [gl.FRAGMENT_SHADER, FRAG],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'Shader-feil');
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    gl.useProgram(p);
    this.program = p;
    const cache = new Map<string, WebGLUniformLocation | null>();
    this.at = (n) => {
      if (!cache.has(n)) cache.set(n, gl.getUniformLocation(this.program, n));
      return cache.get(n)!;
    };
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    this.resize = new ResizeObserver(() => {
      const dpr = Math.min(devicePixelRatio, 2.5);
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
      canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
      this.paint();
    });
    this.resize.observe(canvas);
    this.listen();
  }

  // --- Receiving rendered columns ---

  /** True until the user, or a link, has decided where to look. */
  undecided = false;

  suggest(az: number): void {
    if (!this.undecided) return;
    this.undecided = false;
    this.set({ az });
  }

  begin(layout: Layout, replace: boolean, style: Style): void {
    const { gl } = this;
    if (this.pending && this.pending !== this.shown) gl.deleteTexture(this.pending.texture);
    const same = this.shown && this.shown.layout.width === layout.width && this.shown.layout.rows === layout.rows;
    if (same) {
      this.pending = this.shown!;
      this.pending.style = style;
      return;
    }
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, layout.width, layout.rows);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.pending = { texture, layout, style };
    if (replace && !this.shown) this.shown = this.pending;
  }

  columns(layout: Layout, from: number, to: number, rgba: Uint8ClampedArray<ArrayBuffer>): void {
    const { gl } = this;
    if (!this.pending) return;
    gl.bindTexture(gl.TEXTURE_2D, this.pending.texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, from, 0, to - from, layout.rows, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(rgba.buffer));
    if (this.pending === this.shown) this.paint();
  }

  done(): void {
    if (this.pending && this.pending !== this.shown) {
      if (this.shown) this.gl.deleteTexture(this.shown.texture);
      this.shown = this.pending;
    }
    this.pending = null;
    this.paint();
  }

  // --- Drawing ---

  private basis(): Basis {
    if (this.motion?.basis) return this.motion.basis;
    const a = this.look.az * RAD;
    const e = this.look.el * RAD;
    return {
      right: [Math.cos(a), -Math.sin(a), 0],
      up: [-Math.sin(a) * Math.sin(e), -Math.cos(a) * Math.sin(e), Math.cos(e)],
      forward: [Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)],
    };
  }

  /** Tangent of half the field of view along each axis; `fov` applies to the longer side. */
  private halfSize(): [number, number] {
    const { width: w, height: h } = this.canvas;
    const t = Math.tan((this.look.fov * RAD) / 2) / Math.max(w, h);
    return [w * t, h * t];
  }

  private draw(equirect: boolean): void {
    const { gl, canvas } = this;
    gl.viewport(0, 0, canvas.width, canvas.height);
    const b = this.basis();
    gl.uniform1i(this.at('equirect'), equirect ? 1 : 0);
    gl.uniform1i(this.at('digital'), this.shown?.style === 'digital' ? 1 : 0);
    const { az, el } = this.sun ?? SUN;
    const light = lightAt(el);
    const game = gameSky(el);
    const rgb = (name: string, c: readonly number[], k = 1 / 255) => gl.uniform3f(this.at(name), c[0] * k, c[1] * k, c[2] * k);
    rgb('SUN', [Math.sin(az * RAD) * Math.cos(el * RAD), Math.cos(az * RAD) * Math.cos(el * RAD), Math.sin(el * RAD)], 1);
    rgb('haze', light.haze);
    rgb('middle', light.middle);
    rgb('top', light.top);
    rgb('gameHaze', game.haze);
    rgb('gameTop', game.top);
    rgb('glow', light.sun, 1);
    gl.uniform1f(this.at('day'), light.day);
    gl.uniform1i(this.at('ready'), this.shown ? 1 : 0);
    gl.uniform2fv(this.at('halfSize'), this.halfSize());
    gl.uniform3fv(this.at('right'), b.right);
    gl.uniform3fv(this.at('up'), b.up);
    gl.uniform3fv(this.at('forward'), b.forward);
    if (this.shown) {
      const l = this.shown.layout;
      gl.bindTexture(gl.TEXTURE_2D, this.shown.texture);
      gl.uniform4f(this.at('layout_'), l.width, l.coarseRows, l.rows, l.topPitch);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** The names and symbols for the current direction, on a canvas of any size. */
  private frameFor(width: number, height: number, scale: number, top: number, bottom: number): Frame {
    const b = this.basis();
    const [hx, hy] = this.halfSize();
    return {
      width,
      height,
      scale,
      top,
      bottom,
      heading: this.look.az,
      project: (az, el) => {
        const c = Math.cos(el * RAD);
        const d = [Math.sin(az * RAD) * c, Math.cos(az * RAD) * c, Math.sin(el * RAD)];
        const dot = (v: readonly number[]) => v[0] * d[0] + v[1] * d[1] + v[2] * d[2];
        const f = dot(b.forward);
        if (f < 0.05) return null;
        return [(dot(b.right) / f / hx + 1) * 0.5 * width, (1 - dot(b.up) / f / hy) * 0.5 * height];
      },
    };
  }

  private drawLabels(): void {
    const { overlay, canvas } = this;
    if (overlay.width !== canvas.width) overlay.width = canvas.width;
    if (overlay.height !== canvas.height) overlay.height = canvas.height;
    const g = overlay.getContext('2d')!;
    g.clearRect(0, 0, overlay.width, overlay.height);
    if (!this.shown) return;
    const s = canvas.width / Math.max(1, canvas.clientWidth);
    drawOverlay(g, this.frameFor(canvas.width, canvas.height, s, 66 * s, 104 * s), this.labels, this.layers, this);
  }

  paint = (): void => {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.cleanup.signal.aborted) return;
      const moving = !this.pointers.size && Math.hypot(this.spin.az, this.spin.el) > 0.01;
      if (moving) {
        this.turn(this.spin.az, this.spin.el);
        this.spin.az *= 0.93;
        this.spin.el *= 0.93;
      }
      this.draw(false);
      this.drawLabels();
      this.onLook(this.look);
      if (moving) this.paint();
    });
  };

  // --- Looking around ---

  turn(dAz: number, dEl: number): void {
    this.undecided = false;
    if (this.motion) this.motion.offset += dAz;
    this.look.az = norm(this.look.az + dAz);
    if (!this.motion) this.look.el = clamp(this.look.el + dEl, -89, 89);
    this.paint();
  }

  set(l: Partial<Look>): void {
    if (l.az !== undefined && this.motion) this.motion.offset += l.az - this.look.az;
    Object.assign(this.look, l);
    this.look.az = norm(this.look.az);
    this.look.el = clamp(this.look.el, -89, 89);
    this.look.fov = clamp(this.look.fov, PanoView.MIN_FOV, PanoView.MAX_FOV);
    this.spin = { az: 0, el: 0 };
    this.paint();
  }

  zoom(factor: number): void {
    this.set({ fov: this.look.fov * factor });
  }

  private listen(): void {
    const { canvas, pointers } = this;
    const { signal } = this.cleanup;
    const spread = () => {
      const [a, b] = [...pointers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    canvas.addEventListener(
      'pointerdown',
      (e) => {
        canvas.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        this.spin = { az: 0, el: 0 };
      },
      { signal },
    );
    canvas.addEventListener(
      'pointermove',
      (e) => {
        const p = pointers.get(e.pointerId);
        if (!p) return;
        if (pointers.size === 2) {
          const before = spread();
          p.x = e.clientX;
          p.y = e.clientY;
          const after = spread();
          if (after > 10) this.zoom(before / after);
          return;
        }
        const degPerPx = (2 * this.halfSize()[1]) / canvas.clientHeight / RAD;
        const az = (-(e.clientX - p.x) * degPerPx) / Math.max(0.3, Math.cos(this.look.el * RAD));
        const el = (e.clientY - p.y) * degPerPx;
        p.x = e.clientX;
        p.y = e.clientY;
        this.spin = { az, el: this.motion ? 0 : el };
        this.lastMove = e.timeStamp;
        this.turn(az, el);
      },
      { signal },
    );
    const release = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (e.timeStamp - this.lastMove > 60 || pointers.size) this.spin = { az: 0, el: 0 };
      this.paint();
    };
    canvas.addEventListener('pointerup', release, { signal });
    canvas.addEventListener('pointercancel', release, { signal });
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoom(Math.exp(clamp(e.deltaY, -120, 120) * 0.0015));
      },
      { signal, passive: false },
    );
  }

  // --- Motion control ---

  get moving(): boolean {
    return this.motion !== null;
  }

  /** Must be called from a tap: iPhone only grants sensor access in response to one. */
  async startMotion(): Promise<void> {
    const D = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> } | undefined;
    if (!D) throw new Error('Enheten har ingen bevegelsessensor.');
    if (D.requestPermission && (await D.requestPermission()) !== 'granted') throw new Error('Tilgang til bevegelse ble ikke gitt.');
    this.stopMotion();
    const type = 'ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation';
    const m = { offset: 0, basis: null as Basis | null, stop: () => {} };
    let aligned = false;
    const timer = setTimeout(() => {
      if (m.basis) return;
      this.stopMotion();
      this.onMotionLost();
    }, 2500);
    const on = (ev: Event) => {
      const e = ev as DeviceOrientationEvent & { webkitCompassHeading?: number };
      if (e.alpha === null || e.beta === null || e.gamma === null) return;
      const screenAngle = screen.orientation?.angle ?? 0;
      const raw = orientationBasis(e.alpha, e.beta, e.gamma, screenAngle, 0);
      if (!aligned) {
        aligned = true;
        const absolute = e.absolute || type === 'deviceorientationabsolute';
        // iPhone reports a compass heading separately; without any compass, keep the current direction.
        if (typeof e.webkitCompassHeading === 'number') m.offset = e.webkitCompassHeading - raw.az;
        else if (!absolute) m.offset = this.look.az - raw.az;
      }
      const b = orientationBasis(e.alpha, e.beta, e.gamma, screenAngle, m.offset);
      m.basis = b;
      this.look.az = b.az;
      this.look.el = b.el;
      this.paint();
    };
    window.addEventListener(type, on);
    m.stop = () => {
      clearTimeout(timer);
      window.removeEventListener(type, on);
    };
    this.motion = m;
  }

  stopMotion(): void {
    this.motion?.stop();
    this.motion = null;
    this.paint();
  }

  // --- Export ---

  /** Draws the scene at a given size onto a plain 2D canvas, with the credit Kartverket requires. */
  snapshot(kind: 'view' | 'equirect', credit: string): HTMLCanvasElement {
    const { canvas } = this;
    const [w, h] = [canvas.width, canvas.height];
    const screenScale = w / Math.max(1, canvas.clientWidth);
    const big = this.maxTexture >= 8192 && !matchMedia('(pointer: coarse)').matches;
    if (kind === 'equirect') {
      canvas.width = big ? 8192 : 4096;
      canvas.height = canvas.width / 2;
    }
    this.draw(kind === 'equirect');
    const out = document.createElement('canvas');
    out.width = canvas.width;
    out.height = canvas.height;
    const g = out.getContext('2d')!;
    g.drawImage(canvas, 0, 0);
    canvas.width = w;
    canvas.height = h;
    this.draw(false);
    const [W, H] = [out.width, out.height];
    if (kind === 'view') drawOverlay(g, this.frameFor(W, H, screenScale, 8 * screenScale, 40 * screenScale), this.labels, this.layers, this);
    else {
      const project = (az: number, el: number): [number, number] => [(((az / 360 + 0.5) % 1) + 1) % 1 * W, (0.5 - el / 180) * H];
      // Pixels per degree are fixed here, so names get the size they would have at a normal zoom.
      const frame = { width: W, height: H, scale: W / 4600, top: H * 0.2, bottom: H * 0.3, heading: null, project };
      drawOverlay(g, frame, this.labels, this.layers, this);
      if (this.layers.north) drawGroundRose(g, W, H);
    }
    const size = Math.max(14, Math.round(out.height / (kind === 'view' ? 55 : 110)));
    g.font = `600 ${size}px system-ui, sans-serif`;
    g.textAlign = 'left';
    g.textBaseline = 'bottom';
    g.shadowColor = 'rgba(0,0,0,.7)';
    g.shadowBlur = size / 3;
    g.fillStyle = '#fff';
    // In a 360° image the bottom edge is the ground at your feet, so the text sits just below eye level.
    g.fillText(credit, size, kind === 'view' ? out.height - size * 0.8 : out.height * 0.73);
    return out;
  }

  dispose(): void {
    this.stopMotion();
    this.cleanup.abort();
    this.resize.disconnect();
    cancelAnimationFrame(this.frame);
    for (const p of [this.shown, this.pending]) if (p) this.gl.deleteTexture(p.texture);
    this.gl.deleteProgram(this.program);
  }
}
