/** Walking routes from GPX files. They stay on the device; only missing heights are looked up at Kartverket. */
import { along, climb, distances, parseGpx, walkingMinutes, type GpxRoute, type Profile } from '../geo/gpx';
import { get } from '../geo/load';
import { insideNorway } from '../geo/terrain';
import { put, type StoredRoute } from './db';

const LARGEST = 40e6;
const PER_REQUEST = 50;
const unread = new Set<string>();

export const isGpx = (f: File) => /\.gpx$/i.test(f.name) || f.type.includes('gpx');

/** Heights from the file when it has them all, otherwise from the terrain model. */
export async function profileOf(r: GpxRoute, signal: AbortSignal): Promise<Profile> {
  const dist = distances(r.points);
  const length = dist[dist.length - 1];
  const n = Math.min(300, Math.max(2, Math.ceil(length / 25) + 1));
  const step = length / (n - 1);
  const at = Array.from({ length: n }, (_, i) => along(r.points, dist, i * step));
  if (r.points.every((p) => p.ele !== null)) return { step, heights: at.map((p) => Math.round(p.ele! * 10) / 10) };
  const batches = Array.from({ length: Math.ceil(n / PER_REQUEST) }, (_, i) => at.slice(i * PER_REQUEST, (i + 1) * PER_REQUEST));
  const answers = await Promise.all(
    batches.map(async (b) => {
      const list = JSON.stringify(b.map((p) => [Number(p.lon.toFixed(5)), Number(p.lat.toFixed(5))]));
      const { body } = await get(`https://ws.geonorge.no/hoydedata/v1/punkt?koordsys=4258&punkter=${encodeURIComponent(list)}`, signal);
      return (JSON.parse(new TextDecoder().decode(body)) as { punkter: { z: number | null }[] }).punkter.map((p) => p.z);
    }),
  );
  const heights = answers.flat();
  if (heights.length !== n || heights.every((h) => h === null)) throw new Error('Høydene langs ruten mangler');
  // Open sea has no height in the model.
  return { step, heights: heights.map((h) => h ?? 0) };
}

export async function importGpx(file: File): Promise<StoredRoute> {
  if (file.size > LARGEST) throw new Error('GPX-filen er for stor.');
  const r = parseGpx(await file.text(), file.name.replace(/\.[^.]+$/, '') || 'Tur');
  if (!r.points.some((p) => insideNorway(p.lat, p.lon))) throw new Error('Ruten ligger utenfor Norge.');
  const dist = distances(r.points);
  const route: StoredRoute = { ...r, id: crypto.randomUUID(), created: Date.now(), length: dist[dist.length - 1], profile: null, visible: true };
  route.profile = await profileOf(r, new AbortController().signal).catch(() => null);
  await put('routes', route);
  return route;
}

/** Tries once per visit to fill in heights that could not be fetched when the route was added. */
export async function completeRoutes(routes: StoredRoute[]): Promise<void> {
  for (const r of routes) {
    if (r.profile || unread.has(r.id) || !navigator.onLine) continue;
    unread.add(r.id);
    const profile = await profileOf(r, new AbortController().signal).catch(() => null);
    if (profile) await put('routes', { ...r, profile });
  }
}

export const lengthText = (m: number) => `${(m / 1000).toFixed(m < 9950 ? 1 : 0).replace('.', ',')} km`;

export function timeText(minutes: number): string {
  const m = Math.round(minutes / 5) * 5;
  const [h, rest] = [Math.floor(m / 60), m % 60];
  return h ? `${h} t${rest ? ` ${rest} min` : ''}` : `${Math.max(5, rest)} min`;
}

export function summary(r: StoredRoute): string {
  if (!r.profile) return `${lengthText(r.length)}, høydene mangler`;
  const up = climb(r.profile.heights);
  return `${lengthText(r.length)}, ${Math.round(up / 10) * 10} m opp, ca. ${timeText(walkingMinutes(r.length, up))}`;
}
