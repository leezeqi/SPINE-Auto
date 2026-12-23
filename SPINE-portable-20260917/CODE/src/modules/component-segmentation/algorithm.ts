import { decodeStrictRgbaPng, encodeStrictRgbaPng } from '../image-processing/pngCodec.ts';
import { hashBytes } from '../workspace-kernel/contracts.ts';
import { invertMatrix, transformPoint, type AffineMatrix, type RegistrationBounds } from '../spatial-registration/matrix.ts';
export type SemanticMaskOutput = {
    pngBytes: Uint8Array;
    width: number;
    height: number;
    alphaHash: string;
    stats: {
        transparent: number;
        semitransparent: number;
        opaque: number;
    };
};
export type EditCommand = {
    commandId: string;
    kind: 'brush' | 'eraser';
    points: Array<{
        x: number;
        y: number;
    }>;
    radius: number;
};
export function alphaMask(maskBytes: Uint8Array) { const image = decode(maskBytes); return encode(image.width, image.height, extractAlpha(image.rgba)); }
export function regionMask(maskBytes: Uint8Array, bounds: RegistrationBounds) { const image = decode(maskBytes), rect = validBounds(bounds, image.width, image.height), alpha = extractAlpha(image.rgba); for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++)
        if (x < rect.x || y < rect.y || x >= rect.x + rect.width || y >= rect.y + rect.height)
            alpha[y * image.width + x] = 0; return encode(image.width, image.height, alpha); }
export function floodMask(imageBytes: Uint8Array, foregroundBytes: Uint8Array, bounds: RegistrationBounds, seed: {
    x: number;
    y: number;
}, tolerance: number) { const image = decode(imageBytes), foreground = decode(foregroundBytes), rect = validBounds(bounds, image.width, image.height); if (image.width !== foreground.width || image.height !== foreground.height)
    throw segmentationAlgorithmError('SEGMENTATION_INPUT_DIMENSIONS_MISMATCH'); if (!Number.isInteger(seed.x) || !Number.isInteger(seed.y) || seed.x < rect.x || seed.y < rect.y || seed.x >= rect.x + rect.width || seed.y >= rect.y + rect.height || !Number.isInteger(tolerance) || tolerance < 0 || tolerance > 255)
    throw segmentationAlgorithmError('SEGMENTATION_FLOOD_INPUT_INVALID'); const count = image.width * image.height, alpha = new Uint8Array(count), visited = new Uint8Array(count), queue = new Int32Array(count), start = seed.y * image.width + seed.x, offset = start * 4, color = [image.rgba[offset]!, image.rgba[offset + 1]!, image.rgba[offset + 2]!], limit = tolerance * tolerance * 3; let head = 0, tail = 0; visited[start] = 1; queue[tail++] = start; while (head < tail) {
    const index = queue[head++]!, x = index % image.width, y = Math.floor(index / image.width), p = index * 4, dr = image.rgba[p]! - color[0]!, dg = image.rgba[p + 1]! - color[1]!, db = image.rgba[p + 2]! - color[2]!;
    if (dr * dr + dg * dg + db * db > limit || foreground.rgba[p + 3] === 0)
        continue;
    alpha[index] = foreground.rgba[p + 3]!;
    for (const next of [index - image.width, index - 1, index + 1, index + image.width]) {
        if (next < 0 || next >= count || visited[next] || (next === index - 1 && x === 0) || (next === index + 1 && x === image.width - 1))
            continue;
        const nx = next % image.width, ny = Math.floor(next / image.width);
        if (nx < rect.x || ny < rect.y || nx >= rect.x + rect.width || ny >= rect.y + rect.height)
            continue;
        visited[next] = 1;
        queue[tail++] = next;
    }
} return encode(image.width, image.height, alpha); }
export function warpTemplateMask(templateMaskBytes: Uint8Array, templateBounds: RegistrationBounds, targetWidth: number, targetHeight: number, forward: AffineMatrix, foregroundMaskBytes: Uint8Array) { const template = decode(templateMaskBytes), foreground = decode(foregroundMaskBytes), bounds = validBounds(templateBounds, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER), inverse = invertMatrix(forward); if (foreground.width !== targetWidth || foreground.height !== targetHeight)
    throw segmentationAlgorithmError('SEGMENTATION_INPUT_DIMENSIONS_MISMATCH'); const alpha = new Uint8Array(targetWidth * targetHeight); for (let y = 0; y < targetHeight; y++)
    for (let x = 0; x < targetWidth; x++) {
        const source = transformPoint(inverse, { x: x + 0.5, y: y + 0.5 });
        if (source.x < bounds.x || source.y < bounds.y || source.x >= bounds.x + bounds.width || source.y >= bounds.y + bounds.height)
            continue;
        const mx = Math.min(template.width - 1, Math.max(0, Math.floor((source.x - bounds.x) / bounds.width * template.width))), my = Math.min(template.height - 1, Math.max(0, Math.floor((source.y - bounds.y) / bounds.height * template.height))), value = template.rgba[(my * template.width + mx) * 4 + 3]!, fg = foreground.rgba[(y * targetWidth + x) * 4 + 3]!;
        alpha[y * targetWidth + x] = Math.round(value * fg / 255);
    } return encode(targetWidth, targetHeight, alpha); }
export function importedMask(bytes: Uint8Array, width: number, height: number) { const image = decode(bytes); if (image.width !== width || image.height !== height)
    throw segmentationAlgorithmError('SEGMENTATION_USER_MASK_DIMENSIONS_INVALID'); return encode(width, height, extractAlpha(image.rgba)); }
export function combineMasks(inputs: Uint8Array[], operation: 'union' | 'intersect' | 'subtract') { if (inputs.length < 2)
    throw segmentationAlgorithmError('SEGMENTATION_COMBINE_INPUT_REQUIRED'); const images = inputs.map(decode), first = images[0]!; if (images.some((entry) => entry.width !== first.width || entry.height !== first.height))
    throw segmentationAlgorithmError('SEGMENTATION_INPUT_DIMENSIONS_MISMATCH'); const alpha = extractAlpha(first.rgba); for (let n = 1; n < images.length; n++) {
    const next = extractAlpha(images[n]!.rgba);
    for (let i = 0; i < alpha.length; i++)
        alpha[i] = operation === 'union' ? Math.max(alpha[i]!, next[i]!) : operation === 'intersect' ? Math.min(alpha[i]!, next[i]!) : Math.max(0, alpha[i]! - next[i]!);
} return encode(first.width, first.height, alpha); }
export function replayEdits(baseBytes: Uint8Array, commands: EditCommand[], appliedCount: number) { const image = decode(baseBytes), alpha = extractAlpha(image.rgba); if (!Number.isInteger(appliedCount) || appliedCount < 0 || appliedCount > commands.length || new Set(commands.map((entry) => entry.commandId)).size !== commands.length)
    throw segmentationAlgorithmError('SEGMENTATION_EDIT_HISTORY_INVALID'); for (const command of commands.slice(0, appliedCount)) {
    if (!command.commandId || !['brush', 'eraser'].includes(command.kind) || !Number.isInteger(command.radius) || command.radius < 1 || command.radius > 256 || !Array.isArray(command.points) || command.points.length < 1)
        throw segmentationAlgorithmError('SEGMENTATION_EDIT_COMMAND_INVALID');
    for (const point of command.points) {
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y))
            throw segmentationAlgorithmError('SEGMENTATION_EDIT_POINT_INVALID');
        const minX = Math.max(0, Math.floor(point.x - command.radius)), maxX = Math.min(image.width - 1, Math.ceil(point.x + command.radius)), minY = Math.max(0, Math.floor(point.y - command.radius)), maxY = Math.min(image.height - 1, Math.ceil(point.y + command.radius));
        for (let y = minY; y <= maxY; y++)
            for (let x = minX; x <= maxX; x++)
                if ((x + 0.5 - point.x) ** 2 + (y + 0.5 - point.y) ** 2 <= command.radius ** 2)
                    alpha[y * image.width + x] = command.kind === 'brush' ? 255 : 0;
    }
} return encode(image.width, image.height, alpha); }
function encode(width: number, height: number, alpha: Uint8Array): SemanticMaskOutput { const rgba = new Uint8Array(width * height * 4); let transparent = 0, semitransparent = 0, opaque = 0; for (let i = 0; i < alpha.length; i++) {
    rgba.set([255, 255, 255, alpha[i]!], i * 4);
    if (alpha[i] === 0)
        transparent++;
    else if (alpha[i] === 255)
        opaque++;
    else
        semitransparent++;
} return { pngBytes: encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba }), width, height, alphaHash: hashBytes(alpha), stats: { transparent, semitransparent, opaque } }; }
function decode(bytes: Uint8Array) { try {
    return decodeStrictRgbaPng(bytes, { alphaMode: 'straight', maxDecodedBytes: 64 * 1024 * 1024, rejectColorInterpretationMetadata: true });
}
catch {
    throw segmentationAlgorithmError('SEGMENTATION_IMAGE_INVALID');
} }
function extractAlpha(rgba: Uint8Array) { const alpha = new Uint8Array(rgba.length / 4); for (let i = 0; i < alpha.length; i++)
    alpha[i] = rgba[i * 4 + 3]!; return alpha; }
function validBounds(value: RegistrationBounds, width: number, height: number) { if (!value || ![value.x, value.y, value.width, value.height].every(Number.isFinite) || value.width <= 0 || value.height <= 0 || value.x < 0 || value.y < 0 || value.x + value.width > width || value.y + value.height > height)
    throw segmentationAlgorithmError('SEGMENTATION_BOUNDS_INVALID'); return { ...value }; }
export function segmentationAlgorithmError(code: string): Error & {
    code: string;
} { return Object.assign(new Error(code), { code }); }

