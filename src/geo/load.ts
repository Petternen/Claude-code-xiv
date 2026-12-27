/** Fetching and decoding of terrain and images from the map services. */
import { boundsAround, elevationUrl, fillAbroad, makeLevel, parseElevationTiff, type Level, type LevelSpec } from './terrain';

/** Normal answers take 1–3 s, so give up early once, then allow for a slow connection. */
const TIMEOUTS = [9000, 30000];

/** One retry: Kartverket's services occasionally leave a request hanging. */
export async function get(url: string, signal: AbortSignal): Promise<{ type: string; body: ArrayBuffer }> {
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

export async function pixels(url: string, signal: AbortSignal): Promise<{ size: number; rgba: Uint8ClampedArray }> {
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

export async function loadLevel(x: number, y: number, spec: LevelSpec, signal: AbortSignal): Promise<Level> {
  const r = await get(elevationUrl(boundsAround(x, y, spec.half), spec.size), signal);
  const { width, height, data } = parseElevationTiff(r.body);
  if (width !== spec.size || height !== spec.size) throw new Error('Høydedata har feil størrelse');
  const level = makeLevel(x, y, spec, data);
  await fillAbroad(level, async (u) => (await pixels(u, signal)).rgba);
  return level;
}
