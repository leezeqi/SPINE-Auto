// Lossless reader/writer for Spine 3.8.75 binary skeletons (.skel). The document mirrors the binary
// layout field by field — including data the pixi-spine runtime reads and drops — so that
// writeSkel(readSkel(bytes)) reproduces `bytes` exactly. Field order follows
// @pixi-spine/runtime-3.8 lib/core/SkeletonBinary.mjs, read for read.

/** A string-table reference: 0 = null, n = strings[n - 1]. */
export type StringRef = number;
export type Color8888 = number;

export type SkelBone = {
  name: string | null; parent: number; rotation: number; x: number; y: number; scaleX: number; scaleY: number;
  shearX: number; shearY: number; length: number; transformMode: number; skinRequired: boolean; color: Color8888 | null;
};
export type SkelSlot = { name: string | null; bone: number; color: Color8888; darkColor: Color8888; attachment: StringRef; blendMode: number };
export type SkelIk = { name: string | null; order: number; skinRequired: boolean; bones: number[]; target: number; mix: number; softness: number; bendDirection: number; compress: boolean; stretch: boolean; uniform: boolean };
export type SkelTransform = {
  name: string | null; order: number; skinRequired: boolean; bones: number[]; target: number; local: boolean; relative: boolean;
  offsetRotation: number; offsetX: number; offsetY: number; offsetScaleX: number; offsetScaleY: number; offsetShearY: number;
  rotateMix: number; translateMix: number; scaleMix: number; shearMix: number;
};
export type SkelPathConstraint = {
  name: string | null; order: number; skinRequired: boolean; bones: number[]; target: number; positionMode: number; spacingMode: number; rotateMode: number;
  offsetRotation: number; position: number; spacing: number; rotateMix: number; translateMix: number;
};
/** Weighted vertices: per vertex, its bones as [bone, x, y, weight]. */
export type SkelVertices = { weighted: false; xy: number[] } | { weighted: true; perVertex: Array<Array<[number, number, number, number]>> };
export type SkelRegion = { type: 'region'; name: StringRef; path: StringRef; rotation: number; x: number; y: number; scaleX: number; scaleY: number; width: number; height: number; color: Color8888 };
export type SkelMesh = {
  type: 'mesh'; name: StringRef; path: StringRef; color: Color8888; uvs: number[]; triangles: number[]; vertices: SkelVertices; hullLength: number;
  nonessential: { edges: number[]; width: number; height: number } | null;
};
export type SkelLinkedMesh = { type: 'linkedmesh'; name: StringRef; path: StringRef; color: Color8888; skin: StringRef; parent: StringRef; inheritDeform: boolean; size: [number, number] | null };
export type SkelBoundingBox = { type: 'boundingbox'; name: StringRef; vertexCount: number; vertices: SkelVertices; color: Color8888 | null };
export type SkelPathAttachment = { type: 'path'; name: StringRef; closed: boolean; constantSpeed: boolean; vertexCount: number; vertices: SkelVertices; lengths: number[]; color: Color8888 | null };
export type SkelPoint = { type: 'point'; name: StringRef; rotation: number; x: number; y: number; color: Color8888 | null };
export type SkelClipping = { type: 'clipping'; name: StringRef; endSlot: number; vertexCount: number; vertices: SkelVertices; color: Color8888 | null };
export type SkelAttachment = SkelRegion | SkelMesh | SkelLinkedMesh | SkelBoundingBox | SkelPathAttachment | SkelPoint | SkelClipping;
export type SkelSlotAttachments = { slot: number; entries: Array<{ key: StringRef; attachment: SkelAttachment }> };
/** skins[0] is the default skin when the file has one (as in Spine's own skin indexing). */
export type SkelSkin = { isDefault: boolean; name: StringRef; bones: number[]; ik: number[]; transform: number[]; path: number[]; slots: SkelSlotAttachments[] };

/** Curve after a frame: 0 linear, 1 stepped, 2 bezier (with its four control values). */
export type SkelCurve = { type: number; bezier: [number, number, number, number] | null };
export type SkelFrame = { values: Array<number | boolean | null>; curve: SkelCurve | null };
export type SkelTimeline = { type: number; frames: SkelFrame[] };
export type SkelDeformFrame = { time: number; start: number; values: number[]; curve: SkelCurve | null };
export type SkelDeform = { skin: number; slots: Array<{ slot: number; attachments: Array<{ key: StringRef; frames: SkelDeformFrame[] }> }> };
export type SkelEventKey = { time: number; event: number; int: number; float: number; string: string | null | undefined; volume: number | null; balance: number | null };
export type SkelAnimation = {
  name: string | null;
  slots: Array<{ slot: number; timelines: SkelTimeline[] }>;
  bones: Array<{ bone: number; timelines: SkelTimeline[] }>;
  ik: Array<{ index: number; frames: SkelFrame[] }>;
  transform: Array<{ index: number; frames: SkelFrame[] }>;
  paths: Array<{ index: number; timelines: SkelTimeline[] }>;
  deform: SkelDeform[];
  drawOrder: Array<{ time: number; offsets: Array<[number, number]> }>;
  events: SkelEventKey[];
};
export type SkelEventData = { name: StringRef; int: number; float: number; string: string | null; audioPath: string | null; volume: number | null; balance: number | null };

export type SkelDoc = {
  hash: string | null; version: string | null; x: number; y: number; width: number; height: number;
  nonessential: { fps: number; imagesPath: string | null; audioPath: string | null } | null;
  strings: string[];
  bones: SkelBone[]; slots: SkelSlot[]; ik: SkelIk[]; transform: SkelTransform[]; paths: SkelPathConstraint[];
  skins: SkelSkin[]; events: SkelEventData[]; animations: SkelAnimation[];
};

export const ATTACHMENT_TYPES = ['region', 'boundingbox', 'mesh', 'linkedmesh', 'path', 'point', 'clipping'] as const;
// Value kinds per frame, in read order: f = float, b = signed byte, t = boolean, s = string ref.
const SLOT_FRAMES: Record<number, string> = { 0: 's', 1: 'i', 2: 'ii' }; // attachment, color(rgba), two-color(rgba, rgb)
const BONE_FRAMES: Record<number, string> = { 0: 'f', 1: 'ff', 2: 'ff', 3: 'ff' };
const PATH_FRAMES: Record<number, string> = { 0: 'f', 1: 'f', 2: 'ff' };
const IK_FRAME = 'ffbtt';
const TRANSFORM_FRAME = 'ffff';

class Reader {
  index = 0;
  readonly view: DataView;
  readonly strings: string[] = [];
  constructor(bytes: Uint8Array) { this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
  byte(): number { return this.view.getInt8(this.index++); }
  ubyte(): number { return this.view.getUint8(this.index++); }
  short(): number { const value = this.view.getInt16(this.index); this.index += 2; return value; }
  int32(): number { const value = this.view.getInt32(this.index); this.index += 4; return value; }
  float(): number { const value = this.view.getFloat32(this.index); this.index += 4; return value; }
  bool(): boolean { return this.byte() !== 0; }
  varint(optimizePositive: boolean): number {
    let b = this.byte(); let result = b & 127;
    if (b & 128) { b = this.byte(); result |= (b & 127) << 7;
      if (b & 128) { b = this.byte(); result |= (b & 127) << 14;
        if (b & 128) { b = this.byte(); result |= (b & 127) << 21;
          if (b & 128) { b = this.byte(); result |= (b & 127) << 28; } } } }
    return optimizePositive ? result : (result >>> 1) ^ -(result & 1);
  }
  ref(): StringRef { return this.varint(true); }
  string(): string | null {
    let count = this.varint(true);
    if (count === 0) return null;
    if (count === 1) return '';
    count -= 1;
    let chars = '';
    for (let i = 0; i < count;) {
      const b = this.ubyte();
      switch (b >> 4) {
        case 12: case 13: chars += String.fromCharCode(((b & 31) << 6) | (this.byte() & 63)); i += 2; break;
        case 14: chars += String.fromCharCode(((b & 15) << 12) | ((this.byte() & 63) << 6) | (this.byte() & 63)); i += 3; break;
        default: chars += String.fromCharCode(b); i += 1;
      }
    }
    return chars;
  }
}

class Writer {
  bytes = new Uint8Array(1 << 16);
  length = 0;
  private view = new DataView(this.bytes.buffer);
  private room(n: number) {
    if (this.length + n <= this.bytes.length) return;
    let size = this.bytes.length * 2; while (size < this.length + n) size *= 2;
    const next = new Uint8Array(size); next.set(this.bytes.subarray(0, this.length)); this.bytes = next; this.view = new DataView(next.buffer);
  }
  byte(value: number) { this.room(1); this.view.setInt8(this.length++, value); }
  ubyte(value: number) { this.room(1); this.view.setUint8(this.length++, value); }
  short(value: number) { this.room(2); this.view.setInt16(this.length, value); this.length += 2; }
  int32(value: number) { this.room(4); this.view.setInt32(this.length, value); this.length += 4; }
  float(value: number) { this.room(4); this.view.setFloat32(this.length, value); this.length += 4; }
  bool(value: boolean) { this.byte(value ? 1 : 0); }
  varint(value: number, optimizePositive: boolean) {
    let v = (optimizePositive ? value : (value << 1) ^ (value >> 31)) >>> 0;
    for (let i = 0; i < 4 && v > 127; i += 1) { this.ubyte((v & 127) | 128); v >>>= 7; }
    this.ubyte(v);
  }
  ref(value: StringRef) { this.varint(value, true); }
  string(value: string | null) {
    if (value === null) { this.varint(0, true); return; }
    if (value === '') { this.varint(1, true); return; }
    const out: number[] = [];
    for (let i = 0; i < value.length; i += 1) {
      const c = value.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    this.varint(out.length + 1, true);
    for (const b of out) this.ubyte(b);
  }
  result(): Uint8Array { return this.bytes.slice(0, this.length); }
}

function readCurve(input: Reader): SkelCurve {
  const type = input.byte();
  return { type, bezier: type === 2 ? [input.float(), input.float(), input.float(), input.float()] : null };
}
function writeCurve(out: Writer, curve: SkelCurve) {
  out.byte(curve.type);
  if (curve.type === 2) for (const value of curve.bezier!) out.float(value);
}
function readFrames(input: Reader, count: number, kinds: string, curves: boolean): SkelFrame[] {
  const frames: SkelFrame[] = [];
  for (let f = 0; f < count; f += 1) {
    const values: Array<number | boolean | null> = [input.float()];
    for (const kind of kinds) values.push(kind === 'f' ? input.float() : kind === 'i' ? input.int32() : kind === 'b' ? input.byte() : kind === 't' ? input.bool() : input.ref());
    frames.push({ values, curve: curves && f < count - 1 ? readCurve(input) : null });
  }
  return frames;
}
function writeFrames(out: Writer, frames: SkelFrame[], kinds: string) {
  for (const frame of frames) {
    out.float(frame.values[0] as number);
    [...kinds].forEach((kind, k) => {
      const value = frame.values[k + 1];
      if (kind === 'f') out.float(value as number); else if (kind === 'i') out.int32(value as number);
      else if (kind === 'b') out.byte(value as number); else if (kind === 't') out.bool(value as boolean); else out.ref(value as number);
    });
    if (frame.curve) writeCurve(out, frame.curve);
  }
}
function readVertices(input: Reader, vertexCount: number): SkelVertices {
  if (!input.bool()) return { weighted: false, xy: Array.from({ length: vertexCount * 2 }, () => input.float()) };
  const perVertex: Array<Array<[number, number, number, number]>> = [];
  for (let v = 0; v < vertexCount; v += 1) {
    const bones = input.varint(true);
    const list: Array<[number, number, number, number]> = [];
    for (let b = 0; b < bones; b += 1) list.push([input.varint(true), input.float(), input.float(), input.float()]);
    perVertex.push(list);
  }
  return { weighted: true, perVertex };
}
function writeVertices(out: Writer, vertices: SkelVertices) {
  out.bool(vertices.weighted);
  if (!vertices.weighted) { for (const value of vertices.xy) out.float(value); return; }
  for (const list of vertices.perVertex) {
    out.varint(list.length, true);
    for (const [bone, x, y, weight] of list) { out.varint(bone, true); out.float(x); out.float(y); out.float(weight); }
  }
}
const readShorts = (input: Reader) => Array.from({ length: input.varint(true) }, () => input.short());
function writeShorts(out: Writer, values: number[]) { out.varint(values.length, true); for (const value of values) out.short(value); }

function readAttachment(input: Reader, nonessential: boolean): SkelAttachment {
  const name = input.ref();
  const type = ATTACHMENT_TYPES[input.byte()];
  switch (type) {
    case 'region': return { type, name, path: input.ref(), rotation: input.float(), x: input.float(), y: input.float(), scaleX: input.float(), scaleY: input.float(), width: input.float(), height: input.float(), color: input.int32() };
    case 'boundingbox': { const vertexCount = input.varint(true); return { type, name, vertexCount, vertices: readVertices(input, vertexCount), color: nonessential ? input.int32() : null }; }
    case 'mesh': {
      const path = input.ref(), color = input.int32(), vertexCount = input.varint(true);
      const uvs = Array.from({ length: vertexCount * 2 }, () => input.float());
      const triangles = readShorts(input);
      const vertices = readVertices(input, vertexCount);
      const hullLength = input.varint(true);
      const extra = nonessential ? { edges: readShorts(input), width: input.float(), height: input.float() } : null;
      return { type, name, path, color, uvs, triangles, vertices, hullLength, nonessential: extra };
    }
    case 'linkedmesh': return { type, name, path: input.ref(), color: input.int32(), skin: input.ref(), parent: input.ref(), inheritDeform: input.bool(), size: nonessential ? [input.float(), input.float()] : null };
    case 'path': {
      const closed = input.bool(), constantSpeed = input.bool(), vertexCount = input.varint(true);
      const vertices = readVertices(input, vertexCount);
      const lengths = Array.from({ length: Math.floor(vertexCount / 3) }, () => input.float());
      return { type, name, closed, constantSpeed, vertexCount, vertices, lengths, color: nonessential ? input.int32() : null };
    }
    case 'point': return { type, name, rotation: input.float(), x: input.float(), y: input.float(), color: nonessential ? input.int32() : null };
    case 'clipping': { const endSlot = input.varint(true), vertexCount = input.varint(true); return { type, name, endSlot, vertexCount, vertices: readVertices(input, vertexCount), color: nonessential ? input.int32() : null }; }
    default: throw new Error('SKEL_ATTACHMENT_TYPE_UNKNOWN');
  }
}
function writeAttachment(out: Writer, a: SkelAttachment) {
  out.ref(a.name); out.byte(ATTACHMENT_TYPES.indexOf(a.type));
  const color = (value: number | null) => { if (value !== null) out.int32(value); };
  switch (a.type) {
    case 'region': out.ref(a.path); for (const v of [a.rotation, a.x, a.y, a.scaleX, a.scaleY, a.width, a.height]) out.float(v); out.int32(a.color); break;
    case 'boundingbox': out.varint(a.vertexCount, true); writeVertices(out, a.vertices); color(a.color); break;
    case 'mesh':
      out.ref(a.path); out.int32(a.color); out.varint(a.uvs.length / 2, true); for (const v of a.uvs) out.float(v);
      writeShorts(out, a.triangles); writeVertices(out, a.vertices); out.varint(a.hullLength, true);
      if (a.nonessential) { writeShorts(out, a.nonessential.edges); out.float(a.nonessential.width); out.float(a.nonessential.height); }
      break;
    case 'linkedmesh': out.ref(a.path); out.int32(a.color); out.ref(a.skin); out.ref(a.parent); out.bool(a.inheritDeform); if (a.size) { out.float(a.size[0]); out.float(a.size[1]); } break;
    case 'path': out.bool(a.closed); out.bool(a.constantSpeed); out.varint(a.vertexCount, true); writeVertices(out, a.vertices); for (const v of a.lengths) out.float(v); color(a.color); break;
    case 'point': out.float(a.rotation); out.float(a.x); out.float(a.y); color(a.color); break;
    case 'clipping': out.varint(a.endSlot, true); out.varint(a.vertexCount, true); writeVertices(out, a.vertices); color(a.color); break;
  }
}
function readSlotGroups(input: Reader, count: number, nonessential: boolean): SkelSlotAttachments[] {
  const groups: SkelSlotAttachments[] = [];
  for (let i = 0; i < count; i += 1) {
    const slot = input.varint(true);
    const entries = Array.from({ length: input.varint(true) }, () => { const key = input.ref(); return { key, attachment: readAttachment(input, nonessential) }; });
    groups.push({ slot, entries });
  }
  return groups;
}
function writeSlotGroups(out: Writer, groups: SkelSlotAttachments[]) {
  out.varint(groups.length, true);
  for (const group of groups) { out.varint(group.slot, true); out.varint(group.entries.length, true); for (const entry of group.entries) { out.ref(entry.key); writeAttachment(out, entry.attachment); } }
}
const readIndexList = (input: Reader) => Array.from({ length: input.varint(true) }, () => input.varint(true));
function writeIndexList(out: Writer, values: number[]) { out.varint(values.length, true); for (const value of values) out.varint(value, true); }

function readAnimation(input: Reader, doc: SkelDoc): SkelAnimation {
  const name = input.string();
  const slots = Array.from({ length: input.varint(true) }, () => {
    const slot = input.varint(true);
    const timelines = Array.from({ length: input.varint(true) }, () => {
      const type = input.byte(), count = input.varint(true);
      return { type, frames: readFrames(input, count, SLOT_FRAMES[type], type !== 0) };
    });
    return { slot, timelines };
  });
  const bones = Array.from({ length: input.varint(true) }, () => {
    const bone = input.varint(true);
    const timelines = Array.from({ length: input.varint(true) }, () => { const type = input.byte(), count = input.varint(true); return { type, frames: readFrames(input, count, BONE_FRAMES[type], true) }; });
    return { bone, timelines };
  });
  const ik = Array.from({ length: input.varint(true) }, () => { const index = input.varint(true), count = input.varint(true); return { index, frames: readFrames(input, count, IK_FRAME, true) }; });
  const transform = Array.from({ length: input.varint(true) }, () => { const index = input.varint(true), count = input.varint(true); return { index, frames: readFrames(input, count, TRANSFORM_FRAME, true) }; });
  const paths = Array.from({ length: input.varint(true) }, () => {
    const index = input.varint(true);
    const timelines = Array.from({ length: input.varint(true) }, () => { const type = input.byte(), count = input.varint(true); return { type, frames: readFrames(input, count, PATH_FRAMES[type], true) }; });
    return { index, timelines };
  });
  const deform = Array.from({ length: input.varint(true) }, () => {
    const skin = input.varint(true);
    const slotList = Array.from({ length: input.varint(true) }, () => {
      const slot = input.varint(true);
      const attachments = Array.from({ length: input.varint(true) }, () => {
        const key = input.ref(), count = input.varint(true);
        const frames: SkelDeformFrame[] = [];
        for (let f = 0; f < count; f += 1) {
          const time = input.float(); const end = input.varint(true);
          const start = end === 0 ? 0 : input.varint(true);
          const values = Array.from({ length: end }, () => input.float());
          frames.push({ time, start, values, curve: f < count - 1 ? readCurve(input) : null });
        }
        return { key, frames };
      });
      return { slot, attachments };
    });
    return { skin, slots: slotList };
  });
  const drawOrder = Array.from({ length: input.varint(true) }, () => {
    const time = input.float();
    return { time, offsets: Array.from({ length: input.varint(true) }, () => [input.varint(true), input.varint(true)] as [number, number]) };
  });
  const events = Array.from({ length: input.varint(true) }, () => {
    const time = input.float(), event = input.varint(true), int = input.varint(false), float = input.float();
    const string = input.bool() ? input.string() : undefined;
    const hasAudio = doc.events[event]?.audioPath != null;
    return { time, event, int, float, string, volume: hasAudio ? input.float() : null, balance: hasAudio ? input.float() : null };
  });
  return { name, slots, bones, ik, transform, paths, deform, drawOrder, events };
}
function writeAnimation(out: Writer, a: SkelAnimation) {
  out.string(a.name);
  out.varint(a.slots.length, true);
  for (const s of a.slots) { out.varint(s.slot, true); out.varint(s.timelines.length, true); for (const t of s.timelines) { out.byte(t.type); out.varint(t.frames.length, true); writeFrames(out, t.frames, SLOT_FRAMES[t.type]); } }
  out.varint(a.bones.length, true);
  for (const b of a.bones) { out.varint(b.bone, true); out.varint(b.timelines.length, true); for (const t of b.timelines) { out.byte(t.type); out.varint(t.frames.length, true); writeFrames(out, t.frames, BONE_FRAMES[t.type]); } }
  out.varint(a.ik.length, true);
  for (const t of a.ik) { out.varint(t.index, true); out.varint(t.frames.length, true); writeFrames(out, t.frames, IK_FRAME); }
  out.varint(a.transform.length, true);
  for (const t of a.transform) { out.varint(t.index, true); out.varint(t.frames.length, true); writeFrames(out, t.frames, TRANSFORM_FRAME); }
  out.varint(a.paths.length, true);
  for (const p of a.paths) { out.varint(p.index, true); out.varint(p.timelines.length, true); for (const t of p.timelines) { out.byte(t.type); out.varint(t.frames.length, true); writeFrames(out, t.frames, PATH_FRAMES[t.type]); } }
  out.varint(a.deform.length, true);
  for (const d of a.deform) {
    out.varint(d.skin, true); out.varint(d.slots.length, true);
    for (const s of d.slots) {
      out.varint(s.slot, true); out.varint(s.attachments.length, true);
      for (const at of s.attachments) {
        out.ref(at.key); out.varint(at.frames.length, true);
        for (const f of at.frames) {
          out.float(f.time); out.varint(f.values.length, true);
          if (f.values.length) { out.varint(f.start, true); for (const v of f.values) out.float(v); }
          if (f.curve) writeCurve(out, f.curve);
        }
      }
    }
  }
  out.varint(a.drawOrder.length, true);
  for (const d of a.drawOrder) { out.float(d.time); out.varint(d.offsets.length, true); for (const [slot, offset] of d.offsets) { out.varint(slot, true); out.varint(offset, true); } }
  out.varint(a.events.length, true);
  for (const e of a.events) {
    out.float(e.time); out.varint(e.event, true); out.varint(e.int, false); out.float(e.float);
    out.bool(e.string !== undefined); if (e.string !== undefined) out.string(e.string);
    if (e.volume !== null) { out.float(e.volume); out.float(e.balance!); }
  }
}

export function readSkel(bytes: Uint8Array): SkelDoc {
  const input = new Reader(bytes);
  const hash = input.string(), version = input.string();
  const x = input.float(), y = input.float(), width = input.float(), height = input.float();
  const nonessential = input.bool() ? { fps: input.float(), imagesPath: input.string(), audioPath: input.string() } : null;
  const doc: SkelDoc = { hash, version, x, y, width, height, nonessential, strings: [], bones: [], slots: [], ik: [], transform: [], paths: [], skins: [], events: [], animations: [] };
  const stringCount = input.varint(true);
  for (let i = 0; i < stringCount; i += 1) { const value = input.string(); doc.strings.push(value as string); input.strings.push(value as string); }
  const boneCount = input.varint(true);
  for (let i = 0; i < boneCount; i += 1) {
    const name = input.string(); const parent = i === 0 ? -1 : input.varint(true);
    doc.bones.push({ name, parent, rotation: input.float(), x: input.float(), y: input.float(), scaleX: input.float(), scaleY: input.float(), shearX: input.float(), shearY: input.float(), length: input.float(), transformMode: input.varint(true), skinRequired: input.bool(), color: nonessential ? input.int32() : null });
  }
  doc.slots = Array.from({ length: input.varint(true) }, () => ({ name: input.string(), bone: input.varint(true), color: input.int32(), darkColor: input.int32(), attachment: input.ref(), blendMode: input.varint(true) }));
  doc.ik = Array.from({ length: input.varint(true) }, () => ({ name: input.string(), order: input.varint(true), skinRequired: input.bool(), bones: readIndexList(input), target: input.varint(true), mix: input.float(), softness: input.float(), bendDirection: input.byte(), compress: input.bool(), stretch: input.bool(), uniform: input.bool() }));
  doc.transform = Array.from({ length: input.varint(true) }, () => ({ name: input.string(), order: input.varint(true), skinRequired: input.bool(), bones: readIndexList(input), target: input.varint(true), local: input.bool(), relative: input.bool(), offsetRotation: input.float(), offsetX: input.float(), offsetY: input.float(), offsetScaleX: input.float(), offsetScaleY: input.float(), offsetShearY: input.float(), rotateMix: input.float(), translateMix: input.float(), scaleMix: input.float(), shearMix: input.float() }));
  doc.paths = Array.from({ length: input.varint(true) }, () => ({ name: input.string(), order: input.varint(true), skinRequired: input.bool(), bones: readIndexList(input), target: input.varint(true), positionMode: input.varint(true), spacingMode: input.varint(true), rotateMode: input.varint(true), offsetRotation: input.float(), position: input.float(), spacing: input.float(), rotateMix: input.float(), translateMix: input.float() }));
  const defaultSlots = input.varint(true);
  if (defaultSlots > 0) doc.skins.push({ isDefault: true, name: 0, bones: [], ik: [], transform: [], path: [], slots: readSlotGroups(input, defaultSlots, nonessential !== null) });
  const skinCount = input.varint(true);
  for (let i = 0; i < skinCount; i += 1) {
    const name = input.ref(), bones = readIndexList(input), ik = readIndexList(input), transform = readIndexList(input), path = readIndexList(input);
    doc.skins.push({ isDefault: false, name, bones, ik, transform, path, slots: readSlotGroups(input, input.varint(true), nonessential !== null) });
  }
  doc.events = Array.from({ length: input.varint(true) }, () => {
    const name = input.ref(), int = input.varint(false), float = input.float(), string = input.string(), audioPath = input.string();
    return { name, int, float, string, audioPath, volume: audioPath != null ? input.float() : null, balance: audioPath != null ? input.float() : null };
  });
  const animationCount = input.varint(true);
  for (let i = 0; i < animationCount; i += 1) doc.animations.push(readAnimation(input, doc));
  if (input.index !== bytes.byteLength) throw new Error(`SKEL_TRAILING_BYTES:${bytes.byteLength - input.index}`);
  return doc;
}

export function writeSkel(doc: SkelDoc): Uint8Array {
  const out = new Writer();
  out.string(doc.hash); out.string(doc.version);
  for (const v of [doc.x, doc.y, doc.width, doc.height]) out.float(v);
  out.bool(doc.nonessential !== null);
  if (doc.nonessential) { out.float(doc.nonessential.fps); out.string(doc.nonessential.imagesPath); out.string(doc.nonessential.audioPath); }
  out.varint(doc.strings.length, true); for (const s of doc.strings) out.string(s);
  out.varint(doc.bones.length, true);
  doc.bones.forEach((b, i) => {
    out.string(b.name); if (i > 0) out.varint(b.parent, true);
    for (const v of [b.rotation, b.x, b.y, b.scaleX, b.scaleY, b.shearX, b.shearY, b.length]) out.float(v);
    out.varint(b.transformMode, true); out.bool(b.skinRequired); if (b.color !== null) out.int32(b.color);
  });
  out.varint(doc.slots.length, true);
  for (const s of doc.slots) { out.string(s.name); out.varint(s.bone, true); out.int32(s.color); out.int32(s.darkColor); out.ref(s.attachment); out.varint(s.blendMode, true); }
  out.varint(doc.ik.length, true);
  for (const c of doc.ik) { out.string(c.name); out.varint(c.order, true); out.bool(c.skinRequired); writeIndexList(out, c.bones); out.varint(c.target, true); out.float(c.mix); out.float(c.softness); out.byte(c.bendDirection); out.bool(c.compress); out.bool(c.stretch); out.bool(c.uniform); }
  out.varint(doc.transform.length, true);
  for (const c of doc.transform) {
    out.string(c.name); out.varint(c.order, true); out.bool(c.skinRequired); writeIndexList(out, c.bones); out.varint(c.target, true); out.bool(c.local); out.bool(c.relative);
    for (const v of [c.offsetRotation, c.offsetX, c.offsetY, c.offsetScaleX, c.offsetScaleY, c.offsetShearY, c.rotateMix, c.translateMix, c.scaleMix, c.shearMix]) out.float(v);
  }
  out.varint(doc.paths.length, true);
  for (const c of doc.paths) {
    out.string(c.name); out.varint(c.order, true); out.bool(c.skinRequired); writeIndexList(out, c.bones); out.varint(c.target, true);
    out.varint(c.positionMode, true); out.varint(c.spacingMode, true); out.varint(c.rotateMode, true);
    for (const v of [c.offsetRotation, c.position, c.spacing, c.rotateMix, c.translateMix]) out.float(v);
  }
  const defaultSkin = doc.skins[0]?.isDefault ? doc.skins[0] : null;
  if (defaultSkin) writeSlotGroups(out, defaultSkin.slots); else out.varint(0, true);
  const others = doc.skins.filter((skin) => !skin.isDefault);
  out.varint(others.length, true);
  for (const skin of others) { out.ref(skin.name); for (const list of [skin.bones, skin.ik, skin.transform, skin.path]) writeIndexList(out, list); writeSlotGroups(out, skin.slots); }
  out.varint(doc.events.length, true);
  for (const e of doc.events) { out.ref(e.name); out.varint(e.int, false); out.float(e.float); out.string(e.string); out.string(e.audioPath); if (e.audioPath != null) { out.float(e.volume!); out.float(e.balance!); } }
  out.varint(doc.animations.length, true);
  for (const a of doc.animations) writeAnimation(out, a);
  return out.result();
}

/** The string a reference points to (null for 0). */
export const refString = (doc: SkelDoc, ref: StringRef): string | null => (ref === 0 ? null : doc.strings[ref - 1]);
/** An existing reference to `value`, or a new string-table entry for it. */
export function internString(doc: SkelDoc, value: string): StringRef {
  const index = doc.strings.indexOf(value);
  if (index >= 0) return index + 1;
  doc.strings.push(value);
  return doc.strings.length;
}
/** Every deform timeline of an animation, flattened: which skin, slot and attachment key it deforms. */
export function deformTargets(animation: SkelAnimation): Array<{ skin: number; slot: number; key: StringRef }> {
  return animation.deform.flatMap((d) => d.slots.flatMap((s) => s.attachments.map((a) => ({ skin: d.skin, slot: s.slot, key: a.key }))));
}
