import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { doubtful, findLines, level, rectify, terrainFrom, type Known, type Picture } from '../src/geo/contours';
import { apply, fit, invert, quality, type Matrix, type Tie } from '../src/geo/fit';
import { parseCorner, parseScale, place, zoneOf } from '../src/geo/gauge';
import { Cover } from '../src/geo/landcover';
import { hasGround, sceneryFrom } from '../src/geo/patches';
import { fromUtm, fromUtm33, toUtm33, type XY } from '../src/geo/projection';
import { VOID, type Patch } from '../src/geo/terrain';
import { refine, seed } from '../src/geo/seed';
import { trim } from '../src/geo/trim';
import { lonOf, latOf, tileX, tileY, tilesIn } from '../src/geo/tiles';
import { plan } from '../src/store/area';
import { pack, unpack } from '../src/store/db';
import { parseCoordinates } from '../src/ui/places';

const WEST = 150000;
const NORTH = 6850000;
/** A camera held at an angle: metres to pixels with clear perspective. */
const CAMERA: Matrix = invert([4, 0.3, WEST, 0.2, -4, NORTH, 4e-8 * 0, 0, 1].map((v, i) => (i === 6 ? 2e-5 : v)));
const see = (x: number, y: number): Tie => ({ utm: [x, y], px: apply(CAMERA, [x, y]) });
const SPOTS = ([[300, -300], [3600, -250], [3500, -3400], [250, -3500], [2000, -1400], [900, -2500]] as XY[]).map(([x, y]) => see(WEST + x, NORTH + y));
const off = (m: Matrix, x: number, y: number) => {
  const [a, b] = [apply(m, [x, y]), apply(CAMERA, [x, y])];
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
};

describe('placing a picture', () => {
  it('finds turn and scale from two points', () => {
    const real: Matrix = [0.2, 0.1, -3e4, 0.1, -0.2, 1.4e6, 0, 0, 1];
    const at = (x: number, y: number): Tie => ({ utm: [x, y], px: apply(real, [x, y]) });
    const m = fit([at(WEST, NORTH), at(WEST + 3000, NORTH - 2000)])!;
    const [p, q] = [apply(m, [WEST + 1000, NORTH - 4000]), apply(real, [WEST + 1000, NORTH - 4000])];
    expect(p[0]).toBeCloseTo(q[0], 3);
    expect(p[1]).toBeCloseTo(q[1], 3);
  });

  it('corrects a photo taken at an angle from four points', () => {
    expect(off(fit(SPOTS.slice(0, 4))!, WEST + 1800, NORTH - 2100)).toBeLessThan(0.05);
  });

  it('only claims an accuracy when the points can prove one', () => {
    expect(quality(SPOTS.slice(0, 2)).error).toBeNull();
    expect(quality(SPOTS.slice(0, 5)).error).toBeLessThan(1);
    expect(quality(SPOTS)).toMatchObject({ worst: null });
  });

  it('points out the one that is wrong', () => {
    const wrong = SPOTS.map((t, i): Tie => (i === 2 ? { ...t, utm: [t.utm[0] + 600, t.utm[1]] } : t));
    expect(quality(wrong).worst).toBe(2);
    expect(quality(wrong).error).toBeGreaterThan(40);
  });

  it('refuses points in the same place', () => {
    expect(fit([SPOTS[0], SPOTS[0]])).toBeNull();
  });
});

/** Two hills with contour lines every 20 m, every fifth thicker, printed brown on cream. */
const SIZE = 900;
const ground = (x: number, y: number) => 309 + 420 * Math.exp(-(((x - 330) / 210) ** 2 + ((y - 400) / 230) ** 2)) + 260 * Math.exp(-(((x - 660) / 130) ** 2 + ((y - 560) / 160) ** 2));
function sheet(light: (x: number, y: number) => [number, number, number]): Picture {
  const rgba = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0, o = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++, o += 4) {
      const h = ground(x, y);
      const slope = Math.hypot(ground(x + 1, y) - h, ground(x, y + 1) - h);
      const near = Math.round(h / 20) * 20;
      const away = Math.abs(h - near) / Math.max(0.02, slope);
      const line = away < (near % 100 ? 0.9 : 1.9);
      const l = light(x, y);
      (line ? [190, 130, 80] : [252, 250, 232]).forEach((v, k) => (rgba[o + k] = v * l[k]));
      rgba[o + 3] = 255;
    }
  return { width: SIZE, height: SIZE, rgba };
}
const TO_UTM: Matrix = [5, 0, WEST, 0, -5, NORTH, 0, 0, 1];
const known: Known[] = ([[330, 400], [330, 590], [120, 400], [660, 560], [820, 200], [60, 820]] as XY[]).map(([x, y]) => {
  return { utm: apply(TO_UTM, [x, y]), height: Math.round(ground(x, y)) };
});
const OPTIONS = { interval: 20, sensitivity: 0.6, treeHeight: 12, species: 1 };

// Works through a whole sheet, which takes some seconds on a busy machine.
describe('terrain from contour lines', { timeout: 40000 }, () => {
  const build = (p: Picture): { t: Patch; share: number } => {
    const s = rectify(p, invert(TO_UTM), TO_UTM);
    const l = findLines(s, OPTIONS.sensitivity);
    const lev = level(l, s, known, 20);
    expect(doubtful(l, lev, new Set())).not.toBeUndefined();
    return { t: terrainFrom(s, l, lev, known, OPTIONS), share: lev.share };
  };
  const misses = (t: Patch) => {
    const out: number[] = [];
    for (let y = 60; y < SIZE - 60; y += 7) for (let x = 60; x < SIZE - 60; x += 7) out.push(Math.abs(t.heights[Math.floor((y / SIZE) * t.size) * t.size + Math.floor((x / SIZE) * t.size)] - ground(x, y)));
    return out.sort((a, b) => a - b);
  };

  it('rebuilds two hills to well within one interval', () => {
    const { t, share } = build(sheet(() => [1, 1, 1]));
    const m = misses(t);
    expect(share).toBeGreaterThan(0.8);
    expect(m[m.length >> 1]).toBeLessThan(5);
    expect(m[Math.floor(m.length * 0.9)]).toBeLessThan(20);
    expect(t.half * 2).toBeCloseTo(SIZE * 5, 0);
  });

  it('leaves lines beyond the known heights open instead of guessing', () => {
    const s = rectify(sheet(() => [1, 1, 1]), invert(TO_UTM), TO_UTM);
    const l = findLines(s, OPTIONS.sensitivity);
    const lev = level(l, s, known.slice(0, 4), 20);
    expect(lev.share).toBeLessThan(0.8);
    let [right, wrong] = [0, 0];
    for (let i = 0; i < l.id.length; i += 5) {
      const h = lev.height[l.id[i]];
      if (!l.id[i] || Number.isNaN(h)) continue;
      if (Math.abs(h - ground(i % l.width, (i / l.width) | 0)) < 11) right++;
      else wrong++;
    }
    expect(right / (right + wrong)).toBeGreaterThan(0.97);
  });

  it('manages the same in the yellow, uneven light of a cabin', () => {
    const m = misses(build(sheet((x, y) => [0, 1, 2].map((k) => (0.65 + (0.3 * x) / SIZE - (0.08 * y) / SIZE) * [1, 0.95, 0.82][k]) as [number, number, number])).t);
    expect(m[m.length >> 1]).toBeLessThan(5);
  });
});

describe('the table around the map', () => {
  const photo = (table: number[]) => {
    const p = sheet(() => [1, 1, 1]);
    for (let y = 0, o = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++, o += 4) if (x < 90 || y > 800) table.forEach((v, k) => (p.rgba[o + k] = v));
    return p;
  };
  it('is cut away, and the map is kept', () => {
    const p = photo([96, 72, 52]);
    expect(trim(p)).toBeGreaterThan(0.1);
    expect(p.rgba[(400 * SIZE + 20) * 4 + 3]).toBe(0);
    expect(p.rgba[(400 * SIZE + 400) * 4 + 3]).toBe(255);
  });
  it('leaves a scan alone', () => expect(trim(sheet(() => [1, 1, 1]))).toBe(0));
});

const patch = (half: number, size: number, h: number, hole = false): Patch => {
  const n = size * size;
  const heights = new Float32Array(n).fill(h);
  if (hole) heights.fill(VOID, 0, n / 2);
  return { half, size, res: (2 * half) / size, west: WEST - half, north: NORTH + half, heights, cover: new Uint8Array(n).fill(Cover.Forest), canopy: new Uint8Array(n).fill(60), species: new Uint8Array(n).fill(2) };
};

describe('stored terrain', () => {
  it('uses the most detailed ground, and the coarse one around it', () => {
    const s = sceneryFrom([patch(20480, 256, 500), patch(1000, 200, 800)], fromUtm33(WEST, NORTH), [{ half: 500, size: 64 }, { half: 8000, size: 64 }]);
    expect(s.levels[0].heights[0]).toBe(800);
    expect(s.levels[1].heights[0]).toBe(500);
    expect(s.levels[1].heights[32 * 64 + 32]).toBe(800);
    expect(Math.max(...s.canopies[0]!)).toBeGreaterThan(0);
  });
  it('knows where a paper map has no ground', () => {
    const p = [patch(1000, 200, 800, true)];
    expect(hasGround(p, fromUtm33(WEST, NORTH + 500))).toBe(false);
    expect(hasGround(p, fromUtm33(WEST, NORTH - 500))).toBe(true);
    expect(hasGround(p, fromUtm33(WEST, NORTH - 5000))).toBe(false);
  });
  it('survives being packed', () => {
    const p = patch(1000, 20, 1234.56);
    expect(unpack(pack(p)).heights[7]).toBeCloseTo(1234.6, 3);
  });
  it('plans whole squares and a bounded number of tiles', () => {
    const at = { lat: 61.6, lon: 8.4 };
    expect(plan(at, 6).squares).toBe(1);
    expect(plan(at, 19).squares).toBe(2);
    expect(plan(at, 500).squares).toBe(3);
    expect(plan(at, 500).tiles.length).toBeLessThan(1501);
  });
});

describe('map tiles and coordinates', () => {
  it('goes from position to tile and back', () => {
    expect(lonOf(tileX(8.31, 12), 12)).toBeCloseTo(8.31, 9);
    expect(latOf(tileY(61.63, 12), 12)).toBeCloseTo(61.63, 9);
    const t = tilesIn({ west: 8, east: 8.2, south: 61, north: 61.1 }, 10);
    expect(t.length).toBe(new Set(t.map(String)).size);
  });
  it('reads the UTM numbers on the edge of a paper map', () => {
    const p = parseCoordinates('32V 463559 6834056')!;
    expect(p.lat).toBeCloseTo(61.6364, 2);
    expect(p.lon).toBeCloseTo(8.3125, 2);
    const [x, y] = toUtm33(p.lat, p.lon);
    expect(parseCoordinates(`33 ${Math.round(x)} ${Math.round(y)}`)!.lat).toBeCloseTo(p.lat, 4);
    expect(parseCoordinates('32V 463559 683405')).toBeNull();
  });
});

it('never sends a map picture anywhere', () => {
  for (const f of ['src/store/db.ts', 'src/ui/overlay.ts', 'src/ui/PlaceMap.tsx', 'src/ui/importPicture.ts', 'src/geo/contour.worker.ts']) expect(readFileSync(f, 'utf8')).not.toMatch(/\bfetch\(|XMLHttp|sendBeacon/);
});

describe('heights from measured ground', { timeout: 40000 }, () => {
  const s = rectify(sheet(() => [1, 1, 1]), invert(TO_UTM), TO_UTM);
  const l = findLines(s, OPTIONS.sensitivity);
  const measured = (f: (x: number, y: number) => number) => ({ west: WEST, north: NORTH, res: 5, size: SIZE, heights: Float32Array.from({ length: SIZE * SIZE }, (_, i) => f(i % SIZE, (i / SIZE) | 0)) });

  it('finds the interval and the right heights by itself', () => {
    const found = seed(l, s, measured(ground), [5, 10, 20, 25, 30, 40, 50, 100])!;
    expect(found.interval).toBe(20);
    expect(found.known.length).toBeGreaterThan(5);
    for (const k of found.known) expect(Math.abs(k.height - ground((k.utm[0] - WEST) / 5, (NORTH - k.utm[1]) / 5))).toBeLessThan(10);
  });
  it('moves a map that was placed 60 m wrong back into place', () => {
    const r = refine(l, { ...s, west: s.west + 50, north: s.north - 35 }, measured(ground))!;
    for (const p of r) expect(Math.hypot(p.to[0] - (p.from[0] - 50), p.to[1] - (p.from[1] + 35))).toBeLessThan(12);
  });
  it('gives up when the picture lies in the wrong place', () => {
    expect(seed(l, s, measured((x, y) => ground(y + 150, SIZE - x)), [5, 10, 20, 25, 50, 100])).toBeNull();
  });
});

describe('placing by scale or grid', () => {
  // A flat scan in zone 32: 2.5 m per pixel with grid north straight up.
  const [E, N32] = [463000, 6834000];
  const utm = (x: number, y: number): XY => {
    const p = fromUtm(32, x, y);
    return toUtm33(p.lat, p.lon);
  };
  const scan = (px: XY): XY => utm(E + px[0] * 2.5, N32 - px[1] * 2.5);
  const miss = (m: Matrix, px: XY, true33: XY) => {
    const got = apply(invert(m), px);
    return Math.hypot(got[0] - true33[0], got[1] - true33[1]);
  };

  it('places a scan from a measured distance and one known place', () => {
    // 10 cm at 1:50 000 is 5 km, which is 2000 pixels here.
    const p = place([{ px: [700, 900], utm: scan([700, 900]) }], { kind: 'scale', px: [[100, 200], [2100, 200]], metres: (10 / 100) * parseScale('1:50 000')! });
    expect(miss(p.toPx!, [3000, 2800], scan([3000, 2800]))).toBeLessThan(3);
  });

  it('straightens a tilted photo from the grid and its printed numbers alone', () => {
    const tilted: Matrix = [0.4, 0.03, 50, -0.02, 0.42, 80, 3e-5, 5e-5, 1];
    const see32 = (x: number, y: number) => apply(tilted, [x - E, N32 - y]);
    const px = ([[0, 0], [5000, 0], [5000, 5000], [0, 5000]] as XY[]).map(([x, y]) => see32(E + x, N32 - y));
    const p = place([], { kind: 'grid', px, across: 5000, down: 5000, corner: parseCorner('32V 463 6834', 33) });
    expect(miss(p.toPx!, see32(E + 7000, N32 - 2500), utm(E + 7000, N32 - 2500))).toBeLessThan(3);
    // The same with one known place instead of the numbers.
    const q = place([{ px: see32(E + 1200, N32 - 3100), utm: utm(E + 1200, N32 - 3100) }], { kind: 'grid', px, across: 5000, down: 5000, corner: null });
    expect(miss(q.toPx!, see32(E + 7000, N32 - 2500), utm(E + 7000, N32 - 2500))).toBeLessThan(3);
  });

  it('tells when the points and the stated distance disagree', () => {
    const own = ([[300, 300], [2500, 2300]] as XY[]).map((px) => ({ px, utm: scan(px) }));
    expect(place(own, { kind: 'scale', px: [[100, 200], [2100, 200]], metres: 5000 }).ratio).toBeCloseTo(1, 2);
    expect(place(own, { kind: 'scale', px: [[100, 200], [2100, 200]], metres: 2500 }).ratio).toBeCloseTo(2, 1);
  });

  it('needs a known place', () => {
    expect(place([], { kind: 'scale', px: [[0, 0], [100, 0]], metres: 500 }).toPx).toBeNull();
  });

  it('reads the ways people write it', () => {
    expect(['50000', '1:50 000', '1 : 50.000'].map(parseScale)).toEqual([50000, 50000, 50000]);
    expect(parseScale('abc')).toBeNull();
    expect(parseCorner('463 6834', 32)).toEqual({ zone: 32, x: 463000, y: 6834000 });
    expect(parseCorner('6834000 463000', 32)).toEqual({ zone: 32, x: 463000, y: 6834000 });
    expect(parseCorner('463 683', 32)).toBeNull();
    expect([zoneOf({ lat: 60.4, lon: 5.3 }), zoneOf({ lat: 59.9, lon: 10.7 }), zoneOf({ lat: 69.6, lon: 18.9 }), zoneOf({ lat: 70, lon: 25.8 })]).toEqual([32, 32, 34, 35]);
  });
});
