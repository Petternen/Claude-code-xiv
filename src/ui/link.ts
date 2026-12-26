/** A view as a link: #lat,lon,height,direction,pitch,field-of-view[,map] */
import type { LatLon } from '../geo/projection';
import type { Style } from '../render/panorama';
import type { Look } from '../view/PanoView';

export interface View {
  at: LatLon;
  eyeHeight: number;
  look: Look;
  style: Style;
  /** Opened from the map, so the app picks the first direction. */
  fresh?: boolean;
}

export const DEFAULT_LOOK: Look = { az: 0, el: -7, fov: 75 };

export function toHash(v: View): string {
  const n = [v.at.lat.toFixed(5), v.at.lon.toFixed(5), v.eyeHeight, v.look.az.toFixed(1), v.look.el.toFixed(1), v.look.fov.toFixed(0)];
  return `#${n.join(',')}${v.style === 'map' ? ',kart' : ''}`;
}

export function fromHash(hash: string): View | null {
  const parts = hash.replace(/^#/, '').split(',');
  const [lat, lon, h = 1.7, az = 0, el = -7, fov = 75] = parts.slice(0, 6).map(Number);
  if (parts.length < 2 || ![lat, lon, h, az, el, fov].every(Number.isFinite)) return null;
  if (lat < 57 || lat > 72 || lon < 3 || lon > 33) return null;
  const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
  return {
    at: { lat, lon },
    eyeHeight: clamp(h, 0.5, 1000),
    look: { az: ((az % 360) + 360) % 360, el: clamp(el, -89, 89), fov: clamp(fov, 12, 100) },
    style: parts[6] === 'kart' ? 'map' : 'natural',
  };
}
