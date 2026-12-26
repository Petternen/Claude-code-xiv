import { describe, expect, it } from 'vitest';
import { tagAs360 } from '../src/view/exif360';
import { orientationBasis } from '../src/view/orientation';

describe('motion control', () => {
  it('upright phone facing north looks at the horizon in the north, level', () => {
    const b = orientationBasis(0, 90, 0, 0, 0);
    expect(b.forward[1]).toBeCloseTo(1);
    expect(b.el).toBeCloseTo(0);
    expect(b.up[2]).toBeCloseTo(1);
    expect(b.right[0]).toBeCloseTo(1);
  });
  it('turning right increases the azimuth, and the offset adds to it', () => {
    // alpha counts counter-clockwise, so facing east is 270.
    expect(orientationBasis(270, 90, 0, 0, 0).az).toBeCloseTo(90);
    expect(orientationBasis(270, 90, 0, 0, 10).az).toBeCloseTo(100);
  });
  it('tilting back looks up, and lying flat looks straight down', () => {
    expect(orientationBasis(0, 120, 0, 0, 0).el).toBeCloseTo(30);
    expect(orientationBasis(0, 0, 0, 0, 0).el).toBeCloseTo(-90);
  });
  it('stays level when held sideways', () => {
    // Landscape with the top of the phone to the left: gamma -90, screen angle 90.
    const b = orientationBasis(0, 0, -90, 90, 0);
    expect(b.el).toBeCloseTo(0);
    expect(b.up[2]).toBeCloseTo(1);
    expect(b.right[2]).toBeCloseTo(0);
  });
});

it('adds panorama metadata after the JFIF header and keeps the image bytes', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xdb, 9, 9]);
  const out = tagAs360(jpeg, 4096, 2048);
  expect([...out.slice(0, 10)]).toEqual([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xe1]);
  expect(new TextDecoder().decode(out)).toContain('ProjectionType="equirectangular"');
  expect([...out.slice(-4)]).toEqual([0xff, 0xdb, 9, 9]);
  expect(out[10] * 256 + out[11]).toBe(out.length - jpeg.length - 2);
});
