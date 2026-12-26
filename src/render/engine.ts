/** Fetches terrain for a viewpoint and spreads the rendering over a few background workers. */
import { canopyFrom, dropFalseTrees } from '../geo/canopy';
import { classAt, classifyCover, classifySpecies, coverUrl, mapUrl, speciesUrl } from '../geo/landcover';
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
import { bestDirection, DEFAULTS, layoutFor, type CoverImage, type Layout, type MapImage, type Options, type SceneData, type Style } from './panorama';
import type { Label, LocalTrees, PlaceRow } from './labels';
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

let places: Promise<PlaceRow[]> | null = null;

/** Known places in all of Norway, fetched once and shared between viewpoints. */
function allPlaces(): Promise<PlaceRow[]> {
  places ??= fetch('./places.json').then((r) => {
    if (!r.ok) throw new Error(`places.json: ${r.status}`);
    return r.json();
  });
  places.catch(() => (places = null));
  return places;
}

/** Laser surface is fetched for the three nearest levels; farther off, trees are smaller than a pixel. */
const TREE_LEVELS = 3;
const SPECIES_SIZE = new Map([
  [5120, 640],
  [20480, 1024],
]);

interface TreeData {
  surfaces: (Float32Array | null)[];
  species: (CoverImage | null)[];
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

  /** `urgent` work goes ahead of what is already waiting. */
  run<T>(job: Job, urgent = false): Promise<T> {
    return new Promise((done, fail) => {
      this.queue[urgent ? 'unshift' : 'push']({ job, done: done as (v: unknown) => void, fail });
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
  begin(layout: Layout, replace: boolean, style: Style): void;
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
  private options: Options = DEFAULTS;
  private treesLoaded = false;
  private treeData: Promise<TreeData> | null = null;
  private status: Status = { phase: 'loading', progress: 0, ground: null };
  onStatus: (s: Status) => void = () => {};
  onLabels: (l: Label[]) => void = () => {};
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

  attach(sink: Sink, options: Options): void {
    this.sink = sink;
    this.options = options;
    this.onStatus(this.status);
    if (this.scene) void this.redraw();
  }

  /** Stops drawing but keeps the terrain, so reopening the same point is quick. */
  detach(): void {
    this.sink = null;
    this.job++;
    this.pool.cancelQueued();
  }

  change(options: Options): void {
    if (JSON.stringify(options) === JSON.stringify(this.options)) return;
    this.options = options;
    if (this.scene) void this.redraw();
  }

  /** Fetches whatever the current options need, then draws. */
  private async redraw(): Promise<void> {
    const { options } = this;
    if (options.style === 'map') await this.loadMaps();
    if (options.trees && this.detailed && !this.treesLoaded) await this.loadTrees();
    if (options === this.options) await this.draw();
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
      if (this.options.trees) this.treeData ??= this.fetchTrees();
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
      await this.redraw();
    } catch (e) {
      if (!signal.aborted) this.onError(e instanceof Error ? e : new Error(String(e)));
    }
  }

  private use(scene: SceneData): void {
    this.scene = scene;
    this.mapsLoaded = false;
    this.treesLoaded = false;
    this.pool.setScene(scene);
  }

  /** Raw laser surface and tree species. Needs only the position, so it can load beside the terrain. */
  private async fetchTrees(): Promise<TreeData> {
    const { signal } = this.abort;
    const [surfaces, species] = await Promise.all([
      Promise.all(
        FULL_LEVELS.slice(0, TREE_LEVELS).map(async (l): Promise<Float32Array | null> => {
          try {
            const r = await get(elevationUrl(this.bbox(l), l.size, 'dom'), signal);
            return parseElevationTiff(r.body).data;
          } catch {
            return null;
          }
        }),
      ),
      Promise.all(
        FULL_LEVELS.map(async (l): Promise<CoverImage | null> => {
          const size = SPECIES_SIZE.get(l.half);
          if (!size) return null;
          try {
            const { rgba } = await pixels(speciesUrl(this.bbox(l), size), signal);
            return { size, classes: classifySpecies(rgba) };
          } catch {
            return null;
          }
        }),
      ),
    ]);
    return { surfaces, species };
  }

  private async loadTrees(): Promise<void> {
    const scene = this.scene;
    if (!scene) return;
    const { signal } = this.abort;
    this.set({ progress: 0, phase: 'detail' });
    const { surfaces, species } = await (this.treeData ??= this.fetchTrees());
    // What failed is asked for again next time.
    if (surfaces.slice(0, TREE_LEVELS).some((v) => !v)) this.treeData = null;
    if (signal.aborted || !this.scene) return;
    const canopies = this.scene.levels.map((l, i) => {
      const s = surfaces[i];
      return s && s.length === l.heights.length ? canopyFrom(l, s) : null;
    });
    if (canopies.slice(0, TREE_LEVELS).some((c) => !c)) this.set({ warning: 'Noen tredata mangler. Skogen vises ikke overalt.' });
    const { levels, covers } = this.scene;
    canopies.forEach((c, i) => {
      if (c) dropFalseTrees(levels[i], c, (x, y) => classAt(levels, covers, x, y, i), (x, y) => classAt(levels, species, x, y, i));
    });
    // Maps may have arrived meanwhile, so build on the current scene.
    this.scene = { ...this.scene, canopies, species };
    this.treesLoaded = canopies.slice(0, TREE_LEVELS).every(Boolean);
    this.pool.setScene(this.scene);
  }

  private async findPlaces(id: number): Promise<void> {
    try {
      const { lat, lon } = this.origin;
      const near = (await allPlaces()).filter((p) => Math.abs(p[3] - lat) < 1.7 && Math.abs(p[4] - lon) < 3.6);
      if (id !== this.job) return;
      const labels = await this.pool.run<Label[]>({ type: 'labels', options: this.options, places: near }, true);
      if (id === this.job) this.onLabels(labels);
    } catch (e) {
      if (id === this.job && !this.abort.signal.aborted && (e as Error).name !== 'AbortError')
        this.set({ warning: 'Stedsnavnene kunne ikke hentes.' });
    }
  }

  /** Trees measured by laser within about 1 km: spruce, pine and broadleaf. */
  async localTrees(): Promise<(LocalTrees | null)[]> {
    if (!this.detailed) throw new Error('Terrenget lastes fortsatt');
    if (!this.treesLoaded) await this.loadTrees();
    return this.pool.run({ type: 'trees' });
  }

  private async loadMaps(): Promise<void> {
    const scene = this.scene;
    if (!scene || this.mapsLoaded) return;
    this.set({ progress: 0, phase: this.detailed ? 'detail' : 'preview' });
    const maps = await Promise.all(
      scene.levels.map((l): Promise<MapImage | null> => pixels(mapUrl(this.bbox(l), 1024), this.abort.signal).catch(() => null)),
    );
    // A finer scene has replaced this one; its own redraw will fetch maps again.
    if (scene.levels !== this.scene?.levels || this.abort.signal.aborted) return;
    if (maps.some((m) => !m)) this.set({ warning: 'Deler av kartet kunne ikke hentes.' });
    this.scene = { ...this.scene, maps };
    this.mapsLoaded = maps.every(Boolean);
    this.pool.setScene(this.scene);
  }

  private async draw(): Promise<void> {
    if (!this.sink || !this.scene) return;
    const id = ++this.job;
    const { options, sink, detailed } = this;
    this.pool.cancelQueued();
    this.set({ phase: detailed ? 'detail' : 'preview', progress: 0 });
    try {
      const h = await this.pool.run<{ pitch: Float32Array; dist: Float32Array; ground: number }>({ type: 'horizon', options, count: 720 });
      if (id !== this.job) return;
      this.set({ ground: h.ground });
      sink.suggest(bestDirection(h.pitch, h.dist));
      const top = Math.min(89, Math.max(5, Math.max(...h.pitch) + 4));
      const small = memory < 4 || this.maxTexture < 8192;
      const width = detailed ? (small ? 4096 : 8192) : 2048;
      const layout = layoutFor(width, top);
      sink.begin(layout, !detailed, options.style);
      if (detailed) void this.findPlaces(id);
      const slice = 128;
      let left = width / slice;
      // Start in the north and spread both ways, matching the default viewing direction.
      const order = Array.from({ length: left }, (_, i) => (i % 2 ? left - (i + 1) / 2 : i / 2));
      await Promise.all(
        order.map(async (i) => {
          const job = { type: 'columns' as const, options, layout, from: i * slice, to: (i + 1) * slice };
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
  async model(): Promise<{ level: Level; size: number; rgba: Uint8ClampedArray<ArrayBuffer> }> {
    if (!this.scene) throw new Error('Terrenget lastes fortsatt');
    const { options } = this;
    if (options.style === 'map') await this.loadMaps();
    const i = this.scene.levels.findIndex((l) => l.half === 5120);
    const level = this.scene.levels[i];
    const map = options.style === 'map' ? this.scene.maps[i] : null;
    if (map) return { level, size: map.size, rgba: new Uint8ClampedArray(map.rgba) };
    const size = 1024;
    return { level, size, rgba: await this.pool.run({ type: 'overhead', options, level: i, size }) };
  }

  dispose(): void {
    this.job++;
    this.abort.abort();
    this.pool.dispose();
  }
}
