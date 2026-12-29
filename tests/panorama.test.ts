import { describe, expect, it } from 'vitest';
import { classifyCover, Cover } from '../src/geo/landcover';
import { bearing, fromUtm33, toUtm33 } from '../src/geo/projection';
import { fillAbroad, heightAt, makeLevel, parseElevationTiff, type LevelSpec } from '../src/geo/terrain';
import { bestDirection, DROP, layoutFor, Panorama, rowAt } from '../src/render/panorama';
import { trail } from '../src/render/trail';

const WEST = { lat: 61.6, lon: 6.2 }; // Grid north is ~7.7° off here, so direction errors would show.
const SPECS: LevelSpec[] = [
  { half: 1000, size: 200 },
  { half: 10000, size: 400 },
  { half: 100000, size: 800 },
];

function scene(f: (x: number, y: number) => number, origin = WEST) {
  const [x0, y0] = toUtm33(origin.lat, origin.lon);
  const levels = SPECS.map((s) => {
    const l = makeLevel(x0, y0, s, new Float32Array(s.size ** 2));
    for (let j = 0; j < s.size; j++)
      for (let i = 0; i < s.size; i++) l.heights[j * s.size + i] = f(l.west + (i + 0.5) * l.res, l.north - (j + 0.5) * l.res);
    return l;
  });
  return { origin, levels, covers: [], maps: [] };
}

describe('horizon', () => {
  it('puts a flat sea horizon at the theoretical dip', () => {
    const { pitch } = new Panorama(scene(() => 0), { eyeHeight: 100 }).horizon(8);
    const dip = -Math.atan(2 * Math.sqrt(100 * DROP)) * (180 / Math.PI);
    for (const p of pitch) expect(p).toBeCloseTo(dip, 2);
  });

  it('shows a far peak in the right direction and height, below its uncorrected angle', () => {
    const target = { lat: 61.95, lon: 6.0 };
    const [px, py] = toUtm33(target.lat, target.lon);
    const { pitch } = new Panorama(scene((x, y) => Math.max(0, 1800 - Math.hypot(x - px, y - py) * 0.6)), { eyeHeight: 50 }).horizon(3600);
    const top = pitch.indexOf(Math.max(...pitch));
    const b = bearing(WEST, target);
    expect(Math.abs((top + 0.5) / 10 - b.az)).toBeLessThan(0.3);
    const expected = Math.atan((1800 - 50) / b.dist - b.dist * DROP) * (180 / Math.PI);
    expect(Math.abs(pitch[top] - expected)).toBeLessThan(0.1);
  });

  it('hides terrain behind a nearer ridge', () => {
    const [, y0] = toUtm33(WEST.lat, WEST.lon);
    const ridge = (_x: number, y: number) => (y - y0 > 3000 && y - y0 < 3500 ? 800 : y - y0 > 20000 ? 900 : 0);
    const { dist } = new Panorama(scene(ridge), { eyeHeight: 2 }).horizon(360);
    expect(dist[0]).toBeLessThan(5000);
  });
});

it('opens towards the far, varied view rather than the nearby hillside', () => {
  const pitch = new Float32Array(720).fill(15);
  const dist = new Float32Array(720).fill(400);
  for (let i = 400; i < 520; i++) [pitch[i], dist[i]] = [Math.sin(i / 6), 40000];
  expect(Math.abs(bestDirection(pitch, dist) - 230)).toBeLessThan(15);
});

describe('render', () => {
  const pano = new Panorama(scene((x, y) => 300 + 200 * Math.sin(x / 900) * Math.cos(y / 700)), { eyeHeight: 2 });
  const l = layoutFor(720, 40);

  it('is opaque below the skyline and empty above it', () => {
    const img = pano.render(l, 100, 101);
    const { pitch } = pano.horizon(720, 0.002);
    const sky = rowAt(l, pitch[100]);
    for (let r = 0; r < l.rows; r++) {
      if (r < sky - 2) expect(img[r * 4 + 3]).toBeGreaterThan(253);
      if (r > sky + 2) expect(img[r * 4 + 3]).toBe(0);
    }
  });

  it('gives the same pixels whether columns are rendered together or in slices', () => {
    const whole = pano.render(l, 0, 6);
    const part = pano.render(l, 4, 6);
    for (let r = 0; r < l.rows; r += 7) expect(part[r * 8]).toBe(whole[(r * 6 + 4) * 4]);
  });
});

describe('data', () => {
  it('rejects a service error instead of drawing it', () => {
    expect(() => parseElevationTiff(new TextEncoder().encode('<?xml version="1.0"?>').buffer as ArrayBuffer)).toThrow();
  });

  it('reads tiled files, and treats tiles left out of the file as sea', () => {
    // 4×2 pixels in two 2×2 tiles; the second tile has offset 0, as Kartverket sends for open sea.
    const tags = [[256, 4], [257, 2], [258, 32], [259, 1], [277, 1], [322, 2], [323, 2], [339, 3]];
    const v = new DataView(new ArrayBuffer(200));
    v.setUint16(0, 0x4949);
    v.setUint16(2, 42, true);
    v.setUint32(4, 8, true);
    v.setUint16(8, tags.length + 1, true);
    const entry = (i: number, tag: number, count: number, value: number) => {
      v.setUint16(10 + i * 12, tag, true);
      v.setUint16(12 + i * 12, 4, true);
      v.setUint32(14 + i * 12, count, true);
      v.setUint32(18 + i * 12, value, true);
    };
    tags.forEach(([t, x], i) => entry(i, t, 1, x));
    entry(tags.length, 324, 2, 150);
    v.setUint32(150, 160, true);
    v.setUint32(154, 0, true);
    [1, 2, 3, 4].forEach((h, i) => v.setFloat32(160 + i * 4, h, true));
    expect([...parseElevationTiff(v.buffer).data]).toEqual([1, 2, 0, 0, 3, 4, 0, 0]);
  });

  it('ignores map hatching but keeps lakes', () => {
    const size = 9;
    const px = new Uint8ClampedArray(size * size * 4);
    const water = (x: number, y: number) => px.set([224, 254, 254, 255], (y * size + x) * 4);
    for (let x = 0; x < size; x++) water(x, 1);
    for (let y = 4; y < 9; y++) for (let x = 2; x < 7; x++) water(x, y);
    const c = classifyCover(px, size);
    expect(c[1 * size + 4]).toBe(Cover.Open);
    expect(c[6 * size + 4]).toBe(Cover.Water);
  });

  it('classifies the map colours', () => {
    const px = [224, 254, 254, 255, 210, 230, 124, 255, 254, 254, 254, 255, 254, 254, 230, 255, 0, 0, 0, 0];
    const field = (k: number) => {
      const img = new Uint8ClampedArray(400 * 4);
      for (let i = 0; i < 400; i++) img.set(px.slice(k * 4, k * 4 + 4), i * 4);
      return classifyCover(img, 20)[210];
    };
    expect([0, 1, 2, 3, 4].map(field)).toEqual([Cover.Water, Cover.Forest, Cover.Glacier, Cover.Open, Cover.Open]);
  });

  it('fills empty cells in Sweden but leaves the open sea in the west alone', async () => {
    const tile = async () => {
      const t = new Uint8ClampedArray(256 * 256 * 4);
      for (let i = 0; i < t.length; i += 4) [t[i], t[i + 1]] = [128 + 2, 0]; // 512 m
      return t;
    };
    const at = (lat: number, lon: number) => {
      const [x, y] = toUtm33(lat, lon);
      return makeLevel(x, y, { half: 5000, size: 64 }, new Float32Array(64 * 64));
    };
    const sweden = at(63, 14);
    await fillAbroad(sweden, tile);
    expect(heightAt(sweden, sweden.west + 5000, sweden.north - 5000)).toBe(512);
    expect(await fillAbroad(at(61, 4), tile)).toBe(0);
    expect(fromUtm33(500000, 7000000).lon).toBeCloseTo(15, 6);
  });
});

describe('sun and shadow', () => {
  const [x0, y0] = toUtm33(WEST.lat, WEST.lon);
  // A ridge 3 km to the south, outside the finest level.
  const land = scene((_x, y) => (y0 - y > 3000 && y0 - y < 3300 ? 600 : 0));
  const brightness = (el: number, az = 180) => {
    const img = new Panorama(land, { sun: { az, el }, trees: false }).overhead(0, 8);
    return img.reduce((s, v, i) => s + (i % 4 === 3 ? 0 : v), 0) / (8 * 8 * 3);
  };
  it('lets a mountain outside the nearest terrain cast its shadow here', () => {
    // Seen from here the ridge is about 11° high.
    expect(brightness(9)).toBeLessThan(0.8 * brightness(9, 0));
    expect(brightness(14)).toBeGreaterThan(0.9 * brightness(14, 0));
  });
  it('gets dark when the sun goes down, but never black', () => {
    expect(brightness(-3)).toBeLessThan(brightness(9, 0));
    expect(brightness(-20)).toBeLessThan(0.7 * brightness(-3));
    expect(brightness(-20)).toBeGreaterThan(3);
  });
  it('draws the fixed light when no time is chosen', () => {
    const a = new Panorama(land, { trees: false }).overhead(0, 8);
    expect(a).toEqual(new Panorama(land, { trees: false, sun: { az: 225, el: 32 } }).overhead(0, 8));
  });
  it('knows which parts of a route are behind the ridge', () => {
    const pano = new Panorama(land, { trees: false });
    const at = (south: number): [number, number, 0 | 1] => {
      const p = fromUtm33(x0, y0 - south);
      return [p.lat, p.lon, 0];
    };
    const t = trail(pano, land, [at(500), at(6000)]);
    const far = (el: number) => 1.1 / Math.tan((-el * Math.PI) / 180);
    expect(t[0]).toMatchObject({ seen: true, gap: true });
    expect(far(t[0].el)).toBeGreaterThan(400);
    expect(t.filter((p) => !p.seen).length).toBeGreaterThan(20);
    expect(t[t.length - 1].seen).toBe(false);
    // Once hidden behind the ridge it stays hidden.
    const last = t.map((p) => p.seen).lastIndexOf(true);
    expect(t[last].el).toBeGreaterThan(10);
    expect(t.slice(1).every((p) => !p.gap)).toBe(true);
  });
  it('breaks the line at a pause', () => {
    const p = (d: number, g: 0 | 1): [number, number, 0 | 1] => {
      const q = fromUtm33(x0 + d, y0);
      return [q.lat, q.lon, g];
    };
    const t = trail(new Panorama(land, { trees: false }), land, [p(100, 0), p(200, 0), p(600, 1), p(700, 0)]);
    expect(t.filter((q) => q.gap).length).toBe(2);
  });
});
