// The head is the one character part that takes the new character's own outline (hairstyle, topknot, chin):
// it gets room around it on the parts sheet and is cut out by what the model drew there, like a new weapon. Pure module.
import type { PartPlacement, RecoveredPart, RgbaImage, SheetSlot } from './contracts.ts';
import { stripLeakedLabelArtifacts } from './freePart.ts';
import { channelDistance, createImage, readRect, writeRect } from './image.ts';
import { FLAT_DISTANCE, FLAT_SHARE, keyOut } from './keying.ts';
import { bleedEdges, decontaminateSoftEdges, despillOutline, removeOutlineSpill } from './recover.ts';
import { resizeRgba } from './resample.ts';

/** Empty room on every side of a head, as a share of its longer side: enough for spiky or long hair. */
const HEAD_ROOM = 0.25;
/** A head that overlaps the one shown by less than this is flagged as possibly drawn wrong. */
const HEAD_OVERLAP = 0.5;

/** A head's box with room around it, in the template picture's pixels. */
export function headPlacement(original: { width: number; height: number }): PartPlacement {
  const room = Math.ceil(HEAD_ROOM * Math.max(original.width, original.height));
  return { width: original.width + 2 * room, height: original.height + 2 * room, offsetX: -room, offsetY: -room };
}

/** A part's template picture laid into a larger box of its own pixels, with empty space around it. */
export function layInto(original: RgbaImage, placement: PartPlacement): RgbaImage {
  const laid = createImage(placement.width, placement.height);
  writeRect(laid, original, -placement.offsetX, -placement.offsetY);
  return laid;
}

/**
 * The head as the model drew it in its slot, at `expected`'s size (`detail` is the same as large as it was drawn); `expected` is what the slot showed. It is flagged when
 * it is not where it was shown (blank, moved, much too large) or runs out of its room, where it is cut off.
 */
export function cutHead(slot: SheetSlot, result: RgbaImage, background: [number, number, number], expected: RgbaImage): RecoveredPart & { detail: RgbaImage } {
  const window = readRect(result, slot.x, slot.y, slot.width, slot.height), { keyed, onRim } = keyOut(window, background, true);
  decontaminateSoftEdges(keyed, background);
  removeOutlineSpill(keyed, background);
  despillOutline(keyed, background);
  bleedEdges(keyed, background);
  keepEnclosed(keyed, window, background, resizeRgba(expected, window.width, window.height), true);
  stripLeakedLabelArtifacts(keyed, window, expected);
  despillOutline(keyed, background, 3);
  polishCutoutEdges(keyed, window, background);
  const image = resizeRgba(keyed, expected.width, expected.height);
  let both = 0, either = 0;
  for (let index = 3; index < image.rgba.length; index += 4) {
    const drawn = image.rgba[index] > 128, wanted = expected.rgba[index] > 128;
    if (drawn && wanted) both += 1;
    if (drawn || wanted) either += 1;
  }
  const overlap = either ? both / either : 0;
  return { regionName: slot.regionName, image, overlap, suspect: overlap < HEAD_OVERLAP || onRim > 0.02 * (slot.width + slot.height), dx: 0, dy: 0, detail: keyed };
}

/**
 * Shaves 1px contour burrs/thorns, heals 1px sawtooth notches, strips detached 2-3px outer soft-alpha halo noise,
 * and unmixes/smooths the 1px anti-aliased transition band so free-mode and head cutouts never carry jagged edge fringes.
 */
export function polishCutoutEdges(
  image: RgbaImage,
  rawWindow?: RgbaImage,
  background?: [number, number, number],
): void {
  const { width, height, rgba } = image;
  const total = width * height;
  if (width < 4 || height < 4) return;

  // 1. Identify clean solid foreground core (`core = 1`). Pixels already fully opaque (`alpha === 255`, including enclosed details) stay core;
  //    noisy semi-transparent diffusion chatter near the background color is excluded from core.
  const core = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    const a = rgba[i * 4 + 3];
    if (a === 255) {
      core[i] = 1;
    } else if (a >= 140) {
      if (!rawWindow || !background || channelDistance(rawWindow.rgba, i * 4, background) >= 54) {
        core[i] = 1;
      }
    }
  }

  const count8 = (mask: Uint8Array, x: number, y: number): number => {
    let n = 0;
    for (let oy = -1; oy <= 1; oy += 1) {
      const ny = y + oy;
      if (ny < 0 || ny >= height) continue;
      const row = ny * width;
      for (let ox = -1; ox <= 1; ox += 1) {
        if (ox === 0 && oy === 0) continue;
        const nx = x + ox;
        if (nx >= 0 && nx < width && mask[row + nx]) n += 1;
      }
    }
    return n;
  };

  // 2. Two passes of 1px wall-burr / diagonal-thorn pruning (preserving genuine thin tips whose parent strand is also thin).
  const prunedBurr = new Uint8Array(total);
  const toClear: number[] = [];
  for (let pass = 0; pass < 2; pass += 1) {
    toClear.length = 0;
    for (let y = 1; y < height - 1; y += 1) {
      const row = y * width;
      for (let x = 1; x < width - 1; x += 1) {
        const at = row + x;
        if (!core[at]) continue;
        let orth = 0;
        let singleNbX = -1, singleNbY = -1;
        if (core[at - 1]) { orth += 1; singleNbX = x - 1; singleNbY = y; }
        if (core[at + 1]) { orth += 1; singleNbX = x + 1; singleNbY = y; }
        if (core[at - width]) { orth += 1; singleNbX = x; singleNbY = y - 1; }
        if (core[at + width]) { orth += 1; singleNbX = x; singleNbY = y + 1; }
        if (orth >= 2) continue;
        if (orth === 0) {
          toClear.push(at);
          continue;
        }
        const eight = count8(core, x, y);
        if (eight <= 3 && singleNbX >= 0 && count8(core, singleNbX, singleNbY) >= 5) {
          toClear.push(at);
        }
      }
    }
    if (!toClear.length) break;
    for (const at of toClear) {
      core[at] = 0;
      prunedBurr[at] = 1;
      rgba.fill(0, at * 4, at * 4 + 4);
    }
  }

  // 3. One pass of 1px sawtooth notch healing along smooth edges (`eight >= 6` and not flat background).
  const toFill: Array<[number, number, number, number]> = [];
  for (let y = 1; y < height - 1; y += 1) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const at = row + x;
      if (core[at] || prunedBurr[at]) continue;
      if (rawWindow && background && channelDistance(rawWindow.rgba, at * 4, background) <= FLAT_DISTANCE) continue;
      const eight = count8(core, x, y);
      if (eight < 6) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          if (ox === 0 && oy === 0) continue;
          const nb = (y + oy) * width + (x + ox);
          if (!core[nb]) continue;
          r += rgba[nb * 4];
          g += rgba[nb * 4 + 1];
          b += rgba[nb * 4 + 2];
          n += 1;
        }
      }
      if (n > 0) toFill.push([at, Math.round(r / n), Math.round(g / n), Math.round(b / n)]);
    }
  }
  for (const [at, r, g, b] of toFill) {
    core[at] = 1;
    rgba[at * 4] = r;
    rgba[at * 4 + 1] = g;
    rgba[at * 4 + 2] = b;
    rgba[at * 4 + 3] = 255;
  }

  // 4. Identify deep interior (`erode(core, 1)`) for clean unmixed RGB clamping, strip all >1px outer fuzzy halo noise,
  //    and smooth the 1px orthogonal anti-aliased contour transition band.
  const deepCore = new Uint8Array(total);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const at = row + x;
      if (!core[at]) continue;
      const fullOrth = (x === 0 || core[at - 1])
        && (x + 1 === width || core[at + 1])
        && (y === 0 || core[at - width])
        && (y + 1 === height || core[at + width]);
      if (fullOrth) deepCore[at] = 1;
    }
  }

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const at = row + x;
      const idx = at * 4;
      if (core[at]) {
        rgba[idx + 3] = 255;
        continue;
      }
      let orth = 0;
      if (x > 0 && core[at - 1]) orth += 1;
      if (x + 1 < width && core[at + 1]) orth += 1;
      if (y > 0 && core[at - width]) orth += 1;
      if (y + 1 < height && core[at + width]) orth += 1;
      const curAlpha = rgba[idx + 3];
      if (orth === 0 || curAlpha < 28) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
        continue;
      }
      const eight = count8(core, x, y);
      const diag = eight - orth;
      const geomAlpha = Math.round(((orth * 2 + diag) / 10) * 224);
      const nextAlpha = Math.min(228, Math.round(0.55 * curAlpha + 0.45 * Math.min(curAlpha + 48, geomAlpha)));
      if (nextAlpha < 28) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
        continue;
      }
      rgba[idx + 3] = nextAlpha;

      // Clamp soft-edge RGB to nearby interior foreground colors (or linearly unmix against background within that envelope)
      // so background spill or dark-outline bleed never creates bright/dark spikes.
      let bestAt = -1, bestDist = Infinity;
      let minR = 255, minG = 255, minB = 255;
      let maxR = 0, maxG = 0, maxB = 0;
      let foundDeep = false;
      for (let oy = -2; oy <= 2; oy += 1) {
        const ny = y + oy;
        if (ny < 0 || ny >= height) continue;
        for (let ox = -2; ox <= 2; ox += 1) {
          const nx = x + ox;
          if (nx < 0 || nx >= width) continue;
          const nb = ny * width + nx;
          if (!deepCore[nb] && !core[nb]) continue;
          const isDeep = deepCore[nb] === 1;
          if (foundDeep && !isDeep) continue;
          if (isDeep && !foundDeep) {
            foundDeep = true;
            bestDist = Infinity;
            minR = 255; minG = 255; minB = 255;
            maxR = 0; maxG = 0; maxB = 0;
          }
          const d2 = ox * ox + oy * oy;
          if (d2 < bestDist) { bestDist = d2; bestAt = nb; }
          const nr = rgba[nb * 4], ng = rgba[nb * 4 + 1], nbB = rgba[nb * 4 + 2];
          if (nr < minR) minR = nr;
          if (ng < minG) minG = ng;
          if (nbB < minB) minB = nbB;
          if (nr > maxR) maxR = nr;
          if (ng > maxG) maxG = ng;
          if (nbB > maxB) maxB = nbB;
        }
      }
      if (bestAt >= 0) {
        if (rawWindow && background) {
          const a = Math.max(0.35, nextAlpha / 255);
          const unmix = (ch: number, lo: number, hi: number) => {
            const raw = Math.round((rawWindow.rgba[idx + ch] - background[ch] * (1 - a)) / a);
            return Math.max(Math.max(0, lo - 6), Math.min(Math.min(255, hi + 6), raw));
          };
          rgba[idx] = unmix(0, minR, maxR);
          rgba[idx + 1] = unmix(1, minG, maxG);
          rgba[idx + 2] = unmix(2, minB, maxB);
        } else {
          rgba[idx] = Math.max(minR, Math.min(maxR, rgba[idx]));
          rgba[idx + 1] = Math.max(minG, Math.min(maxG, rgba[idx + 1]));
          rgba[idx + 2] = Math.max(minB, Math.min(maxB, rgba[idx + 2]));
        }
      }
    }
  }
}

/** Eyes, jewels or shadows near the background's colour are no holes: what lies enclosed in the part, where the sheet showed it solid (or anywhere when `allowAnywhere` is true for newly shaped parts), is put back as drawn, unless it is the plain background seen through a gap. */
export function keepEnclosed(keyed: RgbaImage, drawn: RgbaImage, background: [number, number, number], shown: RgbaImage | null, allowAnywhere = false): void {
  const { width, height } = keyed, outside = new Uint8Array(width * height), seen = new Uint8Array(width * height);
  const pieceId = new Int32Array(width * height);
  let nextCompId = 0;
  const beside = (at: number) => { const x = at % width; return [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, at - width, at + width].filter((next) => next >= 0 && next < outside.length); };
  for (let start = 0; start < seen.length; start += 1) {
    if (seen[start] || keyed.rgba[start * 4 + 3] >= 128) continue;
    nextCompId += 1;
    const compId = nextCompId;
    const piece = [start]; seen[start] = 1; pieceId[start] = compId;
    let onRim = false, flat = 0, minDist = Infinity, veryFlat = 0;
    for (let head = 0; head < piece.length; head += 1) {
      const at = piece[head], x = at % width, y = (at - x) / width;
      if (!x || !y || x + 1 === width || y + 1 === height) onRim = true;
      const dist = channelDistance(drawn.rgba, at * 4, background);
      if (dist < minDist) minDist = dist;
      if (dist <= FLAT_DISTANCE) flat += 1;
      if (dist <= 28) veryFlat += 1;
      for (const next of beside(at)) if (!seen[next] && keyed.rgba[next * 4 + 3] < 128) { seen[next] = 1; pieceId[next] = compId; piece.push(next); }
    }
    let interiorCount = 0, flatInterior = 0;
    for (const at of piece) {
      const x = at % width, y = (at - x) / width;
      if (!x || !y || x + 1 === width || y + 1 === height) continue;
      if (pieceId[at - 1] === compId && pieceId[at + 1] === compId && pieceId[at - width] === compId && pieceId[at + width] === compId) {
        interiorCount += 1;
        if (channelDistance(drawn.rgba, at * 4, background) <= 24) flatInterior += 1;
      }
    }
    const isEnclosedBg = onRim
      || flat > piece.length * FLAT_SHARE
      || (interiorCount >= 2 && flatInterior > interiorCount * FLAT_SHARE)
      || (interiorCount < 2 && minDist <= 32 && veryFlat >= Math.max(1, Math.ceil(piece.length * 0.35)));
    if (isEnclosedBg) for (const at of piece) outside[at] = 1;
  }
  for (let at = 0; at < outside.length; at += 1) {
    if (outside[at] || keyed.rgba[at * 4 + 3] === 255) continue;
    if (!allowAnywhere && (!shown || shown.rgba[at * 4 + 3] < 200)) continue;
    // Soft pixels of the part's own rim touch the outside; they stay soft.
    if (beside(at).some((next) => outside[next])) continue;
    keyed.rgba.set(drawn.rgba.subarray(at * 4, at * 4 + 3), at * 4); keyed.rgba[at * 4 + 3] = 255;
  }
}
