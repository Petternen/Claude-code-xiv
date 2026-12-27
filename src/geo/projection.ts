/** Geodesy on GRS80 (identical to WGS84 for our purposes): UTM zone 33 and local directions. */

const A = 6378137;
const F = 1 / 298.257222101;
const E2 = F * (2 - F);
const RAD = Math.PI / 180;

const K0 = 0.9996;
const FALSE_EAST = 500000;
const LON0 = 15 * RAD;

// Krüger series in the third flattening, accurate to well below 1 mm across Norway.
const N = F / (2 - F);
const N2 = N * N;
const N3 = N2 * N;
const RECT = (A / (1 + N)) * (1 + N2 / 4 + (N2 * N2) / 64);
const ALPHA = [N / 2 - (2 * N2) / 3 + (5 * N3) / 16, (13 * N2) / 48 - (3 * N3) / 5, (61 * N3) / 240];
const BETA = [N / 2 - (2 * N2) / 3 + (37 * N3) / 96, N2 / 48 + N3 / 15, (17 * N3) / 480];
const DELTA = [2 * N - (2 * N2) / 3 - 2 * N3, (7 * N2) / 3 - (8 * N3) / 5, (56 * N3) / 15];
const ECC = (2 * Math.sqrt(N)) / (1 + N);

export interface LatLon {
  lat: number;
  lon: number;
}
export type XY = [x: number, y: number];

export function toUtm33(lat: number, lon: number): XY {
  const s = Math.sin(lat * RAD);
  const dl = lon * RAD - LON0;
  const t = Math.sinh(Math.atanh(s) - ECC * Math.atanh(ECC * s));
  const xi = Math.atan2(t, Math.cos(dl));
  const eta = Math.atanh(Math.sin(dl) / Math.sqrt(1 + t * t));
  let e = eta;
  let n = xi;
  for (let j = 1; j <= 3; j++) {
    e += ALPHA[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
    n += ALPHA[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
  }
  return [FALSE_EAST + K0 * RECT * e, K0 * RECT * n];
}

export function fromUtm33(x: number, y: number): LatLon {
  const xi = y / (K0 * RECT);
  const eta = (x - FALSE_EAST) / (K0 * RECT);
  let xp = xi;
  let ep = eta;
  for (let j = 1; j <= 3; j++) {
    xp -= BETA[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    ep -= BETA[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const chi = Math.asin(Math.sin(xp) / Math.cosh(ep));
  let lat = chi;
  for (let j = 1; j <= 3; j++) lat += DELTA[j - 1] * Math.sin(2 * j * chi);
  return { lat: lat / RAD, lon: (LON0 + Math.atan2(Math.sinh(ep), Math.cos(xp))) / RAD };
}

export const toUtm = (zone: number, lat: number, lon: number): XY => toUtm33(lat, lon - (zone - 33) * 6);

/** The zones differ only in which meridian they are centred on, 6° apart. */
export const fromUtm = (zone: number, x: number, y: number): LatLon => {
  const p = fromUtm33(x, y);
  return { lat: p.lat, lon: p.lon + (zone - 33) * 6 };
};

/**
 * Returns a function giving UTM33 coordinates at a true-north azimuth (degrees) and distance (m).
 * UTM33 grid north is up to ~9° off true north in western Norway, so directions must go through
 * the ellipsoid and never straight through the grid.
 */
export function directionProjector(origin: LatLon): (azDeg: number, dist: number) => XY {
  const la = origin.lat * RAD;
  const lo = origin.lon * RAD;
  const [sla, cla, slo, clo] = [Math.sin(la), Math.cos(la), Math.sin(lo), Math.cos(lo)];
  const nu = A / Math.sqrt(1 - E2 * sla * sla);
  const [x0, y0, z0] = [nu * cla * clo, nu * cla * slo, nu * (1 - E2) * sla];
  const b = A * (1 - F);
  const ep2 = E2 / (1 - E2);
  return (azDeg, dist) => {
    const e = Math.sin(azDeg * RAD) * dist;
    const n = Math.cos(azDeg * RAD) * dist;
    const x = x0 - slo * e - sla * clo * n;
    const y = y0 + clo * e - sla * slo * n;
    const z = z0 + cla * n;
    const p = Math.hypot(x, y);
    const th = Math.atan2(z * A, p * b);
    const lat = Math.atan2(z + ep2 * b * Math.sin(th) ** 3, p - E2 * A * Math.cos(th) ** 3);
    return toUtm33(lat / RAD, Math.atan2(y, x) / RAD);
  };
}

/** True-north azimuth (degrees) and distance (m) between two points, for targets within ~300 km. */
export function bearing(from: LatLon, to: LatLon): { az: number; dist: number } {
  const ecef = ({ lat, lon }: LatLon) => {
    const s = Math.sin(lat * RAD);
    const c = Math.cos(lat * RAD);
    const nu = A / Math.sqrt(1 - E2 * s * s);
    return [nu * c * Math.cos(lon * RAD), nu * c * Math.sin(lon * RAD), nu * (1 - E2) * s];
  };
  const a = ecef(from);
  const d = ecef(to).map((v, i) => v - a[i]);
  const [sla, cla] = [Math.sin(from.lat * RAD), Math.cos(from.lat * RAD)];
  const [slo, clo] = [Math.sin(from.lon * RAD), Math.cos(from.lon * RAD)];
  const e = -slo * d[0] + clo * d[1];
  const n = -sla * clo * d[0] - sla * slo * d[1] + cla * d[2];
  return { az: (Math.atan2(e, n) / RAD + 360) % 360, dist: Math.hypot(...d) };
}
