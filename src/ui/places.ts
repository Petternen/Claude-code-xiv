/** Place-name search and "what is here" lookups against Kartverket's open services. */
import { bearing, fromUtm, type LatLon } from '../geo/projection';
import type { PlaceRow } from '../render/labels';

export interface Place extends LatLon {
  name: string;
  detail: string;
}

const API = 'https://ws.geonorge.no';

async function json(url: string, signal?: AbortSignal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`Søketjenesten svarte ${r.status}`);
  return r.json();
}

const inNorway = ({ lat, lon }: LatLon) => lat > 57 && lat < 72 && lon > 3 && lon < 33;

/**
 * Accepts "61.636, 8.312", "61,636 8,312" and "61.636N 8.312Ø", and the UTM numbers printed along the
 * edge of paper maps with the zone first: "32V 463400 6833500".
 */
export function parseCoordinates(text: string): LatLon | null {
  const u = text.trim().match(/^(3[1-6])\s*[VWX]?[\s,]+0?(\d{6})\s*[EeØø]?[\s,]+(\d{7})\s*[Nn]?$/i);
  if (u) {
    const p = fromUtm(Number(u[1]), Number(u[2]), Number(u[3]));
    return inNorway(p) ? p : null;
  }
  const m = text.trim().match(/^(\d{2}[.,]\d+)\s*°?\s*[Nn]?\s*[,;\s]\s*(\d{1,2}[.,]\d+)\s*°?\s*[EeØø]?$/);
  if (!m) return null;
  const [lat, lon] = [m[1], m[2]].map((v) => Number(v.replace(',', '.')));
  return inNorway({ lat, lon }) ? { lat, lon } : null;
}

export interface RawName {
  skrivemåte: string;
  navneobjekttype: string;
  stedstatus?: string;
  kommuner?: { kommunenavn: string }[];
  representasjonspunkt: { nord: number; øst: number };
}

/**
 * Many Norwegian names are shared (there are over 40 hits for Preikestolen), and the service has no
 * notion of fame. Exact matches come first, nearest to the current map first, and a municipality can
 * be added to narrow it down: "preikestolen strand".
 */
export async function search(text: string, near: LatLon, signal: AbortSignal): Promise<Place[]> {
  const at = parseCoordinates(text);
  if (at) return [{ ...at, name: `${at.lat.toFixed(5)}, ${at.lon.toFixed(5)}`, detail: 'Koordinater' }];
  try {
    return await searchOnline(text, near, signal);
  } catch (e) {
    if (signal.aborted) throw e;
    return searchStored(text, near);
  }
}

const KINDS = ['Fjell', 'Vann', 'Tettsted', 'Hytte'];

/** The best known places are stored with the app and can be found without a connection. */
async function searchStored(text: string, near: LatLon): Promise<Place[]> {
  const rows: PlaceRow[] = await (await fetch('./places.json')).json();
  const q = text.trim().toLowerCase();
  return rows
    .filter((r) => r[0].toLowerCase().startsWith(q))
    .map(([name, kind, , lat, lon]) => ({ lat, lon, name, detail: `${KINDS[kind]} · uten nett`, dist: bearing(near, { lat, lon }).dist, exact: name.toLowerCase() === q }))
    .sort((a, b) => Number(b.exact) - Number(a.exact) || a.dist - b.dist)
    .slice(0, 20)
    .map(({ lat, lon, name, detail }) => ({ lat, lon, name, detail }));
}

async function searchOnline(text: string, near: LatLon, signal: AbortSignal): Promise<Place[]> {
  const q = text.trim();
  if (q.length < 2) return [];
  const find = async (sok: string, fuzzy = false): Promise<RawName[]> => {
    const p = new URLSearchParams({ sok, fuzzy: String(fuzzy), utkoordsys: '4258', treffPerSide: '60' });
    const names: RawName[] = (await json(`${API}/stedsnavn/v1/navn?${p}`, signal)).navn ?? [];
    return names.filter((n) => n.stedstatus !== 'relikt');
  };
  let wanted = q;
  let names = await find(`${q}*`);
  const words = q.split(/[\s,]+/);
  if (!names.length && words.length > 1) {
    const place = words.pop()!.toLowerCase();
    wanted = words.join(' ');
    const all = await find(`${wanted}*`);
    const within = (test: (k: string) => boolean) => all.filter((n) => n.kommuner?.some((k) => test(k.kommunenavn.toLowerCase())));
    // "strand" means Strand, not Stranda, when both exist.
    names = within((k) => k === place);
    if (!names.length) names = within((k) => k.startsWith(place));
  }
  if (!names.length) names = await find(q, true);
  return rankPlaces(names, wanted, near);
}

export function rankPlaces(names: RawName[], wanted: string, near: LatLon): Place[] {
  const seen = new Set<string>();
  return names
    .map((n, order) => {
      const { nord: lat, øst: lon } = n.representasjonspunkt;
      const { dist } = bearing(near, { lat, lon });
      const exact = n.skrivemåte.toLowerCase() === wanted.toLowerCase();
      return { lat, lon, name: n.skrivemåte, detail: [n.navneobjekttype, n.kommuner?.[0]?.kommunenavn].filter(Boolean).join(' · '), dist, exact, order };
    })
    .sort((a, b) => Number(b.exact) - Number(a.exact) || (a.exact ? a.dist - b.dist : a.order - b.order))
    .filter((p) => {
      const k = p.name + p.detail;
      return seen.has(k) ? false : (seen.add(k), true);
    })
    .slice(0, 20)
    .map(({ lat, lon, name, detail }) => ({ lat, lon, name, detail }));
}

/** Nearest registered place name, or null when there is none within 600 m. */
export async function nameNear(p: LatLon, signal: AbortSignal): Promise<string | null> {
  const q = new URLSearchParams({ nord: String(p.lat), ost: String(p.lon), koordsys: '4258', radius: '600', treffPerSide: '50' });
  const list: { meterFraPunkt: number; stedsnavn: { skrivemåte: string }[] }[] = (await json(`${API}/stedsnavn/v1/punkt?${q}`, signal)).navn ?? [];
  list.sort((a, b) => a.meterFraPunkt - b.meterFraPunkt);
  const near = list[0];
  if (!near?.stedsnavn[0]) return null;
  return near.meterFraPunkt < 80 ? near.stedsnavn[0].skrivemåte : `Ved ${near.stedsnavn[0].skrivemåte}`;
}

const RECENT = 'utsikt.recent';

export function recentPlaces(): Place[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT) ?? '[]');
  } catch {
    return [];
  }
}

export function remember(p: Place): void {
  const near = (q: Place) => Math.abs(q.lat - p.lat) < 0.0005 && Math.abs(q.lon - p.lon) < 0.001;
  try {
    localStorage.setItem(RECENT, JSON.stringify([p, ...recentPlaces().filter((q) => !near(q))].slice(0, 6)));
  } catch {
    // Private browsing: the list is only a convenience.
  }
}
