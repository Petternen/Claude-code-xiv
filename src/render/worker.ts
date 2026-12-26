import { Panorama, type Layout, type SceneData, type Style } from './panorama';

export type Request =
  | { type: 'scene'; data: SceneData }
  | { type: 'horizon'; id: number; eyeHeight: number; count: number }
  | { type: 'columns'; id: number; eyeHeight: number; style: Style; layout: Layout; from: number; to: number }
  | { type: 'overhead'; id: number; style: Style; level: number; size: number };

let data: SceneData | null = null;
let cached: { key: string; pano: Panorama } | null = null;

function panorama(eyeHeight: number, style: Style): Panorama {
  if (!data) throw new Error('Terrenget er ikke lastet');
  const key = `${eyeHeight}/${style}`;
  if (cached?.key !== key) cached = { key, pano: new Panorama(data, eyeHeight, style) };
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
      const p = panorama(m.eyeHeight, 'natural');
      result = { ...p.horizon(m.count), ground: p.ground };
    } else {
      const img =
        m.type === 'columns'
          ? panorama(m.eyeHeight, m.style).render(m.layout, m.from, m.to)
          : panorama(1.7, m.style).overhead(m.level, m.size);
      transfer.push(img.buffer);
      result = img;
    }
    self.postMessage({ id: m.id, result }, { transfer });
  } catch (e) {
    self.postMessage({ id: m.id, error: e instanceof Error ? e.message : String(e) });
  }
};
