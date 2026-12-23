// Draws a template's idle pose in Node, the way the page captures it (1024², 48 px padding, y down):
// pixi-spine 3.8 works out the pose, a small software rasterizer paints the part pictures. Gives the
// same PoseFrame the browser capture does, so the widening maths can be tested on every template.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { codeRoot, makeImage } from './reskin-test-lib.mjs';

globalThis.self ??= globalThis; globalThis.window ??= globalThis;
const quiet = console.error; console.error = (...args) => { if (!String(args[0]).includes('3.8.75 is deprecated')) quiet(...args); };
const npm = (...parts) => pathToFileURL(path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules', ...parts)).href;
export const spine = await import(npm('@pixi-spine', 'runtime-3.8', 'lib', 'index.mjs'));
export const spineBase = await import(npm('@pixi-spine', 'base', 'lib', 'index.mjs'));
const loader = {
  newRegionAttachment: (_s, name, p) => Object.assign(new spine.RegionAttachment(name), { path: p }),
  newMeshAttachment: (_s, name, p) => Object.assign(new spine.MeshAttachment(name), { path: p }),
  newBoundingBoxAttachment: (_s, name) => new spine.BoundingBoxAttachment(name),
  newPathAttachment: (_s, name) => new spine.PathAttachment(name),
  newPointAttachment: (_s, name) => new spine.PointAttachment(name),
  newClippingAttachment: (_s, name) => new spine.ClippingAttachment(name),
};
export const skeletonDataOf = (bytes) => new spine.SkeletonBinary(loader).readSkeletonData(bytes);

/** World triangles of one visible attachment: positions and picture coordinates (0–1 over the whole original picture). */
function geometryOf(slot) {
  const attachment = slot.getAttachment();
  if (attachment instanceof spine.MeshAttachment) {
    const points = new Float32Array(attachment.worldVerticesLength);
    attachment.computeWorldVertices(slot, 0, attachment.worldVerticesLength, points, 0, 2);
    return { points, uvs: attachment.regionUVs, triangles: attachment.triangles };
  }
  const m = slot.bone.matrix, r = attachment.rotation * Math.PI / 180, points = [], uvs = [];
  for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
    const lx = (u - 0.5) * attachment.width * attachment.scaleX, ly = (0.5 - v) * attachment.height * attachment.scaleY;
    const x = attachment.x + lx * Math.cos(r) - ly * Math.sin(r), y = attachment.y + lx * Math.sin(r) + ly * Math.cos(r);
    points.push(m.a * x + m.c * y + m.tx, m.b * x + m.d * y + m.ty); uvs.push(u, v);
  }
  return { points, uvs, triangles: [0, 1, 2, 0, 2, 3] };
}

function paint(guide, slotAt, slotIndex, geometry, texture, toImage, alpha) {
  const { points, uvs, triangles } = geometry, size = guide.width;
  // One pixel is painted once per attachment even where its triangles overlap.
  const done = new Uint8Array(size * size);
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => toImage(points[triangles[i + k] * 2], points[triangles[i + k] * 2 + 1]));
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(area) < 1e-9) continue;
    const uv = [0, 1, 2].map((k) => [uvs[triangles[i + k] * 2] * texture.width, uvs[triangles[i + k] * 2 + 1] * texture.height]);
    for (let y = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))); y <= Math.min(size - 1, Math.ceil(Math.max(a[1], b[1], c[1]))); y += 1) for (let x = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))); x <= Math.min(size - 1, Math.ceil(Math.max(a[0], b[0], c[0]))); x += 1) {
      const at = y * size + x;
      if (done[at]) continue;
      const px = x + 0.5, py = y + 0.5;
      const wa = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area, wb = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area, wc = 1 - wa - wb;
      if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue;
      const u = Math.max(0, Math.min(texture.width - 1, Math.floor(wa * uv[0][0] + wb * uv[1][0] + wc * uv[2][0]))), v = Math.max(0, Math.min(texture.height - 1, Math.floor(wa * uv[0][1] + wb * uv[1][1] + wc * uv[2][1])));
      const from = (v * texture.width + u) * 4, source = texture.rgba[from + 3] * alpha / 255;
      if (source <= 0) continue;
      done[at] = 1; slotAt[at] = slotIndex + 1;
      const to = at * 4, under = guide.rgba[to + 3] / 255, out = source + under * (1 - source);
      for (let channel = 0; channel < 3; channel += 1) guide.rgba[to + channel] = Math.round((texture.rgba[from + channel] * source + guide.rgba[to + channel] * under * (1 - source)) / out);
      guide.rgba[to + 3] = Math.round(out * 255);
    }
  }
}

/**
 * The idle pose's first frame. `images` are the part pictures by region name (whatever size the skeleton expects);
 * `view` reuses another frame's picture frame, so two skeletons can be compared pixel by pixel.
 */
export function renderIdle(skelBytes, images, { hiddenSlots = [], view = null, animation = 'idle', time = 0 } = {}) {
  const data = skeletonDataOf(skelBytes), skeleton = new spine.Skeleton(data);
  skeleton.setToSetupPose();
  data.findAnimation(animation).apply(skeleton, 0, time, false, [], 1, 0, 0);
  skeleton.updateWorldTransform();
  const hidden = new Set(hiddenSlots), layers = [], active = [];
  for (const slot of skeleton.drawOrder) {
    const attachment = slot.getAttachment(), index = slot.data.index;
    if (!(attachment instanceof spine.MeshAttachment) && !(attachment instanceof spine.RegionAttachment)) continue;
    const texture = images.get(attachment.path ?? attachment.name);
    if (!texture) continue;
    layers.push({ index, geometry: geometryOf(slot), texture, alpha: slot.color.a * attachment.color.a });
    if (!hidden.has(index)) active.push({ slot: index, attachment: attachment.name });
  }
  let toImageMatrix = view;
  if (!toImageMatrix) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const { geometry: { points } } of layers) for (let i = 0; i < points.length; i += 2) { minX = Math.min(minX, points[i]); maxX = Math.max(maxX, points[i]); minY = Math.min(minY, points[i + 1]); maxY = Math.max(maxY, points[i + 1]); }
    const scale = Math.min(928 / (maxX - minX), 928 / (maxY - minY));
    toImageMatrix = [scale, 0, 0, scale, 512 - (minX + maxX) / 2 * scale, 512 - (minY + maxY) / 2 * scale];
  }
  const toImage = (x, y) => [toImageMatrix[0] * x + toImageMatrix[4], toImageMatrix[3] * y + toImageMatrix[5]];
  const guide = makeImage(1024, 1024), slotAt = new Uint16Array(1024 * 1024);
  for (const layer of layers) if (!hidden.has(layer.index) && layer.alpha > 0) paint(guide, slotAt, layer.index, layer.geometry, layer.texture, toImage, layer.alpha);
  const bones = skeleton.bones.map(({ matrix: m }) => ({ a: m.a, b: m.c, c: m.b, d: m.d, worldX: m.tx, worldY: m.ty }));
  return { guide, slotAt, active, bones, worldToImage: toImageMatrix, animation };
}
