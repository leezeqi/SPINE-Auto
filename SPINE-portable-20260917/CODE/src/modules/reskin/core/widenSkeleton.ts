// Makes one part wider in the skeleton: its meshes get a clean, non-self-intersecting outer contour
// and constrained Delaunay annulus around the old vertices; its fixed images get a bigger box. Every old
// vertex keeps its exact place, weights and animation; new outer vertices use chain-projected weights on
// single cloth chains, hub-bone rigid weights on multi-branch hub meshes (e.g. heads with beard/hair sub-bones),
// or their connected hull neighbour's weights and deform offsets otherwise. Pure module.
import { refString, type SkelDeformFrame, type SkelDoc, type SkelMesh } from '../skel/codec.ts';
import { decoupleLinkedMeshes, expandEnclosingClippingMasks, setupWorldTransforms, toBoneLocal, type BoneWorld } from '../skel/pose.ts';
import { extractMeshBoneChain } from './clothChains.ts';
import type { PartPlacement, RgbaImage, WidenedPart } from './contracts.ts';
import { distanceFrom } from './distance.ts';
import {
  attachmentName,
  firstDeform,
  meshWorldPoints,
  poseAttachmentDeform,
  resolvePoseDeforms,
  type PoseBones,
  type PoseDeformEvalOptions,
} from './poseGeometry.ts';
import { smoothMap } from './smoothMap.ts';
import { attachmentPath, resizeRegionAttachment } from './weaponSkeleton.ts';

/** One attachment showing the part: `entry` is its position in that skin's slot. */
export type PartUse = { skin: number; slot: number; entry: number };
type Point = [number, number];

/** How far past the last grown pixel the new outline runs. */
const RING_MARGIN = 1.5;
/** A corner turning more than this gets several new vertices, so the new outline goes round it. */
const CORNER_STEP = Math.PI / 3;
/** Minimum share of total mesh vertex weight carried by a single bone chain to use chain-projected outer weighting. */
const MIN_CHAIN_WEIGHT_SHARE = 0.85;
/** Minimum share of total mesh vertex weight carried by the root hub bone on a multi-branch hub-and-spoke mesh
 * (separates rigid-core heads/waistbands >= 22% from flowing multi-chain capes/skirts/tails whose collar root is <= 20%). */
const MIN_HUB_WEIGHT_SHARE = 0.22;
/** Max unweighted external descendant bones allowed on a child branch of a hub-and-spoke mesh (excludes major torso trunks). */
const MAX_HUB_BRANCH_EXTERNAL_DESCENDANTS = 11;

/** Every attachment showing this part, or none when a linked mesh is involved (it would lose its geometry). */
export function partUses(doc: SkelDoc, regionName: string): PartUse[] {
  const uses: PartUse[] = [], meshKeys = new Set<string>();
  let linked = false;
  doc.skins.forEach((skin, skinIndex) => skin.slots.forEach((group) => group.entries.forEach((entry, entryIndex) => {
    const attachment = entry.attachment;
    if (attachment.type !== 'region' && attachment.type !== 'mesh' && attachment.type !== 'linkedmesh') return;
    if (attachmentPath(doc, entry.key, attachment) !== regionName) return;
    if (attachment.type === 'linkedmesh') { linked = true; return; }
    uses.push({ skin: skinIndex, slot: group.slot, entry: entryIndex });
    if (attachment.type === 'mesh') meshKeys.add(`${group.slot}/${refString(doc, entry.key)}`);
  })));
  for (const skin of doc.skins) for (const group of skin.slots) for (const entry of group.entries) {
    if (entry.attachment.type === 'linkedmesh' && meshKeys.has(`${group.slot}/${refString(doc, entry.attachment.parent)}`)) linked = true;
  }
  return linked ? [] : uses;
}

const entryOf = (doc: SkelDoc, use: PartUse) => doc.skins[use.skin].slots.find((group) => group.slot === use.slot)!.entries[use.entry];

/** Centres of the pixels the picture gained, in the original picture's pixels. */
function grownPixels(original: RgbaImage, widened: WidenedPart): Point[] {
  const { image, placement } = widened, points: Point[] = [];
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
    if (!image.rgba[(y * image.width + x) * 4 + 3]) continue;
    const ox = x + placement.offsetX, oy = y + placement.offsetY;
    if (ox >= 0 && oy >= 0 && ox < original.width && oy < original.height && original.rgba[(oy * original.width + ox) * 4 + 3]) continue;
    points.push([ox + 0.5, oy + 0.5]);
  }
  return points;
}

function cross2(a: Point, b: Point, c: Point): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function polygonSignedArea(polygon: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < polygon.length; i += 1) {
    const [x0, y0] = polygon[i], [x1, y1] = polygon[(i + 1) % polygon.length];
    sum += x0 * y1 - x1 * y0;
  }
  return sum * 0.5;
}

function insidePolygon([x, y]: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function pointToSegmentDist([px, py]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const dx = bx - ax, dy = by - ay, d2 = dx * dx + dy * dy;
  const t = d2 > 1e-12 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / d2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function distToPolygonBoundary(point: Point, polygon: readonly Point[]): number {
  let best = Infinity;
  for (let i = 0; i < polygon.length; i += 1) {
    const d = pointToSegmentDist(point, polygon[i], polygon[(i + 1) % polygon.length]);
    if (d < best) best = d;
  }
  return best;
}

function segmentsProperlyIntersect(a: Point, b: Point, c: Point, d: Point, eps = 1e-7): boolean {
  const d1 = cross2(a, b, c), d2 = cross2(a, b, d);
  const d3 = cross2(c, d, a), d4 = cross2(c, d, b);
  return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps))
    && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
}

function pointOnSegment(p: Point, a: Point, b: Point, eps = 1e-6): boolean {
  if (Math.abs(cross2(a, b, p)) > eps * (Math.hypot(b[0] - a[0], b[1] - a[1]) + 1)) return false;
  return p[0] >= Math.min(a[0], b[0]) - eps && p[0] <= Math.max(a[0], b[0]) + eps
    && p[1] >= Math.min(a[1], b[1]) - eps && p[1] <= Math.max(a[1], b[1]) + eps;
}

function segmentsIntersectOrTouch(a: Point, b: Point, c: Point, d: Point, eps = 1e-7): boolean {
  if (segmentsProperlyIntersect(a, b, c, d, eps)) return true;
  return pointOnSegment(c, a, b, eps) || pointOnSegment(d, a, b, eps)
    || pointOnSegment(a, c, d, eps) || pointOnSegment(b, c, d, eps);
}

/** Counts non-adjacent edge pairs of a closed polygon that intersect or cross each other. */
export function countPolygonSelfIntersections(polygon: readonly Point[]): number {
  const n = polygon.length;
  if (n < 4) return 0;
  let count = 0;
  for (let i = 0; i < n; i += 1) {
    const a = polygon[i], b = polygon[(i + 1) % n];
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      const c = polygon[j], d = polygon[(j + 1) % n];
      if (segmentsProperlyIntersect(a, b, c, d)) count += 1;
    }
  }
  return count;
}

/** Counts triangles whose signed area opposes `expectedSign` (or the majority winding when omitted). */
export function countInvertedTriangles(
  triangles: readonly number[],
  points: readonly Point[],
  expectedSign?: 1 | -1,
): number {
  let pos = 0, neg = 0;
  for (let i = 0; i + 2 < triangles.length; i += 3) {
    const p0 = points[triangles[i]], p1 = points[triangles[i + 1]], p2 = points[triangles[i + 2]];
    if (!p0 || !p1 || !p2) continue;
    const area = cross2(p0, p1, p2);
    if (area > 1e-6) pos += 1;
    else if (area < -1e-6) neg += 1;
  }
  if (expectedSign === 1) return neg;
  if (expectedSign === -1) return pos;
  return Math.min(pos, neg);
}

/** Structural UV-space mesh health diagnostics (hull self-intersections and inverted triangles). */
export function meshGeometryDiagnostics(
  mesh: SkelMesh,
  size: { width: number; height: number } = { width: 1000, height: 1000 },
): { hullSelfIntersections: number; flippedTriangles: number } {
  const count = Math.floor(mesh.uvs.length / 2);
  if (count < 3) return { hullSelfIntersections: 0, flippedTriangles: 0 };
  const pts: Point[] = Array.from({ length: count }, (_, i) => [mesh.uvs[i * 2] * size.width, mesh.uvs[i * 2 + 1] * size.height]);
  const hullLen = Math.min(count, Math.max(0, mesh.hullLength));
  const hull = pts.slice(0, hullLen);
  return {
    hullSelfIntersections: countPolygonSelfIntersections(hull),
    flippedTriangles: countInvertedTriangles(mesh.triangles, pts),
  };
}

function majorityTriangleSign(triangles: readonly number[], points: readonly Point[], fallback: 1 | -1): 1 | -1 {
  let pos = 0, neg = 0;
  for (let i = 0; i + 2 < triangles.length; i += 3) {
    const area = cross2(points[triangles[i]], points[triangles[i + 1]], points[triangles[i + 2]]);
    if (area > 1e-6) pos += 1;
    else if (area < -1e-6) neg += 1;
  }
  if (pos === 0 && neg === 0) return fallback;
  return pos >= neg ? 1 : -1;
}

/** For each outline vertex, how far out the new outline has to run there (0 = stays). */
function reachOf(hull: readonly Point[], grown: readonly Point[]): number[] {
  const reach = hull.map(() => 0);
  for (const point of grown) {
    if (insidePolygon(point, hull)) continue;
    let best = Infinity, at = 0;
    for (let i = 0; i < hull.length; i += 1) {
      const [ax, ay] = hull[i], [bx, by] = hull[(i + 1) % hull.length], dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((point[0] - ax) * dx + (point[1] - ay) * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(point[0] - ax - t * dx, point[1] - ay - t * dy);
      if (d < best) { best = d; at = i; }
    }
    const next = (at + 1) % hull.length;
    reach[at] = Math.max(reach[at], best + RING_MARGIN); reach[next] = Math.max(reach[next], best + RING_MARGIN);
  }
  return reach;
}

/** The new outline vertices standing in front of hull vertex `index`, `distance` away from its two edges. */
function outerPoints(hull: readonly Point[], index: number, distance: number, outward: 1 | -1): Point[] {
  const count = hull.length, here = hull[index];
  const step = (direction: 1 | -1): Point | null => {
    for (let k = 1; k < count; k += 1) {
      const other = hull[(index + direction * k + count * count) % count], dx = other[0] - here[0], dy = other[1] - here[1], length = Math.hypot(dx, dy);
      if (length > 1e-6) return [dx / length, dy / length];
    }
    return null;
  };
  const before = step(-1), after = step(1);
  if (!before || !after) return [here];
  const arriving = Math.atan2(before[0] * outward, -before[1] * outward), leaving = Math.atan2(-after[0] * outward, after[1] * outward);
  let turn = (leaving - arriving) * outward;
  while (turn <= -Math.PI) turn += 2 * Math.PI;
  while (turn > Math.PI) turn -= 2 * Math.PI;
  if (turn <= 0) {
    const angle = arriving + (turn * outward) / 2, length = distance / Math.max(0.5, Math.cos(turn / 2));
    return [[here[0] + Math.cos(angle) * length, here[1] + Math.sin(angle) * length]];
  }
  const steps = Math.max(1, Math.ceil(turn / CORNER_STEP - 1e-9)), length = distance / Math.cos(turn / (2 * steps));
  return Array.from({ length: steps }, (_, k): Point => {
    const angle = arriving + outward * turn * (k + 0.5) / steps;
    return [here[0] + Math.cos(angle) * length, here[1] + Math.sin(angle) * length];
  });
}

/** New vertex list of a mesh: outline first, then the old vertices inside it. `ring` entries stand in front of old vertex `from`. */
type Ring = { vertices: Array<{ from: number; at: Point | null }>; hullLength: number; triangles: number[] };

/** Fast-path per-vertex offset ring (returns `null` if it would self-intersect, flip triangles, overshoot, or pinch). */
function tryNaiveOffsetRing(
  mesh: SkelMesh,
  hull: readonly Point[],
  pixels: readonly Point[],
  grown: readonly Point[],
  reach: readonly number[],
  origTriSign: 1 | -1,
): Ring | null {
  const count = pixels.length, hullCount = hull.length;
  const area = polygonSignedArea(hull);
  const outward: 1 | -1 = area > 0 ? 1 : -1;
  const vertices: Ring['vertices'] = [];
  const outer: number[][] = [];
  for (let i = 0; i < hullCount; i += 1) {
    outer.push([]);
    if (reach[i] === 0) { outer[i].push(vertices.length); vertices.push({ from: i, at: null }); continue; }
    for (const at of outerPoints(hull, i, reach[i], outward)) { outer[i].push(vertices.length); vertices.push({ from: i, at }); }
  }
  const hullLength = vertices.length;
  const newIndex = new Array<number>(count);
  vertices.forEach((vertex, index) => { if (!vertex.at) newIndex[vertex.from] = index; });
  for (let i = 0; i < count; i += 1) if (i >= hullCount || reach[i] > 0) { newIndex[i] = vertices.length; vertices.push({ from: i, at: null }); }

  const allPts: Point[] = vertices.map(({ from, at }) => at ?? pixels[from]);
  const newHull = allPts.slice(0, hullLength);

  // 1. Reject if the new outer hull self-intersects.
  if (countPolygonSelfIntersections(newHull) > 0) return null;

  // 2. Reject excessive miter overshoot past the combined oldHull + grown bounding box.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of hull) { if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
  for (const [x, y] of grown) { if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
  const maxAllowedPad = RING_MARGIN + 4.5;
  for (let i = 0; i < hullLength; i += 1) {
    if (!vertices[i].at) continue;
    const [x, y] = newHull[i];
    if (x < minX - maxAllowedPad || x > maxX + maxAllowedPad || y < minY - maxAllowedPad || y > maxY + maxAllowedPad) return null;
    if (insidePolygon(newHull[i], hull)) return null;
  }

  // 3. Reject if an unpushed (`reach === 0`) hull vertex sits next to a large push and creates a sharp inward pinch.
  for (let i = 0; i < hullCount; i += 1) {
    if (reach[i] !== 0) continue;
    const prevR = reach[(i - 1 + hullCount) % hullCount];
    const nextR = reach[(i + 1) % hullCount];
    if (Math.max(prevR, nextR) > 8) {
      const idx = outer[i][0];
      const pPrev = newHull[(idx - 1 + hullLength) % hullLength];
      const pHere = newHull[idx];
      const pNext = newHull[(idx + 1) % hullLength];
      const v1x = pPrev[0] - pHere[0], v1y = pPrev[1] - pHere[1];
      const v2x = pNext[0] - pHere[0], v2y = pNext[1] - pHere[1];
      const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
      if (l1 > 1e-4 && l2 > 1e-4) {
        const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
        const turnCross = (v1x * v2y - v1y * v2x) * outward;
        // Sharp acute pinch folding inward (interior angle > 240° or acute V-notch < 60° poking into the mesh)
        if (turnCross < 0 && dot > 0.35) return null;
      }
    }
  }

  // 4. Reject if any new outer edge crosses an old hull edge.
  for (let i = 0; i < hullLength; i += 1) {
    if (!vertices[i].at && !vertices[(i + 1) % hullLength].at) continue;
    const a = newHull[i], b = newHull[(i + 1) % hullLength];
    for (let j = 0; j < hullCount; j += 1) {
      const c = hull[j], d = hull[(j + 1) % hullCount];
      if (segmentsProperlyIntersect(a, b, c, d)) return null;
    }
  }

  // 5. Build ring triangles oriented consistently with `origTriSign` and reject any flipped/degenerate ring triangle.
  const ringTris: number[] = [];
  const pushRingTri = (a: number, b: number, c: number): boolean => {
    if (a === b || b === c || a === c) return true;
    const area2 = cross2(allPts[a], allPts[b], allPts[c]);
    if (Math.abs(area2) <= 1e-4) return false;
    // Notice: in `tryNaiveOffsetRing`, `(newIndex[i], outer[i][k+1], outer[i][k])` has sign `+outward`;
    // validate orientation directly against the canonical expected outward sign BEFORE matching `origTriSign`.
    const expectedNaiveSign = outward;
    if (area2 * expectedNaiveSign <= 1e-4) return false;
    if (origTriSign === expectedNaiveSign) ringTris.push(a, b, c);
    else ringTris.push(a, c, b);
    return true;
  };
  for (let i = 0; i < hullCount; i += 1) {
    const next = (i + 1) % hullCount;
    for (let k = 0; k + 1 < outer[i].length; k += 1) {
      if (!pushRingTri(newIndex[i], outer[i][k + 1], outer[i][k])) return null;
    }
    if (!pushRingTri(newIndex[i], outer[next][0], outer[i].at(-1)!)) return null;
    if (!pushRingTri(newIndex[i], newIndex[next], outer[next][0])) return null;
  }

  // Verify coverage of grown points (naive reachOf can occasionally leave a concave bay uncovered).
  const stride = Math.max(1, Math.floor(grown.length / 400));
  for (let i = 0; i < grown.length; i += stride) {
    if (!insidePolygon(grown[i], newHull) && distToPolygonBoundary(grown[i], newHull) > 0.75) return null;
  }

  const triangles = mesh.triangles.map((index) => newIndex[index]);
  triangles.push(...ringTris);
  return { vertices, hullLength, triangles };
}

/** Andrew's monotone chain convex hull (returns CCW points in math/pixel coords). */
function convexHull(points: readonly Point[]): Point[] {
  const sorted = points.slice().sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  if (sorted.length <= 2) return sorted;
  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-9) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const p = sorted[i];
    while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-9) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/** Outward-buffered convex hull (100% strictly convex, simple, strictly enclosing every point by >= margin). */
function bufferedConvexHull(points: readonly Point[], margin: number): Point[] {
  const ch = convexHull(points);
  if (ch.length < 3) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of points) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
    return [
      [minX - margin, minY - margin],
      [maxX + margin, minY - margin],
      [maxX + margin, maxY + margin],
      [minX - margin, maxY + margin],
    ];
  }
  // `ch` is strictly CCW (`area > 0`), so outward normal of edge `(a -> b)` is `(dy, -dx) / len`.
  const n = ch.length;
  const buffered: Point[] = [];
  for (let i = 0; i < n; i += 1) {
    const prev = ch[(i - 1 + n) % n], here = ch[i], next = ch[(i + 1) % n];
    const e1x = here[0] - prev[0], e1y = here[1] - prev[1], l1 = Math.hypot(e1x, e1y) || 1;
    const e2x = next[0] - here[0], e2y = next[1] - here[1], l2 = Math.hypot(e2x, e2y) || 1;
    const n1: Point = [e1y / l1, -e1x / l1];
    const n2: Point = [e2y / l2, -e2x / l2];
    const a1 = Math.atan2(n1[1], n1[0]), a2 = Math.atan2(n2[1], n2[0]);
    let turn = a2 - a1;
    while (turn < 0) turn += 2 * Math.PI;
    while (turn > 2 * Math.PI) turn -= 2 * Math.PI;
    if (turn > Math.PI) turn = 0;
    const steps = Math.max(1, Math.ceil(turn / CORNER_STEP - 1e-9));
    const len = margin / Math.max(0.5, Math.cos(turn / (2 * steps)));
    for (let k = 0; k < steps; k += 1) {
      const ang = a1 + (turn * (k + 0.5)) / steps;
      buffered.push([here[0] + Math.cos(ang) * len, here[1] + Math.sin(ang) * len]);
    }
  }
  // Subdivide very long edges so annulus triangles stay well-shaped.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of buffered) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  const maxEdge = Math.max(12, Math.hypot(maxX - minX, maxY - minY) * 0.18);
  const out: Point[] = [];
  for (let i = 0; i < buffered.length; i += 1) {
    const a = buffered[i], b = buffered[(i + 1) % buffered.length];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const subs = Math.max(1, Math.ceil(d / maxEdge));
    for (let s = 0; s < subs; s += 1) {
      const t = s / subs;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/** Rasterizes a polygon (fill + boundary edges) into a binary grid mask. */
function rasterizePolygon(bits: Uint8Array, gw: number, gh: number, gx0: number, gy0: number, step: number, polygon: readonly Point[]): void {
  const n = polygon.length;
  if (n < 3) return;
  const gPts: Point[] = polygon.map(([x, y]) => [(x - gx0) / step, (y - gy0) / step]);
  let minY = gh - 1, maxY = 0;
  for (const [, y] of gPts) {
    minY = Math.min(minY, Math.max(0, Math.floor(y)));
    maxY = Math.max(maxY, Math.min(gh - 1, Math.ceil(y)));
  }
  const xs: number[] = [];
  for (let gy = minY; gy <= maxY; gy += 1) {
    const sy = gy + 0.5;
    xs.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
      const [x0, y0] = gPts[j], [x1, y1] = gPts[i];
      if ((y0 <= sy && y1 > sy) || (y1 <= sy && y0 > sy)) {
        xs.push(x0 + ((sy - y0) * (x1 - x0)) / (y1 - y0));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xStart = Math.max(0, Math.floor(xs[k]));
      const xEnd = Math.min(gw - 1, Math.floor(xs[k + 1]));
      if (xEnd >= xStart) bits.fill(1, gy * gw + xStart, gy * gw + xEnd + 1);
    }
  }
  // Stamp edges directly so sub-pixel spikes are never missed.
  for (let i = 0; i < n; i += 1) {
    const [ax, ay] = gPts[i], [bx, by] = gPts[(i + 1) % n];
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) * 2));
    for (let s = 0; s <= steps; s += 1) {
      const gx = Math.floor(ax + ((bx - ax) * s) / steps);
      const gy = Math.floor(ay + ((by - ay) * s) / steps);
      if (gx >= 0 && gy >= 0 && gx < gw && gy < gh) bits[gy * gw + gx] = 1;
    }
  }
}

/** Stamps a filled disc of radius `r` around `(cx, cy)` onto `bits`. */
function stampDisc(bits: Uint8Array, gw: number, gh: number, cx: number, cy: number, r: number): void {
  const ir = Math.ceil(r), r2 = r * r;
  for (let dy = -ir; dy <= ir; dy += 1) {
    const y = cy + dy;
    if (y < 0 || y >= gh) continue;
    for (let dx = -ir; dx <= ir; dx += 1) {
      if (dx * dx + dy * dy > r2) continue;
      const x = cx + dx;
      if (x >= 0 && x < gw) bits[y * gw + x] = 1;
    }
  }
}

/** Fills all internal 0-holes in a binary mask (keeping a 1px zero border around the grid). */
function fillMaskHoles(bits: Uint8Array, gw: number, gh: number): void {
  const exterior = new Uint8Array(gw * gh);
  const queue: number[] = [];
  const push = (at: number) => {
    if (!bits[at] && !exterior[at]) { exterior[at] = 1; queue.push(at); }
  };
  for (let x = 0; x < gw; x += 1) { push(x); push((gh - 1) * gw + x); }
  for (let y = 1; y < gh - 1; y += 1) { push(y * gw); push(y * gw + gw - 1); }
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head], x = at % gw, y = (at - x) / gw;
    if (x > 0) push(at - 1);
    if (x + 1 < gw) push(at + 1);
    if (y > 0) push(at - gw);
    if (y + 1 < gh) push(at + gw);
  }
  for (let i = 0; i < bits.length; i += 1) if (!exterior[i]) bits[i] = 1;
}

/** Connects any disconnected foreground islands to the main component via a clean bridge corridor. */
function bridgeDisconnectedComponents(bits: Uint8Array, gw: number, gh: number, bridgeRadius: number): void {
  const labels = new Int32Array(gw * gh);
  const components: number[][] = [];
  for (let start = 0; start < bits.length; start += 1) {
    if (!bits[start] || labels[start]) continue;
    const id = components.length + 1;
    const comp = [start];
    labels[start] = id;
    for (let head = 0; head < comp.length; head += 1) {
      const at = comp[head], x = at % gw, y = (at - x) / gw;
      for (const next of [x > 0 ? at - 1 : -1, x + 1 < gw ? at + 1 : -1, y > 0 ? at - gw : -1, y + 1 < gh ? at + gw : -1]) {
        if (next >= 0 && bits[next] && !labels[next]) { labels[next] = id; comp.push(next); }
      }
    }
    components.push(comp);
  }
  if (components.length <= 1) return;
  components.sort((a, b) => b.length - a.length);
  const boundaryOf = (comp: number[]) => comp.filter((at) => {
    const x = at % gw, y = (at - x) / gw;
    return x === 0 || y === 0 || x + 1 === gw || y + 1 === gh
      || !bits[at - 1] || !bits[at + 1] || !bits[at - gw] || !bits[at + gw];
  });
  const mainBoundary = boundaryOf(components[0]);
  const strideMain = Math.max(1, Math.floor(mainBoundary.length / 250));
  for (let c = 1; c < components.length; c += 1) {
    const bnd = boundaryOf(components[c]);
    const strideSub = Math.max(1, Math.floor(bnd.length / 100));
    let bestD2 = Infinity, pA = mainBoundary[0], pB = bnd[0];
    for (let i = 0; i < mainBoundary.length; i += strideMain) {
      const a = mainBoundary[i], ax = a % gw, ay = (a - ax) / gw;
      for (let j = 0; j < bnd.length; j += strideSub) {
        const b = bnd[j], bx = b % gw, by = (b - bx) / gw;
        const d2 = (bx - ax) * (bx - ax) + (by - ay) * (by - ay);
        if (d2 < bestD2) { bestD2 = d2; pA = a; pB = b; }
      }
    }
    const ax = pA % gw, ay = (pA - ax) / gw, bx = pB % gw, by = (pB - bx) / gw;
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
    for (let s = 0; s <= steps; s += 1) {
      const x = Math.round(ax + ((bx - ax) * s) / steps);
      const y = Math.round(ay + ((by - ay) * s) / steps);
      stampDisc(bits, gw, gh, x, y, bridgeRadius);
    }
  }
}

/**
 * Extracts the strictly simple outer contour loop of a 4-connected hole-free binary mask via pixel-corner edge tracing
 * (every pixel `(x, y)` is the square `[x, x+1] × [y, y+1]`; resolving diagonal pinch corners cleanly without crossing).
 */
function traceMaskOuterContour(bits: Uint8Array, gw: number, gh: number): Point[] {
  // Collect directed CCW boundary edges around `1`-cells (right-hand rule in y-down grid -> CCW in (x, y) coords!).
  // For a `1`-cell at `(x, y)`:
  //   top neighbor 0    -> edge `(x+1, y) -> (x, y)` (left)
  //   left neighbor 0   -> edge `(x, y) -> (x, y+1)` (down)
  //   bottom neighbor 0 -> edge `(x, y+1) -> (x+1, y+1)` (right)
  //   right neighbor 0  -> edge `(x+1, y+1) -> (x+1, y)` (up)
  const stride = gw + 1;
  const nextMap = new Map<number, number[]>();
  const addDir = (x0: number, y0: number, x1: number, y1: number) => {
    const k0 = y0 * stride + x0, k1 = y1 * stride + x1;
    const list = nextMap.get(k0);
    if (list) list.push(k1);
    else nextMap.set(k0, [k1]);
  };
  for (let y = 1; y < gh - 1; y += 1) {
    const row = y * gw;
    for (let x = 1; x < gw - 1; x += 1) {
      if (!bits[row + x]) continue;
      if (!bits[row - gw + x]) addDir(x + 1, y, x, y);
      if (!bits[row + x - 1]) addDir(x, y, x, y + 1);
      if (!bits[row + gw + x]) addDir(x, y + 1, x + 1, y + 1);
      if (!bits[row + x + 1]) addDir(x + 1, y + 1, x + 1, y);
    }
  }
  const used = new Set<string>();
  let bestLoop: Point[] = [];
  let bestArea = -1;
  for (const [start, outs] of nextMap) {
    for (const firstNext of outs) {
      const firstKey = `${start}>${firstNext}`;
      if (used.has(firstKey)) continue;
      const loop: Point[] = [];
      let prev = start, curr = firstNext;
      used.add(firstKey);
      loop.push([start % stride, Math.floor(start / stride)]);
      let guard = 0;
      const maxSteps = gw * gh * 4 + 16;
      while (curr !== start && guard < maxSteps) {
        guard += 1;
        const cx = curr % stride, cy = Math.floor(curr / stride);
        loop.push([cx, cy]);
        const cands = nextMap.get(curr);
        if (!cands || !cands.length) break;
        let picked = -1;
        if (cands.length === 1) {
          picked = cands[0];
        } else {
          // At a diagonal checkerboard corner (2 outgoing edges), always take the sharp right/outer turn so the loop never crosses itself.
          const inDx = cx - (prev % stride), inDy = cy - Math.floor(prev / stride);
          let bestTurn = -Infinity;
          for (const cand of cands) {
            if (used.has(`${curr}>${cand}`)) continue;
            const outDx = (cand % stride) - cx, outDy = Math.floor(cand / stride) - cy;
            // Right turn in y-down (cross = inDx * outDy - inDy * outDx): prefer smallest exterior angle.
            const score = inDx * outDy - inDy * outDx;
            if (score > bestTurn) { bestTurn = score; picked = cand; }
          }
        }
        if (picked < 0 || used.has(`${curr}>${picked}`)) break;
        used.add(`${curr}>${picked}`);
        prev = curr;
        curr = picked;
      }
      if (curr === start && loop.length >= 4) {
        // Drop collinear grid steps immediately to shrink the polyline dramatically.
        const compact: Point[] = [];
        for (let i = 0; i < loop.length; i += 1) {
          const p0 = loop[(i - 1 + loop.length) % loop.length];
          const p1 = loop[i];
          const p2 = loop[(i + 1) % loop.length];
          if (Math.abs(cross2(p0, p1, p2)) > 1e-6) compact.push(p1);
        }
        const area = Math.abs(polygonSignedArea(compact));
        if (area > bestArea && compact.length >= 3) {
          bestArea = area;
          bestLoop = compact;
        }
      }
    }
  }
  return bestLoop;
}

/** Ramer-Douglas-Peucker simplification on an open polyline. */
function rdpOpen(pts: readonly Point[], eps: number): Point[] {
  if (pts.length <= 2) return pts.slice();
  const a = pts[0], b = pts[pts.length - 1];
  let maxD = -1, idx = 0;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const d = pointToSegmentDist(pts[i], a, b);
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD <= eps) return [a, b];
  const left = rdpOpen(pts.slice(0, idx + 1), eps);
  const right = rdpOpen(pts.slice(idx), eps);
  return [...left.slice(0, -1), ...right];
}

/** Closed-loop Douglas-Peucker simplification splitting at the diameter pair. */
function simplifyClosedPolygon(poly: readonly Point[], eps: number): Point[] {
  const n = poly.length;
  if (n <= 4) return poly.slice();
  // Find approximate diameter endpoints (farthest from poly[0], then farthest from that).
  let iA = 0, bestD = -1;
  for (let i = 1; i < n; i += 1) {
    const d = (poly[i][0] - poly[0][0]) ** 2 + (poly[i][1] - poly[0][1]) ** 2;
    if (d > bestD) { bestD = d; iA = i; }
  }
  let iB = (iA + Math.floor(n / 2)) % n;
  bestD = -1;
  for (let i = 0; i < n; i += 1) {
    const d = (poly[i][0] - poly[iA][0]) ** 2 + (poly[i][1] - poly[iA][1]) ** 2;
    if (d > bestD) { bestD = d; iB = i; }
  }
  if (iA === iB) return poly.slice();
  const arc1: Point[] = [];
  for (let i = iA; ; i = (i + 1) % n) { arc1.push(poly[i]); if (i === iB) break; }
  const arc2: Point[] = [];
  for (let i = iB; ; i = (i + 1) % n) { arc2.push(poly[i]); if (i === iA) break; }
  const s1 = rdpOpen(arc1, eps);
  const s2 = rdpOpen(arc2, eps);
  return [...s1.slice(0, -1), ...s2.slice(0, -1)];
}

/** Builds a clean, simple, smooth outer polygon strictly enclosing `oldHull` and all `grown` pixels. */
function buildCleanOuterPolygon(oldHull: readonly Point[], grown: readonly Point[]): Point[] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of oldHull) { if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
  for (const [x, y] of grown) { if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
  const span = Math.max(maxX - minX, maxY - minY, 1);
  const diag = Math.hypot(maxX - minX, maxY - minY);
  const step = Math.max(1, span / 220);

  const validates = (cand: readonly Point[]): boolean => {
    if (cand.length < 3 || Math.abs(polygonSignedArea(cand)) < 1) return false;
    if (countPolygonSelfIntersections(cand) > 0) return false;
    // Strictly enclose every vertex of `oldHull` with positive clearance so the hole bridge & annulus never degenerate.
    for (const p of oldHull) {
      if (!insidePolygon(p, cand) || distToPolygonBoundary(p, cand) < 0.4) return false;
    }
    // Check that no edge of `cand` intersects `oldHull`.
    for (let i = 0; i < cand.length; i += 1) {
      const a = cand[i], b = cand[(i + 1) % cand.length];
      for (let j = 0; j < oldHull.length; j += 1) {
        if (segmentsIntersectOrTouch(a, b, oldHull[j], oldHull[(j + 1) % oldHull.length], 1e-5)) return false;
      }
    }
    // Verify >= 99.5% (effectively 100%) coverage of grown pixels.
    let missed = 0;
    const maxMissed = Math.floor(grown.length * 0.002);
    for (const g of grown) {
      if (!insidePolygon(g, cand) && distToPolygonBoundary(g, cand) > 0.5) {
        missed += 1;
        if (missed > maxMissed) return false;
      }
    }
    return true;
  };

  const tightDilate = Math.min(RING_MARGIN + 1.5, Math.max(RING_MARGIN + 0.35, diag * 0.02));
  for (const attempt of [
    { extraDilatePx: tightDilate, closePx: Math.min(12, Math.max(3, diag * 0.035)), epsScale: 0.018 },
    { extraDilatePx: RING_MARGIN + 3.0, closePx: Math.min(14, Math.max(4, diag * 0.04)), epsScale: 0.009 },
  ]) {
    const rDilate = Math.max(1.5, Math.ceil(attempt.extraDilatePx / step));
    const rClose = Math.max(2, Math.round(attempt.closePx / step));
    const marginCells = rDilate + rClose + 4;
    const gw = Math.ceil((maxX - minX) / step) + 2 * marginCells + 2;
    const gh = Math.ceil((maxY - minY) / step) + 2 * marginCells + 2;
    const gx0 = minX - marginCells * step;
    const gy0 = minY - marginCells * step;

    const base = new Uint8Array(gw * gh);
    rasterizePolygon(base, gw, gh, gx0, gy0, step, oldHull);
    for (const [x, y] of grown) {
      const gx = Math.floor((x - gx0) / step), gy = Math.floor((y - gy0) / step);
      if (gx >= 1 && gy >= 1 && gx < gw - 1 && gy < gh - 1) base[gy * gw + gx] = 1;
    }

    // Exact Euclidean dilation (`rDilate + rClose`), then erosion (`rClose`) = dilation + smooth morphological closing!
    const distOut = distanceFrom({ width: gw, height: gh, bits: base });
    const dilated = new Uint8Array(gw * gh);
    const totalR = rDilate + rClose;
    for (let y = 1; y < gh - 1; y += 1) {
      const row = y * gw;
      for (let x = 1; x < gw - 1; x += 1) {
        if (distOut[row + x] <= totalR) dilated[row + x] = 1;
      }
    }
    fillMaskHoles(dilated, gw, gh);
    const invDilated = new Uint8Array(gw * gh);
    for (let i = 0; i < dilated.length; i += 1) invDilated[i] = dilated[i] ? 0 : 1;
    const distIn = distanceFrom({ width: gw, height: gh, bits: invDilated });
    const closed = new Uint8Array(gw * gh);
    for (let y = 1; y < gh - 1; y += 1) {
      const row = y * gw;
      for (let x = 1; x < gw - 1; x += 1) {
        if (distIn[row + x] >= rClose || distOut[row + x] <= rDilate) closed[row + x] = 1;
      }
    }
    bridgeDisconnectedComponents(closed, gw, gh, Math.max(2, Math.ceil(rDilate * 0.8)));
    fillMaskHoles(closed, gw, gh);
    // Keep 1px border clear for clean contour tracing.
    for (let x = 0; x < gw; x += 1) { closed[x] = 0; closed[(gh - 1) * gw + x] = 0; }
    for (let y = 0; y < gh; y += 1) { closed[y * gw] = 0; closed[y * gw + gw - 1] = 0; }

    const rawLoop = traceMaskOuterContour(closed, gw, gh);
    if (rawLoop.length < 3) continue;
    const worldLoop: Point[] = rawLoop.map(([gx, gy]) => [gx0 + gx * step, gy0 + gy * step]);
    const eps = Math.max(1.5, diag * attempt.epsScale);
    const simplified = simplifyClosedPolygon(worldLoop, eps);
    if (validates(simplified)) return simplified;
    const finer = simplifyClosedPolygon(worldLoop, Math.max(0.8, eps * 0.45));
    if (validates(finer)) return finer;
  }

  // Indestructible fallback: outward-buffered convex hull of `oldHull ∪ grown`.
  return bufferedConvexHull([...oldHull, ...grown], RING_MARGIN + 2.0);
}

/** Tests whether point `p` lies inside or on the boundary of CCW triangle `(a, b, c)`. */
function pointInCCWTriangle(p: Point, a: Point, b: Point, c: Point, eps = 1e-8): boolean {
  return cross2(a, b, p) >= -eps && cross2(b, c, p) >= -eps && cross2(c, a, p) >= -eps;
}

/** True when ray `curr -> target` points strictly into the interior of a polygon given its `prev -> curr -> next` corner. */
function locallyInsideCorner(prev: Point, curr: Point, next: Point, target: Point): boolean {
  // For a CCW polygon, interior is to the LEFT of `prev -> curr` and `curr -> next`.
  if (cross2(prev, curr, next) >= 0) {
    // Convex corner: target must be strictly left of both edges.
    return cross2(prev, curr, target) > 1e-9 && cross2(curr, next, target) > 1e-9;
  }
  // Reflex corner: exterior wedge is strictly right of both edges; interior is the complement.
  return !(cross2(prev, curr, target) <= 1e-9 && cross2(curr, next, target) <= 1e-9);
}

/** Ear-clips a CCW cyclic node sequence (possibly with a zero-width bridge slit) and refines unconstrained diagonals via Lawson Delaunay flips. */
function triangulateCyclicLoopAndRefine(
  seq: ReadonlyArray<{ pt: Point; vid: number }>,
  allPts: readonly Point[],
  constrained: ReadonlySet<string>,
  targetTriSign: 1 | -1,
): number[] | null {
  type Node = { pt: Point; vid: number; prev: Node; next: Node };
  const nodes: Node[] = seq.map((entry) => ({ pt: entry.pt, vid: entry.vid, prev: null as unknown as Node, next: null as unknown as Node }));
  if (nodes.length < 3) return null;
  for (let i = 0; i < nodes.length; i += 1) {
    nodes[i].prev = nodes[(i - 1 + nodes.length) % nodes.length];
    nodes[i].next = nodes[(i + 1) % nodes.length];
  }

  let head: Node = nodes[0];
  let remaining = nodes.length;
  const ccwTris: Array<[number, number, number]> = [];

  const minAngleScore = (a: Point, b: Point, c: Point): number => {
    const area2 = cross2(a, b, c);
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const l3 = Math.hypot(a[0] - c[0], a[1] - c[1]);
    return area2 / (l1 * l1 + l2 * l2 + l3 * l3 + 1e-12);
  };

  const isEar = (node: Node): boolean => {
    const a = node.prev, b = node, c = node.next;
    if (a.vid === b.vid || b.vid === c.vid || a.vid === c.vid) return false;
    if (cross2(a.pt, b.pt, c.pt) <= 1e-8) return false;
    for (let q = c.next; q !== a; q = q.next) {
      if (q.vid === a.vid || q.vid === b.vid || q.vid === c.vid) continue;
      if (pointInCCWTriangle(q.pt, a.pt, b.pt, c.pt)) return false;
    }
    return true;
  };

  let guard = remaining * remaining + 32;
  while (remaining > 3 && guard > 0) {
    guard -= 1;
    let collapsed = false;
    let scan = head;
    for (let k = 0; k < remaining; k += 1) {
      if (scan.vid === scan.next.vid) {
        const drop = scan.next;
        scan.next = drop.next;
        drop.next.prev = scan;
        if (head === drop) head = scan;
        remaining -= 1;
        collapsed = true;
        break;
      }
      if (scan.prev.vid === scan.next.vid) {
        const a = scan.prev, c = scan.next;
        a.next = c.next;
        c.next.prev = a;
        if (head === scan || head === c) head = a;
        remaining -= 2;
        collapsed = true;
        break;
      }
      scan = scan.next;
    }
    if (collapsed) continue;

    let bestEar: Node | null = null;
    let bestScore = -Infinity;
    scan = head;
    for (let k = 0; k < remaining; k += 1) {
      if (isEar(scan)) {
        const score = minAngleScore(scan.prev.pt, scan.pt, scan.next.pt);
        if (score > bestScore) { bestScore = score; bestEar = scan; }
      }
      scan = scan.next;
    }

    if (!bestEar) {
      scan = head;
      for (let k = 0; k < remaining; k += 1) {
        const a = scan.prev, b = scan, c = scan.next;
        if (a.vid !== b.vid && b.vid !== c.vid && a.vid !== c.vid && Math.abs(cross2(a.pt, b.pt, c.pt)) <= 1e-6) {
          bestEar = b;
          break;
        }
        scan = scan.next;
      }
      if (!bestEar) return null;
      const a = bestEar.prev, c = bestEar.next;
      a.next = c; c.prev = a;
      if (head === bestEar) head = a;
      remaining -= 1;
      continue;
    }

    const a = bestEar.prev, b = bestEar, c = bestEar.next;
    ccwTris.push([a.vid, b.vid, c.vid]);
    a.next = c; c.prev = a;
    if (head === b) head = a;
    remaining -= 1;
  }

  if (remaining === 3) {
    const a = head.prev, b = head, c = head.next;
    if (a.vid !== b.vid && b.vid !== c.vid && a.vid !== c.vid && cross2(a.pt, b.pt, c.pt) > 1e-8) {
      ccwTris.push([a.vid, b.vid, c.vid]);
    }
  }
  if (!ccwTris.length) return null;

  const edgeKey = (u: number, v: number) => (u < v ? `${u}-${v}` : `${v}-${u}`);
  const inCircle = (a: Point, b: Point, c: Point, d: Point): number => {
    const ax = a[0] - d[0], ay = a[1] - d[1];
    const bx = b[0] - d[0], by = b[1] - d[1];
    const cx = c[0] - d[0], cy = c[1] - d[1];
    return (ax * ax + ay * ay) * (bx * cy - cx * by)
      - (bx * bx + by * by) * (ax * cy - cx * ay)
      + (cx * cx + cy * cy) * (ax * by - bx * ay);
  };

  const maxFlips = ccwTris.length * 6;
  for (let iter = 0; iter < maxFlips; iter += 1) {
    const edgeToTris = new Map<string, Array<{ triIdx: number; u: number; v: number; opp: number }>>();
    for (let t = 0; t < ccwTris.length; t += 1) {
      const [i0, i1, i2] = ccwTris[t];
      for (const [u, v, opp] of [[i0, i1, i2], [i1, i2, i0], [i2, i0, i1]] as const) {
        const key = edgeKey(u, v);
        if (constrained.has(key)) continue;
        const list = edgeToTris.get(key);
        if (list) list.push({ triIdx: t, u, v, opp });
        else edgeToTris.set(key, [{ triIdx: t, u, v, opp }]);
      }
    }
    let flipped = false;
    for (const pair of edgeToTris.values()) {
      if (pair.length !== 2) continue;
      const [e1, e2] = pair;
      const u = e1.u, v = e1.v, w1 = e1.opp, w2 = e2.opp;
      if (w1 === w2 || u === w2 || v === w1) continue;
      const pu = allPts[u], pv = allPts[v], pw1 = allPts[w1], pw2 = allPts[w2];
      if (cross2(pw1, pu, pw2) <= 1e-6 || cross2(pw2, pv, pw1) <= 1e-6) continue;
      if (inCircle(pu, pv, pw1, pw2) <= 1e-7) continue;
      ccwTris[e1.triIdx] = [w1, u, w2];
      ccwTris[e2.triIdx] = [w2, v, w1];
      flipped = true;
      break;
    }
    if (!flipped) break;
  }

  const out: number[] = [];
  for (const [a, b, c] of ccwTris) {
    if (targetTriSign === 1) out.push(a, b, c);
    else out.push(a, c, b);
  }
  return out;
}

/**
 * Triangulates the annular region strictly between simple outer polygon `outerPts` and strictly enclosed
 * simple inner polygon `innerPts` via exact visibility bridge + best-angle ear-clipping + Constrained Delaunay
 * Lawson edge-flipping. Returns triangle vertex index triples using `outerVids` and `innerVids`.
 */
function triangulateAnnulus(
  outerPtsRaw: readonly Point[],
  outerVidsRaw: readonly number[],
  innerPtsRaw: readonly Point[],
  innerVidsRaw: readonly number[],
  allPts: readonly Point[],
  targetTriSign: 1 | -1,
): number[] | null {
  const outerFlip = polygonSignedArea(outerPtsRaw) < 0;
  const outerPts = outerFlip ? outerPtsRaw.slice().reverse() : outerPtsRaw.slice();
  const outerVids = outerFlip ? outerVidsRaw.slice().reverse() : outerVidsRaw.slice();

  const dedupInPts: Point[] = [];
  const dedupInVids: number[] = [];
  for (let i = 0; i < innerPtsRaw.length; i += 1) {
    const p = innerPtsRaw[i];
    const prev = dedupInPts[dedupInPts.length - 1];
    if (prev && Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 1e-4) continue;
    dedupInPts.push(p);
    dedupInVids.push(innerVidsRaw[i]);
  }
  while (dedupInPts.length > 2 && Math.hypot(dedupInPts[0][0] - dedupInPts.at(-1)![0], dedupInPts[0][1] - dedupInPts.at(-1)![1]) < 1e-4) {
    dedupInPts.pop();
    dedupInVids.pop();
  }
  if (dedupInPts.length < 3 || outerPts.length < 3) return null;

  const innerFlip = polygonSignedArea(dedupInPts) > 0;
  const innerPts = innerFlip ? dedupInPts.slice().reverse() : dedupInPts;
  const innerVids = innerFlip ? dedupInVids.slice().reverse() : dedupInVids;
  const nOut = outerPts.length, nIn = innerPts.length;

  let mIdx = 0;
  for (let i = 1; i < nIn; i += 1) {
    if (innerPts[i][0] > innerPts[mIdx][0] || (innerPts[i][0] === innerPts[mIdx][0] && innerPts[i][1] < innerPts[mIdx][1])) {
      mIdx = i;
    }
  }
  const M = innerPts[mIdx];
  const mPrev = innerPts[(mIdx - 1 + nIn) % nIn];
  const mNext = innerPts[(mIdx + 1) % nIn];

  const outerOrder = Array.from({ length: nOut }, (_, i) => i)
    .sort((a, b) => Math.hypot(outerPts[a][0] - M[0], outerPts[a][1] - M[1]) - Math.hypot(outerPts[b][0] - M[0], outerPts[b][1] - M[1]));

  let pIdx = -1;
  for (const cand of outerOrder) {
    const P = outerPts[cand];
    const pPrev = outerPts[(cand - 1 + nOut) % nOut];
    const pNext = outerPts[(cand + 1) % nOut];
    if (!locallyInsideCorner(mPrev, M, mNext, P)) continue;
    if (!locallyInsideCorner(pPrev, P, pNext, M)) continue;
    let blocked = false;
    for (let i = 0; i < nOut; i += 1) {
      const next = (i + 1) % nOut;
      if (i === cand || next === cand) continue;
      if (segmentsIntersectOrTouch(M, P, outerPts[i], outerPts[next])) { blocked = true; break; }
    }
    if (blocked) continue;
    for (let i = 0; i < nIn; i += 1) {
      const next = (i + 1) % nIn;
      if (i === mIdx || next === mIdx) continue;
      if (segmentsIntersectOrTouch(M, P, innerPts[i], innerPts[next])) { blocked = true; break; }
    }
    if (!blocked) { pIdx = cand; break; }
  }
  if (pIdx < 0) return null;

  const seq: Array<{ pt: Point; vid: number }> = [];
  for (let i = 0; i <= pIdx; i += 1) seq.push({ pt: outerPts[i], vid: outerVids[i] });
  for (let k = 0; k < nIn; k += 1) {
    const idx = (mIdx + k) % nIn;
    seq.push({ pt: innerPts[idx], vid: innerVids[idx] });
  }
  seq.push({ pt: innerPts[mIdx], vid: innerVids[mIdx] });
  seq.push({ pt: outerPts[pIdx], vid: outerVids[pIdx] });
  for (let i = pIdx + 1; i < nOut; i += 1) seq.push({ pt: outerPts[i], vid: outerVids[i] });

  const edgeKey = (u: number, v: number) => (u < v ? `${u}-${v}` : `${v}-${u}`);
  const constrained = new Set<string>();
  for (let i = 0; i < nOut; i += 1) constrained.add(edgeKey(outerVids[i], outerVids[(i + 1) % nOut]));
  for (let i = 0; i < nIn; i += 1) constrained.add(edgeKey(innerVids[i], innerVids[(i + 1) % nIn]));
  return triangulateCyclicLoopAndRefine(seq, allPts, constrained, targetTriSign);
}

/**
 * Partial-arc pocket widening for one-sided growth on concave meshes: keeps the long ungrown side of `oldHull`
 * directly in the new outer hull (zero extra vertices on untouched sides) and triangulates only the grown pocket.
 */
function tryPartialArcRing(
  mesh: SkelMesh,
  hull: readonly Point[],
  pixels: readonly Point[],
  grown: readonly Point[],
  reach: readonly number[],
  origTriSign: 1 | -1,
): Ring | null {
  const count = pixels.length, hullCount = hull.length;
  if (hullCount < 6) return null;
  const oldAreaSign: 1 | -1 = polygonSignedArea(hull) >= 0 ? 1 : -1;
  // Work in CCW hull order with mapping back to original hull indices.
  const ccwOrder = Array.from({ length: hullCount }, (_, i) => (oldAreaSign > 0 ? i : hullCount - 1 - i));
  const ccwHull: Point[] = ccwOrder.map((idx) => hull[idx]);

  // Mark vertices strictly untouched by growth (`reach === 0` and safely away from every grown pixel).
  const minClear = RING_MARGIN + 2.5;
  const untouched = ccwOrder.map((oldIdx, k) => {
    if (reach[oldIdx] > 0) return false;
    const [hx, hy] = ccwHull[k];
    for (let i = 0; i < grown.length; i += 1) {
      if (Math.hypot(grown[i][0] - hx, grown[i][1] - hy) <= minClear) return false;
    }
    return true;
  });

  // Find longest contiguous run of untouched vertices around the cyclic hull.
  let bestStart = -1, bestLen = 0;
  for (let i = 0; i < hullCount; i += 1) {
    if (!untouched[i] || untouched[(i - 1 + hullCount) % hullCount]) continue;
    let len = 0;
    while (len < hullCount && untouched[(i + len) % hullCount]) len += 1;
    if (len > bestLen) { bestLen = len; bestStart = i; }
  }
  // Need >= 4 untouched vertices so after trimming 1 at each transition end, >= 2 remain on the ungrown side.
  if (bestStart < 0 || bestLen < 4 || bestLen >= hullCount - 1) return null;

  const keptLen = bestLen - 2;
  const keptCcwIdx = Array.from({ length: keptLen }, (_, k) => (bestStart + 1 + k) % hullCount);
  const replacedLen = hullCount - keptLen;
  const replacedCcwIdx = Array.from({ length: replacedLen }, (_, k) => (bestStart + 1 + keptLen + k) % hullCount);

  const uStart = keptCcwIdx[0]; // B: where grown arc rejoins keptArc
  const uEnd = keptCcwIdx[keptLen - 1]; // A: where grown arc leaves keptArc
  const A = ccwHull[uEnd], B = ccwHull[uStart];
  const aPrev = ccwHull[(uEnd - 1 + hullCount) % hullCount], aNext = ccwHull[(uEnd + 1) % hullCount];
  const bPrev = ccwHull[(uStart - 1 + hullCount) % hullCount], bNext = ccwHull[(uStart + 1) % hullCount];

  let fullOuter = buildCleanOuterPolygon(ccwHull, grown);
  if (polygonSignedArea(fullOuter) < 0) fullOuter = fullOuter.slice().reverse();
  const nOut = fullOuter.length;

  const isVisibleBridge = (hIdx: number, hPrev: Point, hPt: Point, hNext: Point, oIdx: number): boolean => {
    const oPt = fullOuter[oIdx];
    const oPrev = fullOuter[(oIdx - 1 + nOut) % nOut], oNext = fullOuter[(oIdx + 1) % nOut];
    // Bridge must leave `hPt` strictly outside `ccwHull` (i.e. inside CW hole `hNext -> hPt -> hPrev`) and enter `oPt` inside `fullOuter`.
    if (!locallyInsideCorner(hNext, hPt, hPrev, oPt)) return false;
    if (!locallyInsideCorner(oPrev, oPt, oNext, hPt)) return false;
    for (let i = 0; i < nOut; i += 1) {
      const next = (i + 1) % nOut;
      if (i === oIdx || next === oIdx) continue;
      if (segmentsIntersectOrTouch(hPt, oPt, fullOuter[i], fullOuter[next])) return false;
    }
    for (let i = 0; i < hullCount; i += 1) {
      const next = (i + 1) % hullCount;
      if (i === hIdx || next === hIdx) continue;
      if (segmentsIntersectOrTouch(hPt, oPt, ccwHull[i], ccwHull[next])) return false;
    }
    return true;
  };

  const pickNearestVisible = (hIdx: number, hPrev: Point, hPt: Point, hNext: Point): number => {
    const order = Array.from({ length: nOut }, (_, i) => i)
      .sort((a, b) => Math.hypot(fullOuter[a][0] - hPt[0], fullOuter[a][1] - hPt[1]) - Math.hypot(fullOuter[b][0] - hPt[0], fullOuter[b][1] - hPt[1]));
    for (const oIdx of order) if (isVisibleBridge(hIdx, hPrev, hPt, hNext, oIdx)) return oIdx;
    return -1;
  };

  const pA = pickNearestVisible(uEnd, aPrev, A, aNext);
  const pB = pickNearestVisible(uStart, bPrev, B, bNext);
  if (pA < 0 || pB < 0 || pA === pB) return null;

  // Walk CCW along `fullOuter` from `pA` to `pB`: this arc encloses the grown side (`replacedArc`)!
  const outerArc: Point[] = [];
  for (let i = pA; ; i = (i + 1) % nOut) {
    outerArc.push(fullOuter[i]);
    if (i === pB) break;
    if (outerArc.length > nOut) return null;
  }
  if (outerArc.length >= nOut) return null;

  // Combined new outer hull (CCW): `[...keptArc, ...outerArc]`.
  const keptPts: Point[] = keptCcwIdx.map((k) => ccwHull[k]);
  const newHullCcw: Point[] = [...keptPts, ...outerArc];
  if (polygonSignedArea(newHullCcw) <= 1 || countPolygonSelfIntersections(newHullCcw) > 0) return null;

  // Verify every replaced vertex and >= 99.8% of grown pixels lie inside `newHullCcw`.
  for (const k of replacedCcwIdx) {
    if (!insidePolygon(ccwHull[k], newHullCcw)) return null;
  }
  let missed = 0;
  const maxMissed = Math.floor(grown.length * 0.002);
  for (const g of grown) {
    if (!insidePolygon(g, newHullCcw) && distToPolygonBoundary(g, newHullCcw) > 0.5) {
      missed += 1;
      if (missed > maxMissed) return null;
    }
  }

  // Pocket simple polygon (CCW): `A -> outerArc -> B -> reverse(replacedArc)`!
  const pocketPts: Point[] = [A, ...outerArc, B, ...replacedCcwIdx.slice().reverse().map((k) => ccwHull[k])];
  if (polygonSignedArea(pocketPts) <= 1 || countPolygonSelfIntersections(pocketPts) > 0) return null;

  // Build final vertex list: hull vertices first (matching `oldAreaSign`), then remaining interior old vertices!
  const keptOldSet = new Set(keptCcwIdx.map((k) => ccwOrder[k]));
  const nearestOldHull = (pt: Point): number => {
    let best = Infinity, at = 0;
    for (let i = 0; i < hullCount; i += 1) {
      const d = Math.hypot(pt[0] - hull[i][0], pt[1] - hull[i][1]);
      if (d < best) { best = d; at = i; }
    }
    return at;
  };

  const hullEntriesCcw: Ring['vertices'] = [
    ...keptCcwIdx.map((k) => ({ from: ccwOrder[k], at: null as Point | null })),
    ...outerArc.map((pt) => ({ from: nearestOldHull(pt), at: pt })),
  ];
  const vertices: Ring['vertices'] = oldAreaSign > 0 ? hullEntriesCcw : hullEntriesCcw.slice().reverse();
  const hullLength = vertices.length;
  const newIndex = new Array<number>(count);
  vertices.forEach((v, idx) => { if (!v.at) newIndex[v.from] = idx; });
  for (let i = 0; i < count; i += 1) {
    if (!keptOldSet.has(i)) {
      newIndex[i] = vertices.length;
      vertices.push({ from: i, at: null });
    }
  }

  // Map each `outerArc[j]` to its vertex index in `vertices`.
  const outerArcVids = outerArc.map((_, j) => {
    const ccwPos = keptLen + j;
    return oldAreaSign > 0 ? ccwPos : hullLength - 1 - ccwPos;
  });
  const pocketVids: number[] = [
    newIndex[ccwOrder[uEnd]],
    ...outerArcVids,
    newIndex[ccwOrder[uStart]],
    ...replacedCcwIdx.slice().reverse().map((k) => newIndex[ccwOrder[k]]),
  ];
  const allPts: Point[] = vertices.map(({ from, at }) => at ?? pixels[from]);
  const edgeKey = (u: number, v: number) => (u < v ? `${u}-${v}` : `${v}-${u}`);
  const constrained = new Set<string>();
  for (let i = 0; i < pocketVids.length; i += 1) constrained.add(edgeKey(pocketVids[i], pocketVids[(i + 1) % pocketVids.length]));

  const pocketSeq = pocketPts.map((pt, i) => ({ pt, vid: pocketVids[i] }));
  const pocketTris = triangulateCyclicLoopAndRefine(pocketSeq, allPts, constrained, origTriSign);
  if (!pocketTris) return null;

  assignConnectedFrom(vertices, hullLength, newIndex, hullCount, allPts, pocketTris);
  const triangles = mesh.triangles.map((index) => newIndex[index]);
  triangles.push(...pocketTris);
  return { vertices, hullLength, triangles };
}

/** Universal clean contour + Constrained Delaunay annulus ring builder (guarantees 0 self-intersections and 0 flipped triangles). */
function cleanContourRing(
  mesh: SkelMesh,
  hull: readonly Point[],
  pixels: readonly Point[],
  grown: readonly Point[],
  origTriSign: 1 | -1,
): Ring | null {
  const count = pixels.length, hullCount = hull.length;
  const oldAreaSign: 1 | -1 = polygonSignedArea(hull) >= 0 ? 1 : -1;
  let outerPoly = buildCleanOuterPolygon(hull, grown);
  // Orient outerPoly to match original hull winding convention.
  if ((polygonSignedArea(outerPoly) >= 0 ? 1 : -1) !== oldAreaSign) {
    outerPoly = outerPoly.slice().reverse();
  }
  const hullLength = outerPoly.length;
  const nearestOldHull = (pt: Point): number => {
    let best = Infinity, at = 0;
    for (let i = 0; i < hullCount; i += 1) {
      const d = Math.hypot(pt[0] - hull[i][0], pt[1] - hull[i][1]);
      if (d < best) { best = d; at = i; }
    }
    return at;
  };

  // New vertex layout: `[0 .. hullLength-1]` = new outer hull; `[hullLength .. hullLength+count-1]` = all old vertices.
  const vertices: Ring['vertices'] = outerPoly.map((at) => ({ from: nearestOldHull(at), at }));
  const newIndex = new Array<number>(count);
  for (let i = 0; i < count; i += 1) {
    newIndex[i] = vertices.length;
    vertices.push({ from: i, at: null });
  }
  const allPts: Point[] = vertices.map(({ from, at }) => at ?? pixels[from]);
  const outerVids = Array.from({ length: hullLength }, (_, i) => i);
  const innerVids = Array.from({ length: hullCount }, (_, i) => newIndex[i]);

  let annulusTris = triangulateAnnulus(outerPoly, outerVids, hull, innerVids, allPts, origTriSign);
  if (!annulusTris) {
    // Fallback to strictly convex outer polygon if raster contour triggered any extreme numerical edge case.
    outerPoly = bufferedConvexHull([...hull, ...grown], RING_MARGIN + 2.5);
    if ((polygonSignedArea(outerPoly) >= 0 ? 1 : -1) !== oldAreaSign) outerPoly.reverse();
    const fbHullLen = outerPoly.length;
    const fbVerts: Ring['vertices'] = outerPoly.map((at) => ({ from: nearestOldHull(at), at }));
    const fbNewIdx = new Array<number>(count);
    for (let i = 0; i < count; i += 1) { fbNewIdx[i] = fbVerts.length; fbVerts.push({ from: i, at: null }); }
    const fbAllPts: Point[] = fbVerts.map(({ from, at }) => at ?? pixels[from]);
    const fbOuterVids = Array.from({ length: fbHullLen }, (_, i) => i);
    const fbInnerVids = Array.from({ length: hullCount }, (_, i) => fbNewIdx[i]);
    annulusTris = triangulateAnnulus(outerPoly, fbOuterVids, hull, fbInnerVids, fbAllPts, origTriSign);
    if (!annulusTris) return null;
    // Assign each outer vertex `from` to its nearest connected `oldHull` triangle neighbor.
    assignConnectedFrom(fbVerts, fbHullLen, fbNewIdx, hullCount, fbAllPts, annulusTris);
    const triangles = mesh.triangles.map((index) => fbNewIdx[index]);
    triangles.push(...annulusTris);
    return { vertices: fbVerts, hullLength: fbHullLen, triangles };
  }

  assignConnectedFrom(vertices, hullLength, newIndex, hullCount, allPts, annulusTris);
  const triangles = mesh.triangles.map((index) => newIndex[index]);
  triangles.push(...annulusTris);
  return { vertices, hullLength, triangles };
}

/** Updates each outer vertex's `from` to its nearest directly connected `oldHull` neighbor in the annulus triangulation
 * (falling back to 2-hop connected `oldHull` neighbors for sharp outer corner ears so adjacent outer vertices never shear). */
function assignConnectedFrom(
  vertices: Ring['vertices'],
  hullLength: number,
  newIndex: readonly number[],
  hullCount: number,
  allPts: readonly Point[],
  annulusTris: readonly number[],
): void {
  const oldHullByNewIdx = new Map<number, number>();
  for (let i = 0; i < hullCount; i += 1) oldHullByNewIdx.set(newIndex[i], i);
  const bestDist = new Float64Array(hullLength).fill(Infinity);
  const bestOld = new Int32Array(hullLength).fill(-1);
  const outerAdj: Array<Set<number>> = Array.from({ length: hullLength }, () => new Set<number>());
  for (let i = 0; i + 2 < annulusTris.length; i += 3) {
    const tri = [annulusTris[i], annulusTris[i + 1], annulusTris[i + 2]];
    for (const v of tri) {
      if (v >= hullLength) continue;
      for (const nb of tri) {
        if (nb !== v && nb < hullLength) outerAdj[v].add(nb);
        const oldIdx = oldHullByNewIdx.get(nb);
        if (oldIdx === undefined) continue;
        const d = Math.hypot(allPts[v][0] - allPts[nb][0], allPts[v][1] - allPts[nb][1]);
        if (d < bestDist[v]) { bestDist[v] = d; bestOld[v] = oldIdx; }
      }
    }
  }
  for (let v = 0; v < hullLength; v += 1) {
    if (bestOld[v] >= 0) vertices[v].from = bestOld[v];
  }
  // Resolve any outer corner ear vertices with 0 direct `oldHull` neighbors from their adjacent outer vertices' `from`.
  for (let pass = 0; pass < 3; pass += 1) {
    let unresolved = 0;
    for (let v = 0; v < hullLength; v += 1) {
      if (bestOld[v] >= 0) continue;
      let dBest = Infinity, pick = -1;
      for (const nb of outerAdj[v]) {
        if (bestOld[nb] < 0) continue;
        const oldIdx = bestOld[nb];
        const ptOld = allPts[newIndex[oldIdx]];
        const d = Math.hypot(allPts[v][0] - ptOld[0], allPts[v][1] - ptOld[1]);
        if (d < dBest) { dBest = d; pick = oldIdx; }
      }
      if (pick >= 0) { bestOld[v] = pick; vertices[v].from = pick; }
      else unresolved += 1;
    }
    if (!unresolved) break;
  }
}

function ringOf(mesh: SkelMesh, original: { width: number; height: number }, grown: Point[]): Ring | null {
  const count = mesh.uvs.length / 2, hullCount = mesh.hullLength;
  const pixels = Array.from({ length: count }, (_, i): Point => [mesh.uvs[i * 2] * original.width, mesh.uvs[i * 2 + 1] * original.height]);
  const hull = pixels.slice(0, hullCount);
  const reach = reachOf(hull, grown);
  if (reach.every((distance) => distance === 0)) return null;
  const oldAreaSign: 1 | -1 = polygonSignedArea(hull) >= 0 ? 1 : -1;
  const origTriSign = majorityTriangleSign(mesh.triangles, pixels, oldAreaSign);

  // Use the fast-path local offset ONLY when it is 100% simple, tight, pinch-free, and 0-flipped-triangle.
  const naive = tryNaiveOffsetRing(mesh, hull, pixels, grown, reach, origTriSign);
  if (naive) return naive;

  // For one-sided growth on concave meshes, keep the untouched side of `oldHull` directly in the hull.
  const partial = tryPartialArcRing(mesh, hull, pixels, grown, reach, origTriSign);
  if (partial) return partial;

  // Otherwise build a clean, guaranteed non-self-intersecting contour + Constrained Delaunay annulus!
  const clean = cleanContourRing(mesh, hull, pixels, grown, origTriSign);
  if (clean) return clean;
  return null;
}

/** Detects a single-chain multi-bone driver (>= 2 bones, excluding pure 2-bone IK joints and multi-branch capes) for `mesh`. */
function meshWeightChain(doc: SkelDoc, mesh: SkelMesh, world: readonly BoneWorld[]): number[] | null {
  const extracted = extractMeshBoneChain(doc, mesh, world);
  if (!extracted || extracted.bones.length < 2 || extracted.weightShare < MIN_CHAIN_WEIGHT_SHARE) return null;
  if (extracted.bones.length === 2 && doc.ik.length > 0) {
    const ikBones = new Set(doc.ik.flatMap((ik) => ik.bones));
    if (extracted.bones.every((bone) => ikBones.has(bone))) return null;
  }
  return extracted.bones;
}

/**
 * Detects a multi-branch hub-and-spoke mesh (such as a bearded/ornamented head `tou` / `dz_huzi` with a main
 * root bone and >= 2 secondary hair/beard/crown/tassel child branches). On such meshes, copying a local
 * high-swing secondary tip bone onto far outer ring vertices causes severe setup/animation tearing; binding
 * outer ring vertices cleanly to the hub bone keeps original internal sub-bone motion intact while preventing
 * lever-arm explosions.
 */
export function meshWeightHub(
  doc: SkelDoc,
  mesh: SkelMesh,
  slotBone: number,
  world: readonly BoneWorld[],
): number | null {
  if (!mesh.vertices.weighted || !mesh.vertices.perVertex.length) return null;
  if (slotBone < 0 || slotBone >= doc.bones.length) return null;
  if (meshWeightChain(doc, mesh, world)) return null;

  const weightByBone = new Map<number, number>();
  let totalWeight = 0;
  for (const list of mesh.vertices.perVertex) {
    for (const [bone, , , weight] of list) {
      if (bone < 0 || bone >= doc.bones.length || weight <= 1e-4) continue;
      weightByBone.set(bone, (weightByBone.get(bone) ?? 0) + weight);
      totalWeight += weight;
    }
  }
  const boneIds = [...weightByBone.keys()];
  if (boneIds.length < 3 || totalWeight <= 0) return null;

  const hubWeight = weightByBone.get(slotBone) ?? 0;
  if (hubWeight / totalWeight < MIN_HUB_WEIGHT_SHARE) return null;
  const hubW = world[slotBone];
  if (!hubW || Math.abs(hubW.a * hubW.d - hubW.b * hubW.c) <= 1e-4) return null;

  const isDescendantOf = (bone: number, anc: number): boolean => {
    for (let at = bone, g = 0; at >= 0 && g <= doc.bones.length; at = doc.bones[at]?.parent ?? -1, g += 1) {
      if (at === anc) return true;
    }
    return false;
  };
  if (!boneIds.every((bone) => isDescendantOf(bone, slotBone))) return null;

  // Partition all non-hub weighted bones by which direct child of `slotBone` they descend from.
  const branches = new Set<number>();
  for (const bone of boneIds) {
    if (bone === slotBone) continue;
    let cur = bone;
    let guard = 0;
    while (cur >= 0 && doc.bones[cur].parent !== slotBone && guard <= doc.bones.length) {
      cur = doc.bones[cur].parent;
      guard += 1;
    }
    if (cur >= 0 && doc.bones[cur].parent === slotBone) branches.add(cur);
  }
  if (branches.size < 2) return null;

  // Exclude meshes where a child branch is a major body trunk (carries IK bones or >= 12 unweighted external descendants).
  const boneChildren: number[][] = Array.from({ length: doc.bones.length }, () => []);
  for (let i = 0; i < doc.bones.length; i += 1) {
    const p = doc.bones[i].parent;
    if (p >= 0 && p < doc.bones.length) boneChildren[p].push(i);
  }
  const ikBones = new Set(doc.ik.flatMap((ik) => [...ik.bones, ik.target]));
  const weightedSet = new Set(boneIds);
  for (const branchRoot of branches) {
    let externalCount = 0;
    const stack = [branchRoot];
    while (stack.length) {
      const b = stack.pop()!;
      if (ikBones.has(b)) return null;
      if (!weightedSet.has(b)) {
        externalCount += 1;
        if (externalCount > MAX_HUB_BRANCH_EXTERNAL_DESCENDANTS) return null;
      }
      for (const child of boneChildren[b]) stack.push(child);
    }
  }
  return slotBone;
}

/** Projects world points onto a multi-bone chain polyline (+ tip ray) and returns smooth 1–2 bone skin weights with exact `toBoneLocal` coordinates. */
function makeChainProjector(doc: SkelDoc, chain: readonly number[], world: readonly BoneWorld[], worldPoints: readonly Point[]) {
  const count = chain.length;
  const pts: Point[] = chain.map((bone) => [world[bone].worldX, world[bone].worldY]);
  const tipBone = chain[count - 1];
  const tipW = world[tipBone];
  const boneLen = doc.bones[tipBone].length;
  let tx = 0, ty = 0;
  if (boneLen > 1e-3) {
    tx = tipW.a * boneLen;
    ty = tipW.c * boneLen;
  }
  if (Math.hypot(tx, ty) <= 1e-4) {
    tx = pts[count - 1][0] - pts[count - 2][0];
    ty = pts[count - 1][1] - pts[count - 2][1];
  }
  if (Math.hypot(tx, ty) <= 1e-4 && worldPoints.length > 0) {
    for (const [wx, wy] of worldPoints) { tx += wx - pts[count - 1][0]; ty += wy - pts[count - 1][1]; }
  }
  const tLen = Math.hypot(tx, ty);
  const uTip: Point = tLen > 1e-5 ? [tx / tLen, ty / tLen] : [1, 0];

  return (wx: number, wy: number): Array<[number, number, number, number]> => {
    let bestDist2 = Infinity;
    let bestS = 0;
    for (let i = 0; i + 1 < count; i += 1) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
      const dx = bx - ax, dy = by - ay, d2 = dx * dx + dy * dy;
      const t = d2 > 1e-8 ? Math.max(0, Math.min(1, ((wx - ax) * dx + (wy - ay) * dy) / d2)) : 0;
      const px = ax + t * dx, py = ay + t * dy;
      const dist2 = (wx - px) * (wx - px) + (wy - py) * (wy - py);
      if (dist2 < bestDist2) { bestDist2 = dist2; bestS = i + t; }
    }
    const tTip = Math.max(0, (wx - pts[count - 1][0]) * uTip[0] + (wy - pts[count - 1][1]) * uTip[1]);
    const rx = pts[count - 1][0] + tTip * uTip[0], ry = pts[count - 1][1] + tTip * uTip[1];
    const tipDist2 = (wx - rx) * (wx - rx) + (wy - ry) * (wy - ry);
    if (tipDist2 < bestDist2) { bestDist2 = tipDist2; bestS = count - 1; }

    if (bestS <= 1e-4) {
      const bone = chain[0];
      return [[bone, ...toBoneLocal(world[bone], wx, wy), 1]];
    }
    if (bestS >= count - 1 - 1e-4) {
      const bone = chain[count - 1];
      return [[bone, ...toBoneLocal(world[bone], wx, wy), 1]];
    }
    const seg = Math.floor(bestS);
    const frac = bestS - seg;
    const w1 = frac * frac * (3 - 2 * frac);
    if (w1 <= 1e-3) {
      const bone = chain[seg];
      return [[bone, ...toBoneLocal(world[bone], wx, wy), 1]];
    }
    if (w1 >= 1 - 1e-3) {
      const bone = chain[seg + 1];
      return [[bone, ...toBoneLocal(world[bone], wx, wy), 1]];
    }
    const b0 = chain[seg], b1 = chain[seg + 1];
    return [
      [b0, ...toBoneLocal(world[b0], wx, wy), 1 - w1],
      [b1, ...toBoneLocal(world[b1], wx, wy), w1],
    ];
  };
}

/** Least-squares 2D affine fit `pixel -> world`, plus max residual and world-units-per-pixel scale. */
function fitAffineMap(
  from: readonly Point[],
  to: readonly Point[],
): { map: (x: number, y: number) => Point; maxErr: number; scale: number } | null {
  const n = from.length;
  if (n < 3) return null;
  let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0;
  let swx = 0, swy = 0, sxwx = 0, sywx = 0, sxwy = 0, sywy = 0;
  for (let i = 0; i < n; i += 1) {
    const [x, y] = from[i], [wx, wy] = to[i];
    sx += x; sy += y; sxx += x * x; sxy += x * y; syy += y * y;
    swx += wx; swy += wy; sxwx += x * wx; sywx += y * wx; sxwy += x * wy; sywy += y * wy;
  }
  const mx = sx / n, my = sy / n, mwx = swx / n, mwy = swy / n;
  const cxx = sxx / n - mx * mx, cxy = sxy / n - mx * my, cyy = syy / n - my * my;
  const det = cxx * cyy - cxy * cxy;
  if (!(Math.abs(det) > 1e-9 * (cxx + cyy) * (cxx + cyy))) return null;
  const a = ((sxwx / n - mx * mwx) * cyy - (sywx / n - my * mwx) * cxy) / det;
  const b = ((sywx / n - my * mwx) * cxx - (sxwx / n - mx * mwx) * cxy) / det;
  const c = ((sxwy / n - mx * mwy) * cyy - (sywy / n - my * mwy) * cxy) / det;
  const d = ((sywy / n - my * mwy) * cxx - (sxwy / n - mx * mwy) * cxy) / det;
  const scale = Math.sqrt(Math.abs(a * d - b * c));
  if (!(scale > 1e-6)) return null;
  const map = (x: number, y: number): Point => [mwx + a * (x - mx) + b * (y - my), mwy + c * (x - mx) + d * (y - my)];
  let maxErr = 0;
  for (let i = 0; i < n; i += 1) {
    const [ex, ey] = map(from[i][0], from[i][1]);
    const err = Math.hypot(ex - to[i][0], ey - to[i][1]);
    if (err > maxErr) maxErr = err;
  }
  return { map, maxErr, scale };
}

/**
 * Puts a deform frame's offsets into the new vertex order.
 * - Original vertices (`!at`) always keep their exact original deform offsets.
 * - New chain-weighted or hub-weighted ring vertices (`at && newCounts`) get zero deform offsets matching their exact new weight count.
 * - Regular ring vertices copy the neighbour they stand in front of.
 */
function remapFrame(
  frame: SkelDeformFrame,
  counts: number[],
  vertices: Ring['vertices'],
  newCounts: number[] | null = null,
): SkelDeformFrame {
  if (!frame.values.length) return frame;
  const starts: number[] = []; let total = 0;
  for (const count of counts) { starts.push(total); total += count * 2; }
  const full = new Array<number>(total).fill(0);
  frame.values.forEach((value, index) => { full[frame.start + index] = value; });
  const moved = vertices.flatMap(({ from, at }, index) => (
    at && newCounts
      ? new Array<number>(newCounts[index] * 2).fill(0)
      : full.slice(starts[from], starts[from] + counts[from] * 2)
  ));
  let start = 0, end = moved.length;
  while (start < end && moved[start] === 0) start += 1;
  while (end > start && moved[end - 1] === 0) end -= 1;
  return end > start ? { ...frame, start, values: moved.slice(start, end) } : { ...frame, start: 0, values: [] };
}

/** `world` and `offsets` are the pose the new vertices are placed in: its bones and the mesh's deform offsets then. */
function applyRing(
  doc: SkelDoc,
  use: PartUse,
  mesh: SkelMesh,
  original: { width: number; height: number },
  ring: Ring,
  setupWorld: BoneWorld[],
  poseWorld: BoneWorld[],
  offsets: number[] | null,
): void {
  const slotBone = doc.slots[use.slot].bone, count = mesh.uvs.length / 2;
  const pixels = Array.from({ length: count }, (_, i): Point => [mesh.uvs[i * 2] * original.width, mesh.uvs[i * 2 + 1] * original.height]);
  const old = mesh.vertices;
  const counts = old.weighted ? old.perVertex.map((list) => list.length) : pixels.map(() => 1);
  const starts: number[] = []; counts.reduce((sum, value) => { starts.push(sum); return sum + value * 2; }, 0);

  const chain = old.weighted ? meshWeightChain(doc, mesh, poseWorld) : null;
  const hubBone = old.weighted && !chain ? meshWeightHub(doc, mesh, slotBone, setupWorld) : null;

  // On multi-branch hub meshes (e.g. heads with beard/hair sub-bones), evaluate in Setup Pose using exact affine
  // image-plane mapping when flat in setup, so animated beard/hair bone rotations never warp outer ring placement.
  const useSetupSpace = hubBone !== null;
  const activeWorld = useSetupSpace ? setupWorld : poseWorld;
  const activeOffsets = useSetupSpace ? null : offsets;
  const worldPoints = meshWorldPoints(mesh, slotBone, activeWorld, activeOffsets);
  const setupAffine = fitAffineMap(pixels, worldPoints);
  const place = (useSetupSpace || (activeWorld === setupWorld && !activeOffsets))
    && setupAffine
    && setupAffine.maxErr <= (useSetupSpace ? 1.5 : 0.5) * setupAffine.scale
    ? setupAffine.map
    : smoothMap(pixels, worldPoints);

  const local = (bone: number, from: number, entry: number, wx: number, wy: number): [number, number] => {
    const [x, y] = toBoneLocal(activeWorld[bone], wx, wy), at = starts[from] + entry * 2;
    return [x - (activeOffsets?.[at] ?? 0), y - (activeOffsets?.[at + 1] ?? 0)];
  };

  let zeroDeformNewCounts: number[] | null = null;
  if (old.weighted) {
    const projectChain = chain ? makeChainProjector(doc, chain, activeWorld, worldPoints) : null;
    const perVertex = ring.vertices.map(({ from, at }) => {
      if (!at) return old.perVertex[from];
      const [wx, wy] = place(...at);
      if (projectChain) return projectChain(wx, wy);
      if (hubBone !== null) return [[hubBone, ...toBoneLocal(activeWorld[hubBone], wx, wy), 1] as [number, number, number, number]];
      return old.perVertex[from].map(([bone, , , weight], entry) => [bone, ...local(bone, from, entry, wx, wy), weight] as [number, number, number, number]);
    });
    mesh.vertices = { weighted: true, perVertex };
    if (projectChain || hubBone !== null) zeroDeformNewCounts = perVertex.map((list) => list.length);
  } else {
    mesh.vertices = { weighted: false, xy: ring.vertices.flatMap(({ from, at }) => (at ? local(slotBone, from, 0, ...place(...at)) : [old.xy[from * 2], old.xy[from * 2 + 1]])) };
  }
  mesh.uvs = ring.vertices.flatMap(({ from, at }) => { const [x, y] = at ?? pixels[from]; return [x / original.width, y / original.height]; });
  mesh.triangles = ring.triangles; mesh.hullLength = ring.hullLength;
  if (mesh.nonessential) {
    const newIndex = new Map(ring.vertices.flatMap(({ from, at }, index) => (at ? [] : [[from, index] as const])));
    const pairs = new Map<string, [number, number]>();
    const addEdge = (a: number, b: number) => pairs.set(a < b ? `${a}-${b}` : `${b}-${a}`, [a * 2, b * 2]);
    for (let i = 0; i < ring.hullLength; i += 1) addEdge(i, (i + 1) % ring.hullLength);
    for (let i = 0; i + 1 < mesh.nonessential.edges.length; i += 2) addEdge(newIndex.get(mesh.nonessential.edges[i] / 2)!, newIndex.get(mesh.nonessential.edges[i + 1] / 2)!);
    mesh.nonessential.edges = [...pairs.values()].flat();
  }
  const key = entryOf(doc, use).key;
  for (const animation of doc.animations) for (const deform of animation.deform) if (deform.skin === use.skin) for (const slot of deform.slots) if (slot.slot === use.slot) for (const attachment of slot.attachments) {
    if (attachment.key === key) attachment.frames = attachment.frames.map((frame) => remapFrame(frame, counts, ring.vertices, zeroDeformNewCounts));
  }
}

/**
 * Changes every attachment of `doc` that shows this part so it can show the wider picture; `idle` is the pose the
 * pose image was drawn in (attachments it does not show go by the setup pose). Returns the box
 * the atlas picture needs, in the original picture's pixels: `widened.placement`, or larger where a new
 * vertex stands outside it (the picture is transparent there).
 */
export function widenInPlace(
  doc: SkelDoc,
  regionName: string,
  original: RgbaImage,
  widened: WidenedPart,
  idle: PoseBones | null = null,
  options?: PoseDeformEvalOptions,
): PartPlacement {
  void firstDeform;
  decoupleLinkedMeshes(doc, regionName);
  const uses = partUses(doc, regionName);
  if (!uses.length) throw new Error('RESKIN_WIDEN_UNSUPPORTED');
  const setup = setupWorldTransforms(doc), grown = grownPixels(original, widened);
  const resolvedDeforms = idle ? resolvePoseDeforms(doc, idle, options) : null;
  const effectiveOpts: PoseDeformEvalOptions | undefined = resolvedDeforms
    ? { ...options, deforms: resolvedDeforms }
    : options;
  const meshes = uses.flatMap((use) => { const { attachment } = entryOf(doc, use); return attachment.type === 'mesh' ? [{ use, mesh: attachment, ring: ringOf(attachment, original, grown) }] : []; });
  let left = Math.min(0, widened.placement.offsetX), top = Math.min(0, widened.placement.offsetY);
  let right = Math.max(original.width, widened.placement.offsetX + widened.placement.width), bottom = Math.max(original.height, widened.placement.offsetY + widened.placement.height);
  for (const { ring } of meshes) for (const { at } of ring?.vertices ?? []) if (at) { left = Math.min(left, at[0]); top = Math.min(top, at[1]); right = Math.max(right, at[0]); bottom = Math.max(bottom, at[1]); }
  const canvas: PartPlacement = { offsetX: Math.floor(left), offsetY: Math.floor(top), width: Math.ceil(right) - Math.floor(left), height: Math.ceil(bottom) - Math.floor(top) };
  const maxPixelPad = Math.max(0, -canvas.offsetX, -canvas.offsetY, canvas.offsetX + canvas.width - original.width, canvas.offsetY + canvas.height - original.height);
  for (const { use, mesh, ring } of meshes) {
    const key = entryOf(doc, use).key;
    const shown = idle?.active.some((entry) => entry.slot === use.slot && (entry.attachment === attachmentName(doc, key, mesh) || entry.attachment === refString(doc, key)));
    const poseWorld = shown ? idle!.bones : setup;
    if (ring) {
      const deformOffsets = shown ? poseAttachmentDeform(doc, idle!, use.skin, use.slot, key, effectiveOpts) : null;
      applyRing(doc, use, mesh, original, ring, setup, poseWorld, deformOffsets);
    }
    mesh.uvs = mesh.uvs.map((value, index) => (index % 2 ? (value * original.height - canvas.offsetY) / canvas.height : (value * original.width - canvas.offsetX) / canvas.width));
    if (mesh.nonessential) { mesh.nonessential.width *= canvas.width / original.width; mesh.nonessential.height *= canvas.height / original.height; }
    if (maxPixelPad > 0) expandEnclosingClippingMasks(doc, use.slot, maxPixelPad * 1.15, poseWorld);
  }
  for (const use of uses) {
    const { attachment } = entryOf(doc, use);
    if (attachment.type === 'region') {
      resizeRegionAttachment(attachment, original, canvas);
      if (maxPixelPad > 0) expandEnclosingClippingMasks(doc, use.slot, maxPixelPad * 1.15, setup);
    }
  }
  return canvas;
}
