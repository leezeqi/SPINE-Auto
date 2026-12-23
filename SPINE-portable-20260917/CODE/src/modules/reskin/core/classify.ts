import type { StaticTemplate, TemplateOriginalPart, TemplatePartKind } from '../../template-index/staticTemplateContracts.ts';
import type { ReskinLane, ReskinPart, ReskinPreset } from './contracts.ts';
import { overrideLane, prefixLane } from './presetOverrides.ts';
import { RESKIN_PRESETS } from './presets.generated.ts';

function isPureEffectUses(part: TemplateOriginalPart): boolean {
  if (part.attachmentUses.length === 0) return true;
  const hasNormal = part.attachmentUses.some((use) => use.blendMode === null || use.blendMode === 'normal');
  if (hasNormal) return false;
  return part.attachmentUses.every((use) => (
    use.blendMode === 'additive' || use.blendMode === 'screen' || use.blendMode === 'multiply'
  ));
}

/** Priority: hand rule > effect folder prefix > template Profile lane > pure effect blend > character. */
export function resolveLane(templateId: string, part: TemplateOriginalPart, profileLane: ReskinLane | null): ReskinLane {
  return overrideLane(templateId, part.regionName)
    ?? prefixLane(part.regionName)
    ?? profileLane
    ?? (isPureEffectUses(part) && part.attachmentUses.length > 0 ? 'effect' : 'character');
}

/** What was found out about this version of the template beforehand: by the preset script for a shipped one, when it was saved for an uploaded one. */
export function presetOf(template: StaticTemplate): ReskinPreset | null {
  if (template.custom) return { templateVersion: template.version, profileLanes: {}, selfCheck: template.custom.selfCheck, weapon: template.custom.weapon };
  const preset = RESKIN_PRESETS[template.templateId];
  return preset && preset.templateVersion === template.version ? preset : null;
}

/** The animation whose first frame (or `idleReferenceTime`) is the template's pose. */
export function idleAnimationOf(template: StaticTemplate): string {
  const names = template.runtimeSets[0].animations.map((animation) => animation.name);
  const wanted = template.custom?.rigProfile?.idleAnimation ?? template.custom?.idleAnimation ?? 'idle';
  return names.includes(wanted) ? wanted : names[0] ?? '';
}

/** Reference timestamp (seconds) inside `idleAnimationOf(template)` used as the canonical reskin pose frame. */
export function idleReferenceTimeOf(template: StaticTemplate): number {
  const t = template.custom?.rigProfile?.idleReferenceTime ?? template.custom?.idleReferenceTime ?? 0;
  return Number.isFinite(t) && t >= 0 ? t : 0;
}

const LANE_OF_KIND: Record<TemplatePartKind, ReskinLane> = { body: 'character', head: 'character', limb: 'character', ornament: 'character', weapon: 'weapon', mount: 'mount', effect: 'effect' };
export const laneOfKind = (kind: TemplatePartKind): ReskinLane => LANE_OF_KIND[kind];

export function classifyParts(template: StaticTemplate): ReskinPart[] {
  const runtime = template.runtimeSets[0];
  const profileLanes = presetOf(template)?.profileLanes ?? {};
  const kinds = template.custom?.kinds;
  const rigRoles = template.custom?.rigProfile?.partRoles;
  const files = new Map(template.files.map((file) => [file.relativePath, file]));
  return runtime.parts.map((part) => {
    const file = part.originalRelativePath ? files.get(part.originalRelativePath) : undefined;
    const usable = file && file.width === part.region.originalWidth && file.height === part.region.originalHeight;
    const unused = rigRoles?.[part.regionName]?.isUnused === true;
    const lane: ReskinLane = unused
      ? 'effect'
      : kinds
        ? laneOfKind(kinds[part.regionName] ?? 'effect')
        : resolveLane(template.templateId, part, profileLanes[part.regionName] ?? null);
    return {
      regionName: part.regionName,
      lane,
      region: part.region,
      originalRelativePath: usable ? part.originalRelativePath : null,
    };
  });
}

export function isTemplateReskinReady(template: StaticTemplate): boolean {
  return presetOf(template)?.selfCheck.ok === true;
}
