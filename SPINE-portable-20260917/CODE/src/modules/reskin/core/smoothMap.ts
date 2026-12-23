// A smooth map of the plane that takes each given point to its given target (moving least squares,
// affine): exact for an affine set of pairs, close to every pair otherwise, and sensible a little way
// outside them. Pure module.
const SOFTEN = 0.05;

export function smoothMap(from: Array<[number, number]>, to: Array<[number, number]>): (x: number, y: number) => [number, number] {
  const count = from.length;
  const weights = new Float64Array(count);
  return (x, y) => {
    let total = 0, px = 0, py = 0, qx = 0, qy = 0;
    for (let i = 0; i < count; i += 1) {
      const dx = from[i][0] - x, dy = from[i][1] - y, d = dx * dx + dy * dy + SOFTEN;
      const w = 1 / (d * Math.sqrt(d));
      weights[i] = w; total += w;
      px += w * from[i][0]; py += w * from[i][1]; qx += w * to[i][0]; qy += w * to[i][1];
    }
    px /= total; py /= total; qx /= total; qy /= total;
    let mxx = 0, mxy = 0, myy = 0, axx = 0, axy = 0, ayx = 0, ayy = 0;
    for (let i = 0; i < count; i += 1) {
      const w = weights[i], ux = from[i][0] - px, uy = from[i][1] - py, vx = to[i][0] - qx, vy = to[i][1] - qy;
      mxx += w * ux * ux; mxy += w * ux * uy; myy += w * uy * uy;
      axx += w * vx * ux; axy += w * vx * uy; ayx += w * vy * ux; ayy += w * vy * uy;
    }
    const det = mxx * myy - mxy * mxy;
    // Points on one line say nothing about the other direction: just move along.
    if (!(Math.abs(det) > 1e-12 * (mxx + myy) * (mxx + myy))) return [x - px + qx, y - py + qy];
    const ux = x - px, uy = y - py;
    const sx = (myy * ux - mxy * uy) / det, sy = (mxx * uy - mxy * ux) / det;
    return [axx * sx + axy * sy + qx, ayx * sx + ayy * sy + qy];
  };
}
