/** National tree catalogue, the municipality of a point, and open photos of each species. */
import type { LatLon } from '../geo/projection';

/** Share of the forest (%), then usual, tall (90th percentile) and very tall (99th) forest height in metres. */
export type SpeciesRow = [number, number, number, number] | null;
/** Municipality number, name, forest area in km², then spruce, pine and broadleaf. */
export type Municipality = [string, string, number, SpeciesRow[]];

export const SPECIES = [
  { name: 'Gran', latin: 'Picea abies' },
  { name: 'Furu', latin: 'Pinus sylvestris' },
  { name: 'Løvtrær', latin: 'Betula pubescens' },
] as const;

export interface Photo {
  url: string;
  page: string;
  credit: string;
}

async function json<T>(url: string): Promise<T> {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

let catalogue: Promise<Municipality[]> | null = null;
export function loadCatalogue(): Promise<Municipality[]> {
  catalogue ??= json<Municipality[]>('./trees.json').then((t) => t.sort((a, b) => a[1].localeCompare(b[1], 'nb')));
  catalogue.catch(() => (catalogue = null));
  return catalogue;
}

export async function municipalityAt({ lat, lon }: LatLon): Promise<string> {
  const q = new URLSearchParams({ nord: lat.toFixed(4), ost: lon.toFixed(4), koordsys: '4258' });
  return (await json<{ kommunenummer: string }>(`https://ws.geonorge.no/kommuneinfo/v1/punkt?${q}`)).kommunenummer;
}

interface Observations {
  results: { uri: string; photos: { url: string; license_code: string | null; attribution: string }[] }[];
}

/** An openly licensed photo from the area. The position is rounded to about 10 km before it is sent. */
export async function photoNear({ lat, lon }: LatLon, latin: string): Promise<Photo | null> {
  for (const radius of ['40', '200']) {
    const q = new URLSearchParams({
      taxon_name: latin,
      lat: lat.toFixed(1),
      lng: lon.toFixed(1),
      radius,
      photo_license: 'cc0,cc-by',
      quality_grade: 'research',
      order_by: 'votes',
      per_page: '3',
    });
    const { results } = await json<Observations>(`https://api.inaturalist.org/v1/observations?${q}`);
    for (const o of results) {
      const p = o.photos.find((f) => f.license_code === 'cc0' || f.license_code === 'cc-by');
      if (p) return { url: p.url.replace('/square.', '/medium.'), page: o.uri, credit: p.license_code === 'cc0' ? 'Fri bruk (CC0)' : p.attribution.replace('(c)', '©').replace(', some rights reserved', '') };
    }
  }
  return null;
}

export const metres = (v: number) => `${v < 9.95 ? v.toFixed(1).replace('.', ',') : Math.round(v)} m`;
