import { describe, expect, it } from 'vitest';
import { DISC, lightAt, momentOf, sunAt, sunHours, utcOf } from '../src/geo/sun';
import { sunDay } from '../src/ui/SunPanel';

const galdhopiggen = { lat: 61.6364, lon: 8.3125 };
const tromso = { lat: 69.6492, lon: 18.9553 };
const bergen = { lat: 60.3913, lon: 5.3221 };

describe('position of the sun', () => {
  // Answers from the Norwegian Meteorological Institute, api.met.no/weatherapi/sunrise/3.0.
  it.each([
    ['Galdhøpiggen sunrise', galdhopiggen, '2026-06-21T02:41+01:00', 30.21],
    ['Galdhøpiggen sunset', galdhopiggen, '2026-06-21T22:15+01:00', 329.8],
    ['Bergen sunrise', bergen, '2026-03-20T06:40+01:00', 88.84],
    ['Bergen sunset', bergen, '2026-03-20T18:53+01:00', 271.57],
  ])('%s', (_, at, time, az) => {
    const s = sunAt(Date.parse(time), at);
    expect(Math.abs(s.el + DISC)).toBeLessThan(0.12);
    expect(Math.abs(s.az - az)).toBeLessThan(0.4);
  });
  it.each([
    [galdhopiggen, '2026-06-21T12:28+01:00', 51.8],
    [bergen, '2026-03-20T12:46+01:00', 29.56],
    [tromso, '2026-12-21T11:42+01:00', -3.09],
  ])('is as high at midday as the institute says', (at, time, el) => {
    const s = sunAt(Date.parse(time), at);
    expect(Math.abs(s.el - el)).toBeLessThan(0.06);
    expect(Math.abs(s.az - 180)).toBeLessThan(0.6);
  });
});

describe('the clock in Norway', () => {
  it('follows summer time, also on the days it changes', () => {
    expect(new Date(utcOf({ day: '2026-06-21', minutes: 14 * 60 + 30 })).toISOString()).toBe('2026-06-21T12:30:00.000Z');
    expect(new Date(utcOf({ day: '2026-12-21', minutes: 14 * 60 + 30 })).toISOString()).toBe('2026-12-21T13:30:00.000Z');
    expect(new Date(utcOf({ day: '2026-03-29', minutes: 60 })).toISOString()).toBe('2026-03-29T00:00:00.000Z');
    expect(new Date(utcOf({ day: '2026-03-29', minutes: 240 })).toISOString()).toBe('2026-03-29T02:00:00.000Z');
    expect(new Date(utcOf({ day: '2026-10-25', minutes: 240 })).toISOString()).toBe('2026-10-25T03:00:00.000Z');
    for (const day of ['2026-03-29', '2026-10-25', '2026-07-01']) for (const minutes of [0, 59, 200, 720, 1439]) expect(momentOf(utcOf({ day, minutes }))).toEqual({ day, minutes });
  });
});

describe('sun at a place', () => {
  it('has no sun in the polar night and sun all day in June', () => {
    expect(sunHours('2026-12-21', tromso, null)).toEqual([]);
    expect(sunHours('2026-06-21', tromso, null)).toEqual([[0, 1440]]);
  });
  it('waits for the sun to clear the mountains', () => {
    // A wall 20° high towards everything east of south.
    const horizon = Float32Array.from({ length: 720 }, (_, i) => (i < 360 ? 20 : 0));
    const [[from, to]] = sunHours('2026-06-21', galdhopiggen, horizon);
    expect(sunAt(utcOf({ day: '2026-06-21', minutes: from }), galdhopiggen).el).toBeCloseTo(20, 0);
    expect(Math.abs(to - (23 * 60 + 15))).toBeLessThan(3);
  });
  it('joins short breaks behind trees', () => {
    const horizon = Float32Array.from({ length: 720 }, (_, i) => (i === 360 || i === 361 ? 60 : 0));
    expect(sunHours('2026-06-21', galdhopiggen, horizon).length).toBe(2);
    expect(sunDay('2026-06-21', galdhopiggen, horizon).here.length).toBe(1);
  });
});

it('gives the fixed light at its own height, warm light at sunset and none from a sun that is down', () => {
  expect(lightAt(32)).toMatchObject({ sky: [1, 1, 1], sun: [1, 1, 1], haze: [186, 207, 227], day: 1 });
  const low = lightAt(2);
  expect(low.sun[0]).toBeGreaterThan(2 * low.sun[2]);
  expect(lightAt(-3).sun).toEqual([0, 0, 0]);
  expect(lightAt(-40)).toEqual(lightAt(-14));
});
