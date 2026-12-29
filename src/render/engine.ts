/** Fetches terrain for a viewpoint and spreads the rendering over a few background workers. */
import { canopyFrom, dropFalseTrees } from '../geo/canopy';
import { classAt, classifyCover, classifySpecies, coverUrl, mapUrl, speciesUrl, type CoverImage } from '../geo/landcover';
import { apply } from '../geo/fit';
import { toUtm33, type LatLon } from '../geo/projection';
import { get, loadLevel, pixels } from '../geo/load';
import { hasGround, sceneryFrom } from '../geo/patches';
import { all, onStoreChange, unpack, type MapPicture } from '../store/db';
import { drape, tileImage } from './drape';
import {
  boundsAround,
  elevationUrl,
  FULL_LEVELS,
  parseElevationTiff,
  PREVIEW_LEVELS,
  type Level,
  type LevelSpec,
  type Patch,
} from '../geo/terrain';
import { bestDirection, DEFAULTS, layoutFor, type Layout, type MapImage, type Options, type SceneData, type Style } from './panorama';
import type { Label, LocalTrees, PlaceRow } from './labels';
import type { Line, TrailPoint } from './trail';
import type { Request } from './worker';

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
  done(): void;
}

export type Phase = 'loading' | 'preview' | 'detail' | 'ready';

export interface Status {
  phase: Phase;
  /** Rendering progress 0–1 for the current picture. */
  progress: number;
  ground: number | null;
  /** Apparent skyline in degrees, evenly spaced from north. */
  horizon?: Float32Array;
  /** Set when a usable picture is shown but something is missing. */
  warning?: string;
  /** Without a connection: a paper map that terrain can be made from, waiting for a yes. */
  offer?: { name: string; error: number | null };
  /** Where the terrain comes from when it was not fetched for this very point. */
  source?: { kind: 'area' | 'map'; name: string };
  /** A picture of the user's own map lies on the terrain. */
  draped?: boolean;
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
  private failed: Error | null = null;
  private lines: Line[] = [];
  /** What the names and routes on screen were worked out for; the light does not matter to them. */
  private named = '';
  private traced = '';
  private readonly unwatch = onStoreChange(() => (this.mapsLoaded = false));
  private status: Status = { phase: 'loading', progress: 0, ground: null };
  onStatus: (s: Status) => void = () => {};
  onLabels: (l: Label[]) => void = () => {};
  onTrails: (t: TrailPoint[][]) => void = () => {};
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
    this.named = this.traced = '';
    this.onStatus(this.status);
    if (this.failed) this.onError(this.failed);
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
    const light = JSON.stringify({ ...options, sun: null }) === JSON.stringify({ ...this.options, sun: null });
    this.options = options;
    if (this.scene) void this.redraw(light);
  }

  /** Walking routes to show in the picture. */
  setRoutes(lines: Line[]): void {
    this.lines = lines;
    this.traced = '';
    if (this.sink && this.scene && this.detailed) void this.trace();
  }

  private shape(): string {
    const { eyeHeight, trees, style } = this.options;
    return [eyeHeight, trees && this.treesLoaded, style === 'digital'].join();
  }

  private async trace(): Promise<void> {
    const shape = this.shape();
    if (this.traced === shape) return;
    this.traced = shape;
    const { lines } = this;
    try {
      const trails = await Promise.all(lines.map((line) => this.pool.run<TrailPoint[]>({ type: 'trail', options: this.options, line }, true)));
      if (this.traced === shape && lines === this.lines) this.onTrails(trails);
    } catch (e) {
      if (this.traced === shape) this.traced = '';
      if (!this.abort.signal.aborted && (e as Error).name !== 'AbortError') this.set({ warning: 'Ruten kunne ikke vises i bildet.' });
    }
  }

  /** Fetches whatever the current options need, then draws. */
  private async redraw(quick = false): Promise<void> {
    const { options } = this;
    if (options.style === 'map') await this.loadMaps();
    if (options.trees && this.detailed && !this.treesLoaded) await this.loadTrees();
    if (options === this.options) await this.draw(quick);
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
      if (signal.aborted) return;
      try {
        if (!this.scene && (await this.withoutNetwork())) return;
      } catch {
        // Unreadable storage: the original error says what matters.
      }
      if (signal.aborted) return;
      const lost = e instanceof Error && e.message.startsWith('Får ikke kontakt') && !this.scene;
      this.fail(lost ? new Error('Får ikke kontakt med karttjenesten, og stedet er ikke lagret. Last ned området under «Mine kart» når du har nett.') : e);
    }
  }

  private fail(e: unknown): void {
    this.failed = e instanceof Error ? e : new Error(String(e));
    this.onError(this.failed);
  }

  /** Falls back to a downloaded area, or offers to use the contour lines of a paper map. */
  private async withoutNetwork(): Promise<boolean> {
    for (const a of await all('areas')) {
      const patches = a.patches.map(unpack);
      // The coarse surroundings reach far, but only the detailed squares are worth standing in.
      if (!hasGround(patches.filter((p) => p.half <= 5120), this.origin)) continue;
      this.useStored(patches, { kind: 'area', name: a.name });
      return true;
    }
    const maps = await all('maps');
    const map = maps.find((m) => m.terrain && hasGround([m.terrain], this.origin));
    if (!map) {
      const [x, y] = this.xy;
      const near = maps.find((m) => {
        const [u, v] = apply(m.toPx, [x, y]);
        return u >= 0 && v >= 0 && u < m.width && v < m.height;
      });
      if (!near) return false;
      this.fail(new Error(`Får ikke kontakt med karttjenesten. «${near.name}» dekker stedet, men har ikke terreng ennå. Lag det under «Mine kart».`));
      return true;
    }
    this.accept = () => this.useStored([map.terrain!], { kind: 'map', name: map.name });
    this.set({ offer: { name: map.name, error: map.checked } });
    return true;
  }

  /** Makes the terrain that was offered. */
  accept: () => void = () => {};

  private useStored(patches: Patch[], source: Status['source']): void {
    if (this.abort.signal.aborted) return;
    this.detailed = true;
    this.use({ origin: this.origin, ...sceneryFrom(patches, this.origin), maps: [] });
    this.treesLoaded = true;
    this.set({ offer: undefined, source });
    void this.redraw();
  }

  private use(scene: SceneData): void {
    this.scene = scene;
    this.mapsLoaded = false;
    this.treesLoaded = false;
    this.named = this.traced = '';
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
    if (surfaces.some((v) => !v)) this.treeData = null;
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
    const shape = this.shape();
    if (this.named === shape) return;
    try {
      const { lat, lon } = this.origin;
      const near = (await allPlaces()).filter((p) => Math.abs(p[3] - lat) < 1.7 && Math.abs(p[4] - lon) < 3.6);
      if (id !== this.job) return;
      const labels = await this.pool.run<Label[]>({ type: 'labels', options: this.options, places: near }, true);
      if (id !== this.job) return;
      this.named = shape;
      this.onLabels(labels);
    } catch (e) {
      if (id === this.job && !this.abort.signal.aborted && (e as Error).name !== 'AbortError')
        this.set({ warning: 'Stedsnavnene kunne ikke hentes.' });
    }
  }

  /** Trees measured by laser within about 1 km: spruce, pine and broadleaf. */
  async localTrees(): Promise<(LocalTrees | null)[]> {
    if (!this.detailed) throw new Error('Terrenget lastes fortsatt');
    if (this.status.source) throw new Error('Trærne er ikke målt her');
    if (!this.treesLoaded) await this.loadTrees();
    return this.pool.run({ type: 'trees' });
  }

  private async loadMaps(): Promise<void> {
    const scene = this.scene;
    if (!scene || this.mapsLoaded) return;
    this.set({ progress: 0, phase: this.detailed ? 'detail' : 'preview' });
    const { signal } = this.abort;
    const own = (await all('maps').catch((): MapPicture[] => [])).filter((m) => m.visible);
    const base = await Promise.all(
      scene.levels.map((l): Promise<MapImage | null> => {
        // Stored terrain means there is no connection, but the map tiles of the area may be there.
        if (this.status.source) return l.half <= 5120 ? tileImage(l, 1024, signal).catch(() => null) : Promise.resolve(null);
        return pixels(mapUrl(this.bbox(l), 1024), signal).catch(() => null);
      }),
    );
    const { maps, draped } = await drape(scene.levels, base, own);
    // A finer scene has replaced this one; its own redraw will fetch maps again.
    if (scene.levels !== this.scene?.levels || this.abort.signal.aborted) return;
    this.set({ draped });
    if (!this.status.source && base.some((m) => !m)) this.set({ warning: 'Deler av kartet kunne ikke hentes.' });
    this.scene = { ...this.scene, maps };
    this.mapsLoaded = !!this.status.source || base.every(Boolean);
    this.pool.setScene(this.scene);
  }

  /** `quick` shows a coarse picture first, so moving the sun answers at once. */
  private async draw(quick = false): Promise<void> {
    if (!this.sink || !this.scene) return;
    const id = ++this.job;
    const { options, sink, detailed } = this;
    this.pool.cancelQueued();
    this.set({ phase: detailed ? 'detail' : 'preview', progress: 0 });
    try {
      const h = await this.pool.run<{ pitch: Float32Array; dist: Float32Array; ground: number }>({ type: 'horizon', options, count: 720 });
      if (id !== this.job) return;
      this.set({ ground: h.ground, horizon: h.pitch });
      sink.suggest(bestDirection(h.pitch, h.dist));
      const top = Math.min(89, Math.max(5, Math.max(...h.pitch) + 4));
      const small = memory < 4 || this.maxTexture < 8192;
      const width = detailed ? (small ? 4096 : 8192) : 2048;
      if (detailed) {
        void this.findPlaces(id);
        void this.trace();
      }
      if (quick && detailed && !(await this.paint(id, 2048, top, false))) return;
      if (!(await this.paint(id, width, top, true))) return;
      if (detailed) this.set({ phase: 'ready', progress: 1 });
    } catch (e) {
      if (id === this.job && !this.abort.signal.aborted) this.onError(e instanceof Error ? e : new Error(String(e)));
    }
  }

  /** Draws one picture strip by strip; false when a newer one has taken over. */
  private async paint(id: number, width: number, top: number, report: boolean): Promise<boolean> {
    const { options, sink, detailed } = this;
    if (!sink) return false;
    const layout = layoutFor(width, top);
    sink.begin(layout, !detailed, options.style);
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
        left--;
        if (report) this.set({ progress: 1 - left / order.length });
      }),
    );
    if (id !== this.job) return false;
    sink.done();
    return true;
  }

  /** Terrain and texture for the rotating model (10 km across). */
  async model(): Promise<{ level: Level; size: number; rgba: Uint8ClampedArray<ArrayBuffer> }> {
    if (!this.scene) throw new Error('Terrenget lastes fortsatt');
    const { options } = this;
    if (options.style === 'map') await this.loadMaps();
    const i = this.scene.levels.findIndex((l) => l.half === 5120);
    const level = this.scene.levels[i];
    const map = options.style === 'map' ? this.scene.maps[i] : null;
    // Holes in the map show the ordinary ground, which only the renderer can paint.
    const whole = map?.rgba.every((v, k) => k % 4 !== 3 || v > 127);
    if (map && whole) return { level, size: map.size, rgba: new Uint8ClampedArray(map.rgba) };
    const size = 1024;
    return { level, size, rgba: await this.pool.run({ type: 'overhead', options, level: i, size }) };
  }

  dispose(): void {
    this.job++;
    this.abort.abort();
    this.unwatch();
    this.pool.dispose();
  }
}
