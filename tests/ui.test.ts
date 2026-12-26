import { describe, expect, it } from 'vitest';
import { DEFAULT_LOOK, fromHash, toHash } from '../src/ui/link';
import { LAYERS } from '../src/view/overlay';
import { parseCoordinates, rankPlaces } from '../src/ui/places';

describe('links', () => {
  it('survive a round trip', () => {
    const v = { at: { lat: 61.63644, lon: 8.31248 }, eyeHeight: 10, look: { az: 230.5, el: -6, fov: 60 }, style: 'map' as const, layers: { ...LAYERS, water: false, treeHeights: true } };
    expect(fromHash(toHash(v))).toEqual(v);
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
