import { describe, expect, it } from 'vitest';
import { canopyFrom, crownMap, dropFalseTrees, HOUSE_MARK } from '../src/geo/canopy';
import { classifySpecies, Cover, Species } from '../src/geo/landcover';
import { bearing, fromUtm33, toUtm33 } from '../src/geo/projection';
import { makeLevel } from '../src/geo/terrain';
import { Kind, measureTrees, visiblePlaces, type Label, type PlaceRow } from '../src/render/labels';
import { layoutFor, Panorama, type SceneData } from '../src/render/panorama';
import { fromHash } from '../src/ui/link';
import { distanceText, LAYERS, placeLabels } from '../src/view/overlay';

const HERE = { lat: 61.6, lon: 8.3 };
const [x0, y0] = toUtm33(HERE.lat, HERE.lon);

function level(half: number, size: number, f: (x: number, y: number) => number) {
  const l = makeLevel(x0, y0, { half, size }, new Float32Array(size * size));
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) l.heights[j * size + i] = f(l.west + (i + 0.5) * l.res - x0, l.north - (j + 0.5) * l.res - y0);
  return l;
}

describe('trees', () => {
  const ground = level(256, 512, () => 100);
  const surface = (f: (x: number, y: number) => number) => level(256, 512, (x, y) => 100 + f(x, y)).heights;

  it('are measured as surface minus ground, without lone specks', () => {
    const c = canopyFrom(ground, surface((x, y) => (Math.hypot(x - 40, y) < 4 ? 12 : Math.hypot(x + 40.5, y - 0.5) < 0.4 ? 20 : 0)));
    expect(c.reduce((a, b) => Math.max(a, b)) / 4).toBe(12);
    expect(c.filter(Boolean).length).toBeGreaterThan(40);
  });

  it('are dropped on bare cliffs and water, but kept in forest', () => {
    const cliff = level(256, 512, (x) => 100 + Math.max(0, x) * 2);
    const all = () => new Uint8Array(512 * 512).fill(40);
    const at = 256 * 512 + 400;
    const run = (cover: Cover, kind: Species) => {
      const c = all();
      dropFalseTrees(cliff, c, () => cover, () => kind);
      return c[at];
    };
    expect(run(Cover.Open, Species.None)).toBe(0);
    expect(run(Cover.Water, Species.Spruce)).toBe(0);
    expect(run(Cover.Open, Species.Pine)).toBe(40);
    expect(run(Cover.Forest, Species.None)).toBe(40);
  });

  it('are told from houses, including the mast on the roof', () => {
    const c = canopyFrom(
      ground,
      surface((x, y) => {
        if (Math.abs(x - 50) < 8 && Math.abs(y) < 6) return Math.hypot(x - 50, y) < 2 ? 25 : 6;
        const r = Math.hypot(x + 50, y);
        return r < 4 ? 15 - r * 3 : 0;
      }),
    );
    const m = crownMap(ground, c, () => Species.None);
    const at = (x: number, y: number) => m[(256 - y) * 512 + 256 + x];
    expect(at(45, 3)).toBe(HOUSE_MARK);
    expect(at(50, 0)).toBe(HOUSE_MARK);
    expect(at(-50, 0)).toBeGreaterThan(50);
    expect(at(-50, 0)).toBeLessThan(HOUSE_MARK);
  });

  it('are recognised by species colour', () => {
    const px = [82, 176, 56, 255, 205, 170, 101, 255, 255, 220, 130, 255, 0, 0, 0, 0];
    expect([...classifySpecies(Uint8ClampedArray.from(px))]).toEqual([Species.Spruce, Species.Pine, Species.Broadleaf, Species.None]);
  });
});

/** Flat ground with a 10 m tree every 20 m in the east, all spruce. */
function forest(): SceneData {
  const near = level(256, 512, () => 100);
  const mid = level(1024, 1024, () => 100);
  const tree = (x: number, y: number) => {
    const d = Math.hypot(((x + 1e4) % 20) - 10, ((y + 1e4) % 20) - 10);
    return x > 10 && d < 5 ? 110 - d * 1.2 : 100;
  };
  const canopies = [canopyFrom(near, level(256, 512, tree).heights), canopyFrom(mid, level(1024, 1024, tree).heights)];
  const species = [null, { size: 4, classes: new Uint8Array(16).fill(Species.Spruce) }];
  const covers = [null, { size: 4, classes: new Uint8Array(16).fill(Cover.Forest) }];
  return { origin: HERE, levels: [near, mid], covers, maps: [], canopies, species };
}

it('raises the skyline where trees stand, and only when trees are on', () => {
  const data = forest();
  const on = new Panorama(data).horizon(8).pitch;
  const off = new Panorama(data, { trees: false }).horizon(8).pitch;
  expect(on[2] - off[2]).toBeGreaterThan(5); // east
  expect(Math.abs(on[6] - off[6])).toBeLessThan(0.1); // west
});

it('finds each treetop once', () => {
  const [spruce, pine, broadleaf] = measureTrees(forest());
  expect(pine).toBeNull();
  expect(broadleaf).toBeNull();
  // The nearest 2 m cell centre is 1.4 m from the trunk, where these trees are 8.3 m tall.
  expect(spruce!.median).toBeCloseTo(8.25, 1);
  expect(spruce!.highest).toBeLessThan(10.1);
  // About 51 × 102 trees stand in the eastern half.
  expect(spruce!.count).toBeGreaterThan(4500);
  expect(spruce!.count).toBeLessThan(5500);
});

it('draws every style without holes below the horizon', () => {
  const l = layoutFor(256, 60);
  for (const style of ['natural', 'digital'] as const)
    for (const treeHeights of [false, true]) {
      const img = new Panorama(forest(), { style, treeHeights }).render(l, 60, 68);
      for (let r = 0; r < l.coarseRows; r++) for (let c = 0; c < 8; c++) expect(img[(r * 8 + c) * 4 + 3]).toBe(255);
    }
});

it('casts shadows away from the sun', () => {
  // A long wall running north–south: the sun is in the south-west, so the east side is dark.
  const wall = level(256, 512, (x) => (Math.abs(x - 40) < 4 ? 40 : 0));
  const data: SceneData = { origin: HERE, levels: [wall], covers: [], maps: [] };
  const n = 128;
  const img = new Panorama(data).overhead(0, n);
  const light = (x: number) => img[((n / 2) * n + Math.round((x + 256) / 4)) * 4 + 1];
  expect(light(64)).toBeLessThan(light(10) * 0.75);
});

describe('names', () => {
  const at = (dx: number, dy: number) => fromUtm33(x0 + dx, y0 + dy);
  const row = (name: string, kind: Kind, rank: number, dx: number, dy: number, h?: number): PlaceRow => {
    const p = at(dx, dy);
    return h === undefined ? [name, kind, rank, p.lat, p.lon] : [name, kind, rank, p.lat, p.lon, h];
  };
  // A 700 m peak north, a 500 m peak hidden behind it, and an 800 m peak in the east.
  const cone = (x: number, y: number, px: number, py: number, h: number) => Math.max(0, h - Math.hypot(x - px, y - py) * 0.5);
  const land = (x: number, y: number) => Math.max(cone(x, y, 0, 5000, 700), cone(x, y, 0, 8000, 500), cone(x, y, 6000, 0, 800));
  const data: SceneData = { origin: HERE, levels: [level(1024, 512, land), level(12000, 1200, land)], covers: [], maps: [] };
  const places = [
    row('Nordtind', Kind.Peak, 1, 90, 5060, 690),
    row('Skjultind', Kind.Peak, 0, 0, 8000, 500),
    row('Østtind', Kind.Peak, 1, 6000, 0, 800),
    row('Langt unna', Kind.Hut, 3, 0, 30000),
  ];

  it('are shown only for places in sight, at the true summit and distance', () => {
    const found = visiblePlaces(new Panorama(data, { trees: false }), data, places);
    expect(found.map((f) => f.name).sort()).toEqual(['Nordtind', 'Østtind']);
    const n = found.find((f) => f.name === 'Nordtind')!;
    const b = bearing(HERE, at(0, 5000));
    expect(Math.abs(((n.az - b.az + 540) % 360) - 180)).toBeLessThan(0.3);
    expect(Math.abs(n.dist - b.dist)).toBeLessThan(25);
    expect(n.height).toBeGreaterThan(690);
  });

  const label = (name: string, az: number, order: number, kind: Kind = Kind.Peak): Label => ({ name, kind, az, el: 0, dist: 5000, order });
  const frame = { width: 400, height: 800, scale: 1, top: 60, bottom: 100, heading: 0, project: (az: number) => [200 + az * 5, 400] as [number, number] };

  it('never overlap, and the most important win', () => {
    const many = Array.from({ length: 60 }, (_, i) => label(`T${i}`, i - 30, i));
    const placed = placeLabels(many, LAYERS, frame, () => 90);
    expect(placed.length).toBeGreaterThan(4);
    expect(placed[0].label.name).toBe('T0');
    for (const a of placed)
      for (const b of placed) if (a !== b) expect(a.left < b.left + b.width && b.left < a.left + a.width && Math.abs(a.boxTop - b.boxTop) < 33).toBe(false);
  });

  it('follow their own switch', () => {
    const l = [label('Topp', -20, 0), label('Vann', 20, 1, Kind.Water)];
    expect(placeLabels(l, { ...LAYERS, peaks: false }, frame, () => 80).map((p) => p.label.name)).toEqual(['Vann']);
  });

  it('give distances the way people say them', () => {
    expect([430, 1340, 9960, 87400].map(distanceText)).toEqual(['450 m', '1,3 km', '10 km', '87 km']);
  });
});

it('still opens links made before layers existed', () => {
  expect(fromHash('#61.6,8.3,1.7,0,-7,75,kart')).toMatchObject({ style: 'map', layers: LAYERS });
});
