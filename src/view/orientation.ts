/** Turns device orientation angles into the direction the back of the phone points (x east, y north, z up). */
export type Vec3 = [number, number, number];
export interface Basis {
  right: Vec3;
  up: Vec3;
  forward: Vec3;
}

const RAD = Math.PI / 180;

export function orientationBasis(
  alpha: number,
  beta: number,
  gamma: number,
  screenAngle: number,
  azOffset: number,
): Basis & { az: number; el: number } {
  const [a, b, g, s] = [(alpha - azOffset) * RAD, beta * RAD, gamma * RAD, screenAngle * RAD];
  const [ca, sa, cb, sb, cg, sg] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(g), Math.sin(g)];
  // Columns of Rz(alpha)·Rx(beta)·Ry(gamma): the device axes in world coordinates.
  const X: Vec3 = [ca * cg - sa * sb * sg, sa * cg + ca * sb * sg, -cb * sg];
  const Y: Vec3 = [-sa * cb, ca * cb, sb];
  const Z: Vec3 = [ca * sg + sa * sb * cg, sa * sg - ca * sb * cg, cb * cg];
  const [cs, ss] = [Math.cos(s), Math.sin(s)];
  const right = X.map((v, i) => v * cs - Y[i] * ss) as Vec3;
  const up = X.map((v, i) => v * ss + Y[i] * cs) as Vec3;
  const forward = Z.map((v) => -v) as Vec3;
  const az = (Math.atan2(forward[0], forward[1]) / RAD + 360) % 360;
  return { right, up, forward, az, el: Math.asin(Math.max(-1, Math.min(1, forward[2]))) / RAD };
}
