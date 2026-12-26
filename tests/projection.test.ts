import { describe, expect, it } from 'vitest';
import { bearing, directionProjector, fromUtm33, toUtm33 } from '../src/geo/projection';

// Reference values from PROJ (EPSG:4258 -> EPSG:25833).
const REFERENCE: [string, number, number, number, number][] = [["Bergen", 60.39, 5.32, -32253.5971, 6734074.9106], ["Galdhøpiggen", 61.63644, 8.31248, 146001.6393, 6851889.4155], ["Oslo", 59.91, 10.75, 262409.7321, 6649017.7489], ["Nordkapp", 71.17, 25.78, 886515.6921, 7930894.8947], ["Vardø", 70.37, 31.1, 1097469.6703, 7886843.2561], ["Stad", 62.19, 5.1, -13847.4829, 6934753.2847]];

describe('UTM33', () => {
  it.each(REFERENCE)('%s matches PROJ within 1 cm, both ways', (_n, lat, lon, x, y) => {
    const [px, py] = toUtm33(lat, lon);
    expect(Math.hypot(px - x, py - y)).toBeLessThan(0.01);
    const back = fromUtm33(x, y);
    expect(Math.abs(back.lat - lat)).toBeLessThan(1e-7);
    expect(Math.abs(back.lon - lon)).toBeLessThan(2e-7);
  });
});

describe('directions', () => {
  // Azimuth and distance from PROJ's geodesic solver.
  const PAIRS: [string, number[], number[], number, number][] = [["Galdhøpiggen-Snøhetta", [61.63644, 8.31248], [62.3199, 9.2678], 32.91042, 91162.08], ["Bergen-Folgefonna", [60.39, 5.32], [60.0, 6.35], 126.80568, 71779.85], ["Nordkapp-Vardø", [71.17, 25.78], [70.37, 31.1], 111.99658, 214944.02], ["Stad sør", [62.19, 5.1], [61.5, 5.0], 183.96206, 77075.8]];
  it.each(PAIRS)('%s: bearing agrees with the geodesic', (_n, a, b, az, dist) => {
    const r = bearing({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });
    expect(Math.abs(((r.az - az + 540) % 360) - 180)).toBeLessThan(0.02);
    expect(Math.abs(r.dist / dist - 1)).toBeLessThan(0.001);
  });
  it.each(PAIRS)('%s: projecting along the bearing lands on the target', (_n, a, b, az, dist) => {
    const p = directionProjector({ lat: a[0], lon: a[1] })(az, dist);
    const q = toUtm33(b[0], b[1]);
    expect(Math.hypot(p[0] - q[0], p[1] - q[1]) / dist).toBeLessThan(0.001);
  });
});
