/** Fetches terrain for a viewpoint and spreads the rendering over a few background workers. */
import { classifyCover, coverUrl, mapUrl } from '../geo/landcover';
import { toUtm33, type LatLon } from '../geo/projection';
import {
  boundsAround,
  elevationUrl,
  fillAbroad,
  FULL_LEVELS,
  makeLevel,
  parseElevationTiff,
  PREVIEW_LEVELS,
  type Level,
  type LevelSpec,
} from '../geo/terrain';
import { bestDirection, layoutFor, type CoverImage, type Layout, type MapImage, type SceneData, type Style } from './panorama';
import type { Request } from './worker';

/** Normal answers take 1–3 s, so give up early once, then allow for a slow connection. */
const TIMEOUTS = [9000, 30000];

/** One retry: Kartverket's services occasionally leave a request hanging. */
async function get(url: string, signal: AbortSignal): Promise<{ type: string; body: ArrayBuffer }> {
  for (let attempt = 0; ; attempt++) {
    const limit = new AbortController();
    const stop = () => limit.abort();
    const timer = setTimeout(stop, TIMEOUTS[attempt]);
    signal.addEventListener('abort', stop);
    try {
      signal.throwIfAborted();
      const r = await fetch(url, { signal: limit.signal });
      if (!r.ok) throw new Error(`Karttjenesten svarte ${r.status}`);
      // Read the body here, so the time limit covers the whole transfer.
      return { type: r.headers.get('content-type') ?? '', body: await r.arrayBuffer() };
    } catch (e) {
      if (signal.aborted) throw e;
      if (attempt < 1) continue;
      if (limit.signal.aborted) throw new Error('Karttjenesten svarer ikke. Prøv igjen om litt.');
      // The browser's own network errors are in English and say nothing useful.
      throw e instanceof TypeError ? new Error('Får ikke kontakt med karttjenesten. Sjekk nettforbindelsen.') : e;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  }
}

async function pixels(url: string, signal: AbortSignal): Promise<{ size: number; rgba: Uint8ClampedArray }> {
  const r = await get(url, signal);
  if (!r.type.startsWith('image/')) throw new Error('Karttjenesten svarte ikke med et bilde');
  const bmp = await createImageBitmap(new Blob([r.body], { type: r.type }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0);
  bmp.close();
  return { size: c.width, rgba: g.getImageData(0, 0, c.width, c.height).data };
}

async function loadLevel(x: number, y: number, spec: LevelSpec, signal: AbortSignal): Promise<Level> {
  const r = await get(elevationUrl(boundsAround(x, y, spec.half), spec.size), signal);
  const { width, height, data } = parseElevationTiff(r.body);
  if (width !== spec.size || height !== spec.size) throw new Error('Høydedata har feil størrelse');
  const level = makeLevel(x, y, spec, data);
  await fillAbroad(level, async (u) => (await pixels(u, signal)).rgba);
  return level;
}

const coverSize = (s: LevelSpec) => (s.half <= 5120 ? 512 : 1024);

/** Omit is not distributive over unions, so spell it out. */
type Job = Request extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;

class Pool {
  private readonly workers: Worker[];
  private readonly idle: Worker[];
  private queue: { job: Job; done: (v: unknown) => void; fail: (e: Error) => void }[] = [];
  private running = new Map<number, { worker: Worker; done: (v: unknown) => void; fail: (e: Error) => void }>();
  private next = 1;

  constructor(readonly size: number) {
    this.workers = Array.from({ length: size }, () => {
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = ({ data }) => {
        const r = this.running.get(data.id);
        if (!r) return;
        this.running.delete(data.id);
        this.idle.push(w);
        if (data.error) r.fail(new Error(data.error));
        else r.done(data.result);
        this.pump();
      };
      w.onerror = (e) => {
        for (const [id, r] of this.running)
          if (r.worker === w) {
            this.running.delete(id);
            r.fail(new Error(e.message || 'Tegningen stoppet uventet'));
          }
      };
      return w;
    });
    this.idle = [...this.workers];
  }

  setScene(data: SceneData): void {
    for (const w of this.workers) w.postMessage({ type: 'scene', data } satisfies Request);
  }

  run<T>(job: Job): Promise<T> {
    return new Promise((done, fail) => {
      this.queue.push({ job, done: done as (v: unknown) => void, fail });
      this.pump();
    });
  }

  /** Drops work that has not started; the promises are rejected so callers can stop waiting. */
  cancelQueued(): void {
    const q = this.queue;
    this.queue = [];
    for (const j of q) j.fail(new DOMException('Avbrutt', 'AbortError'));
  }

  dispose(): void {
    this.cancelQueued();
    for (const w of this.workers) w.terminate();
  }

  private pump(): void {
    while (this.idle.length && this.queue.length) {
      const worker = this.idle.pop()!;
      const { job, done, fail } = this.queue.shift()!;
      const id = this.next++;
      this.running.set(id, { worker, done, fail });
      worker.postMessage({ ...job, id });
    }
  }
}

export interface Sink {
  /** Direction worth showing first; ignored once the user has a direction of their own. */
  suggest(az: number): void;
  begin(layout: Layout, replace: boolean): void;
  columns(layout: Layout, from: number, to: number, rgba: Uint8ClampedArray<ArrayBuffer>): void;
  done(layout: Layout): void;
}

export type Phase = 'loading' | 'preview' | 'detail' | 'ready';

export interface Status {
  phase: Phase;
  /** Rendering progress 0–1 for the current picture. */
  progress: number;
  ground: number | null;
  /** Set when a usable picture is shown but something is missing. */
  warning?: string;
}

const mobile = matchMedia('(pointer: coarse)').matches;
const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 8;

export class Engine {
  private readonly abort = new AbortController();
  private readonly pool = new Pool(Math.max(1, Math.min(mobile ? 3 : 6, (navigator.hardwareConcurrency || 4) - 1)));
  private readonly xy: [number, number];
  private scene: SceneData | null = null;
  private mapsLoaded = false;
  private detailed = false;
  private job = 0;
  private sink: Sink | null = null;
  private eyeHeight = 1.7;
  private style: Style = 'natural';
  private status: Status = { phase: 'loading', progress: 0, ground: null };
  onStatus: (s: Status) => void = () => {};
  onError: (e: Error) => void = () => {};

  constructor(
    readonly origin: LatLon,
    private readonly maxTexture: number,
  ) {
    this.xy = toUtm33(origin.lat, origin.lon);
    void this.load();
  }

  private set(s: Partial<Status>): void {
    this.status = { ...this.status, ...s };
    this.onStatus(this.status);
  }

  attach(sink: Sink, eyeHeight: number, style: Style): void {
    this.sink = sink;
    this.eyeHeight = eyeHeight;
    this.style = style;
    this.onStatus(this.status);
    if (this.scene) void this.draw();
  }

  /** Stops drawing but keeps the terrain, so reopening the same point is quick. */
  detach(): void {
    this.sink = null;
    this.job++;
    this.pool.cancelQueued();
  }

  async change(eyeHeight: number, style: Style): Promise<void> {
    if (eyeHeight === this.eyeHeight && style === this.style) return;
    this.eyeHeight = eyeHeight;
    this.style = style;
    if (style === 'map') await this.loadMaps();
    if (this.scene) await this.draw();
  }

  private bbox = (s: LevelSpec) => boundsAround(this.xy[0], this.xy[1], s.half);

  private async load(): Promise<void> {
    const [x, y] = this.xy;
    const { signal } = this.abort;
    const cover = async (s: LevelSpec): Promise<CoverImage | null> => {
      try {
        const { size, rgba } = await pixels(coverUrl(this.bbox(s), coverSize(s)), signal);
        return { size, classes: classifyCover(rgba, size) };
      } catch {
        return null; // The picture is still useful with elevation-based colours only.
      }
    };
    const covers = new Map(FULL_LEVELS.slice(1).map((s) => [s.half, cover(s)]));
    const coversFor = (specs: LevelSpec[]) => Promise.all(specs.map((s) => covers.get(s.half) ?? null));
    try {
      const preview = await Promise.all(PREVIEW_LEVELS.map((s) => loadLevel(x, y, s, signal)));
      this.use({ origin: this.origin, levels: preview, covers: await coversFor(PREVIEW_LEVELS), maps: [] });
      void this.draw();
      const full = await Promise.allSettled(FULL_LEVELS.map((s) => loadLevel(x, y, s, signal)));
      if (signal.aborted) return;
      const levels: Level[] = [];
      full.forEach((r, i) => {
        const fallback = preview.find((p) => p.half === FULL_LEVELS[i].half);
        if (r.status === 'fulfilled') levels.push(r.value);
        else if (fallback) levels.push(fallback);
      });
      const c = await coversFor(levels);
      const missing = full.some((r) => r.status === 'rejected') || c.slice(1).some((v) => !v);
      this.detailed = true;
      this.use({ origin: this.origin, levels, covers: c, maps: [] });
      if (missing) this.set({ warning: 'Noen kartdata mangler. Bildet er grovere enn vanlig.' });
      if (this.style === 'map') await this.loadMaps();
      await this.draw();
    } catch (e) {
      if (!signal.aborted) this.onError(e instanceof Error ? e : new Error(String(e)));
    }
  }

  private use(scene: SceneData): void {
    this.scene = scene;
    this.mapsLoaded = false;
    this.pool.setScene(scene);
  }

  private async loadMaps(): Promise<void> {
    const scene = this.scene;
    if (!scene || this.mapsLoaded) return;
    this.set({ progress: 0, phase: this.detailed ? 'detail' : 'preview' });
    const maps = await Promise.all(
      scene.levels.map((l): Promise<MapImage | null> => pixels(mapUrl(this.bbox(l), 1024), this.abort.signal).catch(() => null)),
    );
    if (scene !== this.scene || this.abort.signal.aborted) return;
    if (maps.some((m) => !m)) this.set({ warning: 'Deler av kartet kunne ikke hentes.' });
    this.scene = { ...scene, maps };
    this.mapsLoaded = maps.every(Boolean);
    this.pool.setScene(this.scene);
  }

  private async draw(): Promise<void> {
    if (!this.sink || !this.scene) return;
    const id = ++this.job;
    const { eyeHeight, style, sink, detailed } = this;
    this.pool.cancelQueued();
    this.set({ phase: detailed ? 'detail' : 'preview', progress: 0 });
    try {
      const h = await this.pool.run<{ pitch: Float32Array; dist: Float32Array; ground: number }>({ type: 'horizon', eyeHeight, count: 720 });
      if (id !== this.job) return;
      this.set({ ground: h.ground });
      sink.suggest(bestDirection(h.pitch, h.dist));
      const top = Math.min(89, Math.max(5, Math.max(...h.pitch) + 4));
      const small = memory < 4 || this.maxTexture < 8192;
      const width = detailed ? (small ? 4096 : 8192) : 2048;
      const layout = layoutFor(width, top);
      sink.begin(layout, !detailed);
      const slice = 128;
      let left = width / slice;
      // Start in the north and spread both ways, matching the default viewing direction.
      const order = Array.from({ length: left }, (_, i) => (i % 2 ? left - (i + 1) / 2 : i / 2));
      await Promise.all(
        order.map(async (i) => {
          const job = { type: 'columns' as const, eyeHeight, style, layout, from: i * slice, to: (i + 1) * slice };
          const rgba = await this.pool.run<Uint8ClampedArray<ArrayBuffer>>(job);
          if (id !== this.job) return;
          sink.columns(layout, job.from, job.to, rgba);
          this.set({ progress: 1 - --left / order.length });
        }),
      );
      if (id !== this.job) return;
      sink.done(layout);
      if (detailed) this.set({ phase: 'ready', progress: 1 });
    } catch (e) {
      if (id === this.job && !this.abort.signal.aborted) this.onError(e instanceof Error ? e : new Error(String(e)));
    }
  }

  /** Terrain and texture for the rotating model (10 km across). */
  async model(style: Style): Promise<{ level: Level; size: number; rgba: Uint8ClampedArray<ArrayBuffer> }> {
    if (!this.scene) throw new Error('Terrenget lastes fortsatt');
    if (style === 'map') await this.loadMaps();
    const i = this.scene.levels.findIndex((l) => l.half === 5120);
    const level = this.scene.levels[i];
    const map = style === 'map' ? this.scene.maps[i] : null;
    if (map) return { level, size: map.size, rgba: new Uint8ClampedArray(map.rgba) };
    const size = 1024;
    return { level, size, rgba: await this.pool.run({ type: 'overhead', style: 'natural', level: i, size }) };
  }

  dispose(): void {
    this.job++;
    this.abort.abort();
    this.pool.dispose();
  }
}
