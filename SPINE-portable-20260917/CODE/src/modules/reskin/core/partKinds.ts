// What kind of part each region is. Shipped templates have hand-made rules; for an uploaded one `TemplateRigProfile`
// fuses skeleton bone topology, constrained world coordinates, blend-mode usage, and morphology tokens.
import type { StaticTemplate, TemplatePartKind, TemplateRigProfile } from '../../template-index/staticTemplateContracts.ts';
import type { SkelDoc } from '../skel/codec.ts';
import { canWiden, isHead, isOrnament } from './bodyParts.ts';
import { classifyParts, laneOfKind } from './classify.ts';
import { buildTemplateRigProfile, projectRulesFromRigProfile } from './rigProfiler.ts';

export { laneOfKind };
export const PART_KINDS: TemplatePartKind[] = ['body', 'head', 'limb', 'ornament', 'weapon', 'mount', 'effect'];

export function partKindsOf(template: StaticTemplate): Record<string, TemplatePartKind> {
  return Object.fromEntries(classifyParts(template).map(({ regionName, lane }): [string, TemplatePartKind] => [regionName,
    lane !== 'character' ? lane : isHead(template, regionName) ? 'head' : isOrnament(template, regionName) ? 'ornament' : canWiden(template, regionName) ? 'body' : 'limb']));
}

export function guessIdleAnimation(names: string[]): string {
  return names.find((name) => name === 'idle') ?? names.find((name) => /idle/iu.test(name)) ?? names.find((name) => /daiji|待机|stand|zhanli|站立|wait/iu.test(name)) ?? names[0] ?? '';
}

/** Full multi-source pre-calibration used on template upload / batch migration. */
export function calibrateTemplateDraft(template: StaticTemplate, doc: SkelDoc): {
  kinds: Record<string, TemplatePartKind>;
  labels: Record<string, string>;
  idleAnimation: string;
  idleReferenceTime: number;
  faces: 'right' | 'left' | 'other';
  rigProfile: TemplateRigProfile;
} {
  const rigProfile = buildTemplateRigProfile({ template, doc });
  const projected = projectRulesFromRigProfile(template, rigProfile);
  return { ...projected, rigProfile };
}

export function guessPartKinds(template: StaticTemplate, doc: SkelDoc): Record<string, TemplatePartKind> {
  return calibrateTemplateDraft(template, doc).kinds;
}
