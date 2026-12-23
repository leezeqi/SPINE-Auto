import { TEMPLATE_REFERENCE_FRAME_OVERRIDES } from '../template-profiles/definitions.ts';

/** Preserve an explicit source-pose calibration; coverage scores cannot override it. */
export function satisfiesStructuralReference(templateId: string, frame: { animation: string; timeMicros: number; colorSha256: string }): boolean {
  const pin = TEMPLATE_REFERENCE_FRAME_OVERRIDES[templateId as keyof typeof TEMPLATE_REFERENCE_FRAME_OVERRIDES];
  return !pin || frame.animation === pin.animation && frame.timeMicros === pin.timeMicros && frame.colorSha256 === pin.colorSha256;
}

export function automaticFrameCanvas(templateId: string) {
  return { width: 512, height: 512, padding: templateId in TEMPLATE_REFERENCE_FRAME_OVERRIDES ? 26 : 30 };
}
