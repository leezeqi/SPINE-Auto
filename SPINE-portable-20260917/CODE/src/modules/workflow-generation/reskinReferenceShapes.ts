// The fixed reference shapes of each one-click reskin request, shared by the browser and the Host: position
// by position, which role and source each image may have; optional positions may be left out. The model
// takes at most 4 images, so no request is longer.
export type ReskinOutputKind = 'reskin-sheet' | 'reskin-sheet-free' | 'reskin-weapon' | 'reskin-design' | 'reskin-pose' | 'reskin-pose-master' | 'reskin-appendages' | 'reskin-paperdoll' | 'reskin-exploded';
type ReskinSlot = { accepts: Array<[role: string, sourceKind: string]>; optional?: true };

const CHARACTER_OR_DESIGN: ReskinSlot = { accepts: [['reskin-target-character', 'uploaded'], ['reskin-design-sheet', 'generated']] };
const DESIGN_OR_COMPANION: ReskinSlot = { accepts: [['reskin-design-sheet', 'generated'], ['reskin-target-companion', 'uploaded']] };
const CHARACTER_DESIGN_OR_COMPANION: ReskinSlot = {
  accepts: [
    ['reskin-target-character', 'uploaded'],
    ['reskin-design-sheet', 'generated'],
    ['reskin-target-companion', 'uploaded'],
  ],
};
const GUIDE: ReskinSlot = { accepts: [['reskin-assembly-guide', 'composed']] };
const MANNEQUIN_GUIDE: ReskinSlot = { accepts: [['reskin-mannequin-guide', 'composed']] };
const POSE_IMAGE: ReskinSlot = { accepts: [['reskin-pose-image', 'generated']] };
const PART_REFERENCE: ReskinSlot = { accepts: [['reskin-part-reference', 'uploaded']], optional: true };
/** The user's reference picture for the pieces being redrawn takes the style anchor's place. */
const PART_REFERENCE_OR_ANCHOR: ReskinSlot = { accepts: [['reskin-part-reference', 'uploaded'], ['reskin-style-anchor', 'composed']], optional: true };
const PARTS_SHEET: ReskinSlot = { accepts: [['reskin-parts-sheet', 'composed']] };

/** Every shape a kind may have; a request must fit one of them. */
export const RESKIN_REFERENCE_SHAPES: Record<ReskinOutputKind, ReskinSlot[][]> = {
  'reskin-design': [[{ accepts: [['reskin-target-character', 'uploaded']] }, { accepts: [['reskin-target-weapon', 'uploaded']], optional: true }, PART_REFERENCE]],
  // The template in its pose as it is (plus optional current pose attempt for local editing), who to draw in it (design sheet, uploaded character when design is skipped, or explicit companion reference), and an optional user adjustment reference or original-character style anchor.
  'reskin-pose': [[GUIDE, { ...POSE_IMAGE, optional: true }, CHARACTER_DESIGN_OR_COMPANION, PART_REFERENCE_OR_ANCHOR]],
  // Costume-free anatomical rig mannequin guide (+ optional current pose attempt for local editing) + approved 3-view design sheet (or uploaded character) -> Pose Master.
  'reskin-pose-master': [[MANNEQUIN_GUIDE, { ...POSE_IMAGE, optional: true }, CHARACTER_OR_DESIGN, PART_REFERENCE_OR_ANCHOR]],
  // Step 3A: unbroken root-to-tip continuous soft appendages (BACK HAIR, CAPE, L/R RIBBON) & standalone WEAPON sheet.
  'reskin-appendages': [
    [PARTS_SHEET, POSE_IMAGE, CHARACTER_OR_DESIGN, { accepts: [['reskin-target-weapon', 'uploaded'], ['reskin-part-reference', 'uploaded']], optional: true }],
  ],
  // Step 3B: pose-anchored anatomical exploded paper-doll torso & limbs sheet (known translation offsets + spherical joint caps).
  'reskin-paperdoll': [
    [PARTS_SHEET, POSE_IMAGE, CHARACTER_OR_DESIGN, PART_REFERENCE_OR_ANCHOR],
  ],
  'reskin-sheet': [
    [PARTS_SHEET, CHARACTER_DESIGN_OR_COMPANION, { ...GUIDE, optional: true }, PART_REFERENCE_OR_ANCHOR],
    // The pose image shows how the pieces fit together, so the guide is not sent with it.
    [PARTS_SHEET, { accepts: [['reskin-pose-image', 'generated']] }, DESIGN_OR_COMPANION, PART_REFERENCE_OR_ANCHOR],
    // Back/side view sheets without a dedicated per-view pose lead with the 3-view design sheet and keep the front pose image as secondary style/color reference.
    [PARTS_SHEET, DESIGN_OR_COMPANION, { accepts: [['reskin-pose-image', 'generated']] }, PART_REFERENCE_OR_ANCHOR],
  ],
  // Free-shape mode: when an approved pose image is present it leads (authoritative for visible appearance/silhouette),
  // with the design sheet (or explicit companion reference) filling in occluded/unseen details; legacy [sheet, design, pose] order remains accepted.
  'reskin-sheet-free': [
    [PARTS_SHEET, CHARACTER_DESIGN_OR_COMPANION, { ...GUIDE, optional: true }, PART_REFERENCE_OR_ANCHOR],
    [PARTS_SHEET, { accepts: [['reskin-pose-image', 'generated']] }, DESIGN_OR_COMPANION, PART_REFERENCE_OR_ANCHOR],
    [PARTS_SHEET, DESIGN_OR_COMPANION, { accepts: [['reskin-pose-image', 'generated']] }, PART_REFERENCE_OR_ANCHOR],
  ],
  // Standalone exploded free-form parts sheet generated purely from the design sheet / character (+ optional weapon / reference).
  'reskin-exploded': [[CHARACTER_OR_DESIGN, { accepts: [['reskin-target-weapon', 'uploaded']], optional: true }, PART_REFERENCE]],
  'reskin-weapon': [[
    { accepts: [['reskin-weapon-canvas', 'composed']] }, { accepts: [['reskin-target-weapon', 'uploaded']], optional: true },
    CHARACTER_OR_DESIGN, GUIDE,
  ]],
};

export const RESKIN_OUTPUT_KINDS = Object.keys(RESKIN_REFERENCE_SHAPES) as ReskinOutputKind[];
export const RESKIN_REFERENCE_ROLES: string[] = [...new Set(Object.values(RESKIN_REFERENCE_SHAPES).flat(2).flatMap((slot) => slot.accepts.map(([role]) => role)))];

export function isReskinOutputKind(kind: string): kind is ReskinOutputKind {
  return (RESKIN_OUTPUT_KINDS as string[]).includes(kind);
}

function fitsShape(shape: ReskinSlot[], references: Array<{ roles: string[]; sourceKind: string }>): boolean {
  let at = 0;
  for (const slot of shape) {
    const reference = references[at];
    const fits = Boolean(reference) && reference.roles.length === 1 && slot.accepts.some(([role, sourceKind]) => reference.roles[0] === role && reference.sourceKind === sourceKind);
    if (fits) at += 1;
    else if (!slot.optional) return false;
  }
  return at === references.length;
}

/** True when the references, in their order, fit one of the kind's shapes: one role each, right role and source at each position. */
export function fitsReskinShape(outputKind: ReskinOutputKind, references: Array<{ roles: string[]; sourceKind: string }>): boolean {
  return RESKIN_REFERENCE_SHAPES[outputKind].some((shape) => fitsShape(shape, references));
}

/** The order each kind sends its roles in, whichever of its shapes it uses. */
const ROLE_ORDER: Record<ReskinOutputKind, string[]> = {
  'reskin-design': ['reskin-target-character', 'reskin-target-weapon', 'reskin-part-reference'],
  'reskin-pose': ['reskin-assembly-guide', 'reskin-pose-image', 'reskin-design-sheet', 'reskin-target-companion', 'reskin-target-character', 'reskin-part-reference', 'reskin-style-anchor'],
  'reskin-pose-master': ['reskin-mannequin-guide', 'reskin-pose-image', 'reskin-design-sheet', 'reskin-target-character', 'reskin-part-reference', 'reskin-style-anchor'],
  'reskin-appendages': ['reskin-parts-sheet', 'reskin-pose-image', 'reskin-design-sheet', 'reskin-target-character', 'reskin-target-weapon', 'reskin-part-reference'],
  'reskin-paperdoll': ['reskin-parts-sheet', 'reskin-pose-image', 'reskin-design-sheet', 'reskin-target-character', 'reskin-part-reference', 'reskin-style-anchor'],
  'reskin-sheet': ['reskin-parts-sheet', 'reskin-pose-image', 'reskin-target-character', 'reskin-design-sheet', 'reskin-target-companion', 'reskin-assembly-guide', 'reskin-part-reference', 'reskin-style-anchor'],
  'reskin-sheet-free': ['reskin-parts-sheet', 'reskin-pose-image', 'reskin-target-character', 'reskin-design-sheet', 'reskin-target-companion', 'reskin-assembly-guide', 'reskin-part-reference', 'reskin-style-anchor'],
  'reskin-exploded': ['reskin-design-sheet', 'reskin-target-character', 'reskin-target-weapon', 'reskin-part-reference'],
  'reskin-weapon': ['reskin-weapon-canvas', 'reskin-target-weapon', 'reskin-target-character', 'reskin-design-sheet', 'reskin-assembly-guide'],
};

/** Where a role goes in the kind's order, for sorting; -1 when it has no place there. */
export function reskinRolePosition(outputKind: ReskinOutputKind, role: string): number {
  return ROLE_ORDER[outputKind].indexOf(role);
}
