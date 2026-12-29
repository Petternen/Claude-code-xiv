import { describe, expect, it } from 'vitest';
import { along, climb, distances, minutesTo, nearest, parseGpx, simplify, stops, walkingMinutes } from '../src/geo/gpx';
import { bearing } from '../src/geo/projection';
import { nextStop } from '../src/ui/RoutePanel';
import type { OnRoute } from '../src/ui/routes';

const track = `<?xml version="1.0"?><gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><name>Fil</name></metadata>
<wpt lat="1" lon="2"><name>Bil</name></wpt>
<trk><name>Topp &amp; <![CDATA[<dal>]]></name><trkseg>
<trkpt lat="61.60" lon="8.30"><ele>1000</ele><time>2026-01-01T00:00:00Z</time></trkpt>
<trkpt lon='8.30' lat='61.61'><ele>1200.5</ele></trkpt></trkseg>
<trkseg><trkpt lat="61.62" lon="8.30"><ele>1100</ele></trkpt><trkpt lat="61.63" lon="8.30"/></trkseg></trk></gpx>`;

describe('GPX files', () => {
  it('reads tracks with their pauses, heights and name', () => {
    const r = parseGpx(track, 'fil');
    expect(r.points.map((p) => [p.lat, p.ele, !!p.gap])).toEqual([[61.6, 1000, false], [61.61, 1200.5, false], [61.62, 1100, true], [61.63, null, false]]);
    expect(r.name).toBe('Fil');
    expect(parseGpx(track.replace(/<metadata>.*<\/metadata>/, ''), 'fil').name).toBe('Topp & <dal>');
  });
  it('reads planned routes and prefixed tags, and uses the file name when there is no other', () => {
    const r = parseGpx('<g:gpx xmlns:g="x"><g:rte><g:rtept lat="60" lon="7"/><g:rtept lat="60.1" lon="7.1"></g:rtept></g:rte></g:gpx>', 'Min tur');
    expect(r).toMatchObject({ name: 'Min tur', points: [{ lat: 60, lon: 7, ele: null }, { lat: 60.1, lon: 7.1 }] });
  });
  it('says what is wrong with other files', () => {
    expect(() => parseGpx('<kml></kml>', '')).toThrow('ikke en GPX-fil');
    expect(() => parseGpx('<gpx><wpt lat="60" lon="7"/></gpx>', '')).toThrow('ingen rute');
  });
});

describe('along a route', () => {
  const points = parseGpx(track, '').points;
  const dist = distances(points);
  it('does not count the pause as walked', () => {
    const leg = bearing(points[0], points[1]).dist;
    expect(dist[2]).toBe(dist[1]);
    expect(dist[3] / leg).toBeCloseTo(2, 2);
  });
  it('finds a place from the distance, and the distance from the place', () => {
    const p = along(points, dist, dist[1] / 2);
    expect(p.lat).toBeCloseTo(61.605, 4);
    expect(p.ele).toBeCloseTo(1100.25, 0);
    const n = nearest(points, dist, { lat: 61.605, lon: 8.301 });
    expect(n.metres).toBeCloseTo(dist[1] / 2, -1);
    expect(n.off).toBeCloseTo(53, -1);
  });
  it('drops points on a straight line, but keeps corners', () => {
    const line = Array.from({ length: 100 }, (_, i) => ({ lat: 61 + i * 1e-4, lon: 8, ele: null }));
    expect(simplify([...line, { lat: 61.0099, lon: 8.01, ele: null }]).length).toBe(3);
  });
});

describe('climb and time', () => {
  it('ignores the noise of a recording', () => {
    expect(climb([100, 103, 99, 102, 98, 101])).toBe(0);
    expect(climb([0, 100, 97, 200, 50, 80])).toBe(230);
    expect(climb([500, 100])).toBe(0);
  });
  it("follows Naismith's rule", () => {
    expect(walkingMinutes(5000, 600)).toBe(120);
    expect(minutesTo({ step: 1000, heights: [0, 300, 600, 0, 0, 0] }, 2000)).toBe(24 + 60);
  });
  it('stops at the ends and the tops, and steps between them', () => {
    const heights = [0, 100, 900, 100, 0, 50, 700, 50, 0, 0, 0];
    const list = stops({ step: 500, heights });
    expect(list[0]).toBe(0);
    expect(list[list.length - 1]).toBe(5000);
    expect(list).toEqual(expect.arrayContaining([1000, 3000]));
    const here = { route: { length: 5000, profile: { step: 500, heights } }, metres: 1000, off: 0 } as unknown as OnRoute;
    expect(nextStop(here, 1)).toBeGreaterThan(1000);
    expect(nextStop({ ...here, metres: 5000 }, 1)).toBeNull();
    expect(nextStop({ ...here, off: 4000 }, 1)).toBe(0);
  });
});
