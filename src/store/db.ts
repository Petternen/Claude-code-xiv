/** Everything kept on this device: placed map pictures, downloaded areas and walking routes. Nothing here is ever uploaded. */
import type { Known, TerrainOptions } from '../geo/contours';
import type { Matrix, Tie } from '../geo/fit';
import type { GpxRoute, Profile } from '../geo/gpx';
import type { LatLon } from '../geo/projection';
import type { Patch } from '../geo/terrain';

export interface MapPicture {
  id: string;
  name: string;
  created: number;
  image: Blob;
  width: number;
  height: number;
  ties: Tie[];
  /** UTM33 to pixels. */
  toPx: Matrix;
  /** Straightened copy for the map screen, and its corners there. */
  overlay: Blob;
  corners: { west: number; south: number; east: number; north: number };
  visible: boolean;
  opacity: number;
  known: Known[];
  options: TerrainOptions;
  /** Terrain calculated from the contour lines. */
  terrain: Patch | null;
  /** Typical difference from the measured terrain, when it has been compared. */
  checked: number | null;
}

export interface Area {
  id: string;
  name: string;
  created: number;
  centre: LatLon;
  /** Side in kilometres. */
  side: number;
  bytes: number;
  patches: StoredPatch[];
}

/** Heights in decimetres take half the room, with far more precision than the source has. */
export interface StoredPatch extends Omit<Patch, 'heights'> {
  heights: Int16Array;
}

export interface StoredRoute extends GpxRoute {
  id: string;
  created: number;
  /** Metres. */
  length: number;
  /** Missing until heights could be fetched, when the file had none. */
  profile: Profile | null;
  visible: boolean;
}

type Stores = { maps: MapPicture; areas: Area; routes: StoredRoute };

let db: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  db ??= new Promise((ok, no) => {
    const r = indexedDB.open('utsikt', 2);
    r.onupgradeneeded = () => {
      for (const name of ['maps', 'areas', 'routes']) if (!r.result.objectStoreNames.contains(name)) r.result.createObjectStore(name, { keyPath: 'id' });
    };
    r.onsuccess = () => {
      // A newer version of the app in another tab must not have to wait for this one.
      r.result.onversionchange = () => {
        r.result.close();
        db = null;
      };
      ok(r.result);
    };
    r.onerror = () => no(r.error);
    r.onblocked = () => no(new Error('Lukk andre faner med Utsikt, og prøv igjen.'));
  });
  db.catch(() => (db = null));
  return db;
}

const run = async <T>(store: keyof Stores, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
  const d = await open();
  return new Promise((ok, no) => {
    const t = d.transaction(store, mode);
    const r = f(t.objectStore(store));
    t.oncomplete = () => ok(r.result);
    t.onerror = t.onabort = () =>
      no(t.error?.name === 'QuotaExceededError' ? new Error('Ikke nok plass på enheten. Slett et område eller kart først.') : (t.error ?? new Error('Lagring mislyktes')));
  });
};

const listeners = new Set<() => void>();
export const onStoreChange = (f: () => void): (() => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

export const all = async <K extends keyof Stores>(store: K): Promise<Stores[K][]> =>
  (await run<Stores[K][]>(store, 'readonly', (s) => s.getAll())).sort((a, b) => b.created - a.created);

export async function put<K extends keyof Stores>(store: K, value: Stores[K]): Promise<void> {
  await run(store, 'readwrite', (s) => s.put(value));
  // Asks the browser not to clear the storage when the device runs low.
  void navigator.storage?.persist?.();
  listeners.forEach((f) => f());
}

export async function remove(store: keyof Stores, id: string): Promise<void> {
  await run(store, 'readwrite', (s) => s.delete(id));
  listeners.forEach((f) => f());
}

export const unpack = (p: StoredPatch): Patch => {
  const heights = new Float32Array(p.heights.length);
  for (let i = 0; i < heights.length; i++) heights[i] = p.heights[i] / 10;
  return { ...p, heights };
};
export const pack = (p: Patch): StoredPatch => {
  const heights = new Int16Array(p.heights.length);
  for (let i = 0; i < heights.length; i++) heights[i] = Math.round(p.heights[i] * 10);
  return { ...p, heights };
};
