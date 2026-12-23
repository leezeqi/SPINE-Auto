import { decodeStrictRgbaPng, encodeStrictRgbaPng } from '../image-processing/pngCodec.ts';
import { hashBytes } from '../workspace-kernel/contracts.ts';

export type WeaponAssemblyInput = {
  masterPngBytes: Uint8Array;
  segments: Array<{ pngBytes: Uint8Array; ordinal: number; offsetX: number; offsetY: number }>;
};

export function renderWeaponAssembly(input: WeaponAssemblyInput) {
  const master = decode(input.masterPngBytes, 'WEAPON_MASTER_PNG_INVALID');
  if (master.width > 8192 || master.height > 8192 || master.width * master.height > 16_777_216) throw weaponAssemblyError('WEAPON_ASSEMBLY_CANVAS_BUDGET_EXCEEDED');
  if (!Array.isArray(input.segments) || input.segments.length < 1 || input.segments.some((entry, index) => entry.ordinal !== index)) {
    throw weaponAssemblyError('WEAPON_SEGMENT_ORDER_INVALID');
  }
  const output = new Uint8Array(master.width * master.height * 4);
  for (const segment of input.segments) {
    if (!Number.isInteger(segment.offsetX) || !Number.isInteger(segment.offsetY)) throw weaponAssemblyError('WEAPON_SEGMENT_OFFSET_INVALID');
    const image = decode(segment.pngBytes, 'WEAPON_SEGMENT_PNG_INVALID');
    if (segment.offsetX < 0 || segment.offsetY < 0 || segment.offsetX + image.width > master.width || segment.offsetY + image.height > master.height) {
      throw weaponAssemblyError('WEAPON_SEGMENT_OUT_OF_CANVAS');
    }
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        const sourceOffset = (y * image.width + x) * 4;
        const targetOffset = ((segment.offsetY + y) * master.width + segment.offsetX + x) * 4;
        sourceOver(output, targetOffset, image.rgba, sourceOffset);
      }
    }
  }
  for (let index = 0; index < master.width * master.height; index += 1) {
    if (output[index * 4 + 3] !== 0) continue;
    output[index * 4] = 0;
    output[index * 4 + 1] = 0;
    output[index * 4 + 2] = 0;
  }
  const pngBytes = encodeStrictRgbaPng({ width: master.width, height: master.height, alphaMode: 'straight', rgba: output });
  const decoded = decode(pngBytes, 'WEAPON_ASSEMBLY_OUTPUT_INVALID');
  return {
    pngBytes,
    width: master.width,
    height: master.height,
    rgbaHash: decoded.rgbaHash,
    masterSha256: hashBytes(input.masterPngBytes),
    segmentSha256s: input.segments.map((entry) => hashBytes(entry.pngBytes)),
    algorithm: 'ordered-source-over-v1' as const,
  };
}

function sourceOver(target: Uint8Array, targetOffset: number, source: Uint8Array, sourceOffset: number) {
  const sourceAlpha = source[sourceOffset + 3]! / 255;
  const targetAlpha = target[targetOffset + 3]! / 255;
  const outputAlpha = sourceAlpha + targetAlpha * (1 - sourceAlpha);
  if (outputAlpha === 0) return;
  for (let channel = 0; channel < 3; channel += 1) {
    const value = (source[sourceOffset + channel]! * sourceAlpha + target[targetOffset + channel]! * targetAlpha * (1 - sourceAlpha)) / outputAlpha;
    target[targetOffset + channel] = Math.round(value);
  }
  target[targetOffset + 3] = Math.round(outputAlpha * 255);
}

function decode(bytes: Uint8Array, code: string) {
  try {
    return decodeStrictRgbaPng(bytes, { alphaMode: 'straight', maxDecodedBytes: 64 * 1024 * 1024, rejectColorInterpretationMetadata: true });
  } catch {
    throw weaponAssemblyError(code);
  }
}

export function weaponAssemblyError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
