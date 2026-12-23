import type { FrameCoverageRequirement } from './planner.ts';

/** A timeline position alone cannot identify the visible view/deformation of a captured frame. */
export function frameRequirementAppliesAt(requirement: FrameCoverageRequirement, frame: { animation: string; timeMicros: number; colorSha256: string }): boolean {
  if (requirement.stateKey === 'attachment-active' && requirement.viewKey === `attachment:${requirement.attachmentUseRefs[0]}`) return true;
  return requirement.calibratedFrames?.some((entry) => entry.animation === frame.animation && entry.timeMicros === frame.timeMicros && entry.colorSha256 === frame.colorSha256) ?? false;
}
