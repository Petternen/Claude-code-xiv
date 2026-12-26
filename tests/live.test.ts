/** Checks against Kartverket's live services. Run with LIVE=1 npx vitest run tests/live.test.ts */
import { beforeAll, describe, expect, it } from 'vitest';
import { bearing, toUtm33 } from '../src/geo/projection';
import { boundsAround, elevationUrl, FULL_LEVELS, makeLevel, parseElevationTiff, type Level } from '../src/geo/terrain';
import { Panorama } from '../src/render/panorama';

// Ulriken's plateau hides nearby lower hills at standing height, hence the raised eye there.
// Rundemanen uses its measured summit; the place name is registered on a knoll 370 m away.
const VIEWPOINTS: { name: string; eye: number; lat: number; lon: number; peaks: [string, number, number][] }[] = [{"name": "Galdhøpiggen", "eye": 1.7, "lat": 61.63644, "lon": 8.31248, "peaks": [["Glittertinden", 61.65122, 8.55759], ["Snøhetta", 62.31984, 9.26769], ["Store Skagastølstinden", 61.4612, 7.87194], ["Rondeslottet", 61.91492, 9.851], ["Surtningssue", 61.53408, 8.57266], ["Lodalskåpa", 61.79061, 7.20465]]}, {"name": "Ulriken", "eye": 40, "lat": 60.37747, "lon": 5.38713, "peaks": [["Lyderhorn", 60.37392, 5.24196], ["Løvstakken", 60.36086, 5.31911], ["Rundemanen", 60.41302, 5.36674]]}];

describe.runIf(process.env.LIVE)('live terrain', () => {
  describe.each(VIEWPOINTS)('from $name', ({ eye, lat, lon, peaks }) => {
    let pano: Panorama;
beforeAll(async () => {
      const [x, y] = toUtm33(lat, lon);
      const levels: Level[] = await Promise.all(
        FULL_LEVELS.map(async (s) => {
          const t = Date.now();
          const r = await fetch(elevationUrl(boundsAround(x, y, s.half), s.size), { signal: AbortSignal.timeout(25000) });
          console.log(`level ±${s.half} m: ${Date.now() - t} ms`);
          return makeLevel(x, y, s, parseElevationTiff(await r.arrayBuffer()).data);
        }),
      );
      pano = new Panorama({ origin: { lat, lon }, levels, covers: [], maps: [] }, { eyeHeight: eye });
    }, 60000);

    it('ground height is within 2 m of the point service', async () => {
      const r = await fetch(`https://ws.geonorge.no/hoydedata/v1/punkt?nord=${lat}&ost=${lon}&koordsys=4258`);
      const z = (await r.json()).punkter[0].z;
      console.log(`ground ${pano.ground.toFixed(2)} m, point service ${z} m`);
      expect(Math.abs(pano.ground - z)).toBeLessThan(2);
    });

    it.each(peaks)('%s appears within 0.5° of its true direction', (name, plat, plon) => {
      const b = bearing({ lat, lon }, { lat: plat, lon: plon });
      let off = NaN;
      let top = -Infinity;
      for (let o = -1.5; o <= 1.5; o += 0.05) {
        const p = pano.visiblePitch(b.az + o, b.dist, Math.max(300, b.dist * 0.01));
        if (p > top) [top, off] = [p, o];
      }
      console.log(`${name}: true azimuth ${b.az.toFixed(2)}°, ${(b.dist / 1000).toFixed(1)} km, seen ${off.toFixed(2)}° off, pitch ${top.toFixed(2)}°`);
      expect(Math.abs(off)).toBeLessThan(0.5);
    });
  });
});
