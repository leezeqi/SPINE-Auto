// What a drawing model can be asked for besides the picture's shape: how many pixels it draws, and how carefully.
// As the models' DMXAPI pages state it (read 2026-12-02). Only models one-click reskin can use are listed;
// the others are sent what they always were. Pure module: the page offers it, the Host checks it, the request codec sends it.
export const IMAGE_RESOLUTIONS = ['1K', '2K', '4K'] as const;
export const IMAGE_QUALITIES = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ImageResolution = (typeof IMAGE_RESOLUTIONS)[number];
export type ImageQuality = (typeof IMAGE_QUALITIES)[number];
export type ImageShape = '1024x1024' | '1536x1024' | '1024x1536';
export type ImageDetail = { resolution?: ImageResolution; quality: ImageQuality };
export type ImageDetailOptions = { resolutions: ImageResolution[]; qualities: ImageQuality[] };

const GPT_QUALITIES: ImageQuality[] = ['auto', 'low', 'medium', 'high'];
/**
 * 4K is left out where it cannot be received: the Gemini and Agnes ones are above the 16 million pixels the Host takes,
 * and WAND's page does not say which width and height it stands for.
 */
const OPTIONS: Array<[RegExp, ImageResolution[], ImageQuality[]?]> = [
  [/^gpt-image-1\.5$/u, ['1K'], GPT_QUALITIES],
  [/^gpt-image-2(?:-(?:ssvip|03))?$/u, ['1K', '2K', '4K'], GPT_QUALITIES],
  [/^gpt-image-2\.[56]-/u, ['1K', '2K', '4K'], [...GPT_QUALITIES, 'xhigh', 'max']],
  [/^doubao-seedream-(?:5\.0-lite$|4-5-)/u, ['2K', '4K']],
  [/^doubao-seedream-4-0-/u, ['1K', '2K', '4K']],
  [/^doubao-seedream-5-/u, ['1K', '2K']],
  [/^gemini-(?:2\.5-flash|3\.1-flash-lite)-image(?:-ssvip)?$/u, ['1K']],
  [/^gemini-/u, ['1K', '2K']],
  [/^(?:MiniMax-H3-Image|hy-image-v3\.5-)/u, ['1K', '2K', '4K']],
  [/^(?:wand-vega-image-|wan2\.7-image|qwen-image-2\.1-|agnes-image-2\.5-)/u, ['1K', '2K']],
];

export function imageDetailOptions(remoteModelId: string): ImageDetailOptions {
  const found = OPTIONS.find(([pattern]) => pattern.test(remoteModelId.trim()));
  return { resolutions: [...(found?.[1] ?? [])], qualities: [...(found?.[2] ?? [])] };
}

/** Width and height for a landscape picture, and the side of a square one. */
const PIXELS: Record<ImageResolution, { wide: [number, number]; square: number }> = {
  '1K': { wide: [1536, 1024], square: 1024 },
  '2K': { wide: [2496, 1664], square: 2048 },
  // As much as GPT Image draws (8 294 400 pixels) in multiples of 16.
  '4K': { wide: [3504, 2336], square: 2880 },
};
const GEMINI_WIDE: Partial<Record<ImageResolution, [number, number]>> = { '1K': [1264, 848], '2K': [2528, 1696] };
const GEMINI_NB3_WIDE: Partial<Record<ImageResolution, [number, number]>> = { '1K': [1248, 832], '2K': [2496, 1664] };

/** The width and height this model draws a picture of that shape in, as "WxH". */
export function imagePixels(remoteModelId: string, shape: ImageShape, resolution: ImageResolution): string {
  if (shape === '1024x1024') return `${PIXELS[resolution].square}x${PIXELS[resolution].square}`;
  const wide = (remoteModelId.startsWith('gemini-nano-banana-3') && GEMINI_NB3_WIDE[resolution])
    || (remoteModelId.startsWith('gemini-') && GEMINI_WIDE[resolution])
    || (resolution === '1K' && /^(?:doubao-seedream-4-0-|agnes-image-)/u.test(remoteModelId) && [1248, 832]) || PIXELS[resolution].wide;
  return shape === '1536x1024' ? `${wide[0]}x${wide[1]}` : `${wide[1]}x${wide[0]}`;
}

/** The nearest the model can do to what was last chosen: a lower resolution before a higher one, else 自动. */
export function nearestImageDetail(options: Partial<ImageDetailOptions>, wanted: ImageDetail): ImageDetail {
  const resolutions = options.resolutions ?? [], at = IMAGE_RESOLUTIONS.indexOf(wanted.resolution ?? '2K');
  const below = resolutions.filter((entry) => IMAGE_RESOLUTIONS.indexOf(entry) <= at).at(-1), resolution = below ?? resolutions[0];
  return { ...(resolution ? { resolution } : {}), quality: options.qualities?.includes(wanted.quality) ? wanted.quality : 'auto' };
}
