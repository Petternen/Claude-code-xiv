import { measureTrees, visiblePlaces, type PlaceRow } from './labels';
import { trail, type Line } from './trail';
import { Panorama, type Layout, type Options, type SceneData } from './panorama';

export type Request =
  | { type: 'scene'; data: SceneData }
  | { type: 'horizon'; id: number; options: Options; count: number }
  | { type: 'columns'; id: number; options: Options; layout: Layout; from: number; to: number }
  | { type: 'overhead'; id: number; options: Options; level: number; size: number }
  | { type: 'labels'; id: number; options: Options; places: PlaceRow[] }
  | { type: 'trail'; id: number; options: Options; line: Line }
  | { type: 'trees'; id: number };

let data: SceneData | null = null;
let cached: { key: string; pano: Panorama } | null = null;

function scene(): SceneData {
  if (!data) throw new Error('Terrenget er ikke lastet');
  return data;
}

function panorama(options: Options): Panorama {
  const key = JSON.stringify(options);
  if (cached?.key !== key) cached = { key, pano: new Panorama(scene(), options) };
  return cached.pano;
}

self.onmessage = ({ data: m }: MessageEvent<Request>) => {
  if (m.type === 'scene') {
    data = m.data;
    cached = null;
    return;
  }
  try {
    let result: unknown;
    const transfer: Transferable[] = [];
    if (m.type === 'horizon') {
      const p = panorama(m.options);
      result = { ...p.horizon(m.count), ground: p.ground };
    } else if (m.type === 'labels') result = visiblePlaces(panorama(m.options), scene(), m.places);
    else if (m.type === 'trail') result = trail(panorama(m.options), scene(), m.line);
    else if (m.type === 'trees') result = measureTrees(scene());
    else {
      const p = panorama(m.options);
      const img = m.type === 'columns' ? p.render(m.layout, m.from, m.to) : p.overhead(m.level, m.size);
      transfer.push(img.buffer);
      result = img;
    }
    self.postMessage({ id: m.id, result }, { transfer });
  } catch (e) {
    self.postMessage({ id: m.id, error: e instanceof Error ? e.message : String(e) });
  }
};
