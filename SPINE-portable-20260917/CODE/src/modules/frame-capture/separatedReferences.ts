import type * as PIXI from 'pixi.js';
import type { LoadedSpine38 } from '../spine-runtime/index.ts';
import type { FrameCaptureResult, FrameCaptureSpec } from './contracts.ts';
import { captureSpineFrame } from './browserCapture.ts';
import type { RenderedLayerEvidence } from './visibilityContribution.ts';

export type ReferenceObject = { objectId: string; componentIds: string[]; useIds: string[] };
export type ReferenceComponent = { componentId: string; useIds: string[] };

// Original structure remains authoritative for locating template components.
// Derived generation references are rerendered, never erased from the screenshot.
export async function captureSeparatedSpineReferences(input: {
  loaded: LoadedSpine38; renderer: PIXI.Renderer; spec: FrameCaptureSpec;
  components: ReferenceComponent[]; objects: ReferenceObject[];
  onStructureContributions?: (layers: RenderedLayerEvidence[], deformations: Array<{ slotIndex: number; attachmentName: string | null; vertices: number[] }>) => void;
}): Promise<{ structure: FrameCaptureResult; character: FrameCaptureResult; weapons: Array<{ object: ReferenceObject; capture: FrameCaptureResult | null; missingComponentIds: string[] }> }> {
  if (input.spec.hiddenSlotIndices.length || input.spec.framing) throw new Error('REFERENCE_STRUCTURE_MUST_BE_UNFILTERED');
  if (new Set(input.components.map((entry) => entry.componentId)).size !== input.components.length
    || new Set(input.objects.map((entry) => entry.objectId)).size !== input.objects.length) throw new Error('REFERENCE_OBJECT_IDENTITY_INVALID');
  const owners = new Map<string, string>();
  for (const object of input.objects) {
    if (!object.objectId || !object.componentIds.length || !object.useIds.length || new Set(object.componentIds).size !== object.componentIds.length || new Set(object.useIds).size !== object.useIds.length) throw new Error('REFERENCE_OBJECT_IDENTITY_INVALID');
    const allowed = new Set<string>();
    for (const componentId of object.componentIds) {
      const component = input.components.find((entry) => entry.componentId === componentId);
      if (!component || owners.has(componentId)) throw new Error('REFERENCE_COMPONENT_OWNER_INVALID');
      owners.set(componentId, object.objectId); for (const id of component.useIds) allowed.add(id);
    }
    if (object.useIds.some((id) => !allowed.has(id) || !input.loaded.index.attachments.some((entry) => entry.attachmentId === id))
      || object.componentIds.some((id) => !input.components.find((entry) => entry.componentId === id)!.useIds.some((useId) => object.useIds.includes(useId)))) throw new Error('REFERENCE_OBJECT_USE_INVALID');
  }
  const structure = await captureSpineFrame(input.loaded, input.renderer, { ...input.spec, includeSlotIdMap: true }, input.onStructureContributions);
  const active = (useId: string) => {
    const attachment = input.loaded.index.attachments.find((entry) => entry.attachmentId === useId);
    return attachment && structure.drawOrder.some((slot) => slot.slotIndex === attachment.slotIndex && slot.attachmentName === attachment.name && slot.visible) ? attachment.slotIndex : null;
  };
  const weaponSlots = new Set(input.components.filter((entry) => owners.has(entry.componentId)).flatMap((entry) => entry.useIds.map(active).filter((slot): slot is number => slot !== null)));
  // A shared slot must be classified by its actual active attachment, not by name.
  for (const component of input.components.filter((entry) => !owners.has(entry.componentId))) {
    if (component.useIds.some((id) => { const slot = active(id); return slot !== null && weaponSlots.has(slot); })) throw new Error('REFERENCE_CHARACTER_WEAPON_SLOT_CONFLICT');
  }
  const character = await captureSpineFrame(input.loaded, input.renderer, { ...input.spec, includeSlotIdMap: true, hiddenSlotIndices: [...weaponSlots].sort((a, b) => a - b), framing: 'full-skeleton' });
  const weapons = [];
  for (const object of input.objects) {
    const missingComponentIds = object.componentIds.filter((id) => !input.components.find((entry) => entry.componentId === id)!.useIds.some((useId) => object.useIds.includes(useId) && active(useId) !== null));
    if (missingComponentIds.length) { weapons.push({ object, capture: null, missingComponentIds }); continue; }
    const kept = new Set(object.useIds.map(active).filter((slot): slot is number => slot !== null));
    const hiddenSlotIndices = input.loaded.index.slots.map((slot) => slot.index).filter((index) => !kept.has(index)).sort((a, b) => a - b);
    const capture = await captureSpineFrame(input.loaded, input.renderer, { ...input.spec, includeSlotIdMap: true, hiddenSlotIndices, framing: 'full-skeleton' });
    weapons.push({ object, capture, missingComponentIds });
  }
  return { structure, character, weapons };
}
