import { describe, expect, it } from 'vitest';
import { DEFAULT_LOOK, fromHash, toHash } from '../src/ui/link';
import { LAYERS } from '../src/view/overlay';
import { parseCoordinates, rankPlaces } from '../src/ui/places';

describe('links', () => {
  it('survive a round trip', () => {
    const v = { at: { lat: 61.63644, lon: 8.31248 }, eyeHeight: 10, look: { az: 230.5, el: -6, fov: 60 }, style: 'map' as const, layers: { ...LAYERS, water: false, treeHeights: true } };
    expect(fromHash(toHash(v))).toEqual(v);
    const evening = { ...v, layers: { ...v.layers, sunPath: false, route: false }, moment: { day: '2026-06-21', minutes: 1290 } };
    expect(fromHash(toHash(evening))).toEqual(evening);
  });
  it('from before the sun and routes still open as they were', () => {
    const v = fromHash('#61.63644,8.31248,1.7,60.0,-4.0,75,natur,63')!;
    expect(v.layers).toEqual({ ...LAYERS, treeHeights: false });
    expect(v.moment).toBeUndefined();
    expect(fromHash('#61.6,8.3,1.7,60,-4,75,natur,63,2026-13-40T900')!.moment).toBeUndefined();
  });
  it('fall back to sensible values when shortened, and reject nonsense', () => {
    expect(fromHash('#61.6,8.3')).toMatchObject({ eyeHeight: 1.7, look: DEFAULT_LOOK });
    for (const h of ['', '#', '#abc,def', '#10,10', '#61.6']) expect(fromHash(h)).toBeNull();
  });
});

it.each(['61.636, 8.312', '61,636 8,312', '61.636°N 8.312°Ø'])('reads the coordinates %s', (t) => {
  expect(parseCoordinates(t)).toEqual({ lat: 61.636, lon: 8.312 });
});

it('puts exact names first, nearest first', () => {
  const n = (skrivemåte: string, nord: number) => ({ skrivemåte, navneobjekttype: 'Fjell', representasjonspunkt: { nord, øst: 6 } });
  const r = rankPlaces([n('Preikestolen fjellhytte', 59), n('Preikestolen', 62), n('Preikestolen', 59.1)], 'preikestolen', { lat: 59, lon: 6 });
  expect(r.map((p) => p.lat)).toEqual([59.1, 59]);
});
