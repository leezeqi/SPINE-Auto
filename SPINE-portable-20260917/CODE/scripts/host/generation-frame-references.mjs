import { canonicalJson } from '../../src/modules/contracts/canonical.ts';
import { hashBytes, workspaceHash } from '../../src/modules/workspace-kernel/contracts.ts';
import { decodeStrictRgbaPng } from '../../src/modules/image-processing/pngCodec.ts';
import { generationReferencesId, parseGenerationFrameReferences } from '../../src/modules/frame-capture/generationReferences.ts';
import { templateReferenceObjects } from '../../src/modules/template-profiles/referenceObjects.ts';
import { readCurrentRoleProductionRecord } from '../../src/modules/workspace-records/roleProductionRecords.ts';

export function readGenerationFrameReferences(kernel, projectId, capture) {
  const value = readCurrentRoleProductionRecord(kernel, { entityType: 'GenerationFrameReferences', entityId: generationReferencesId(projectId, capture.revision), scopeId: projectId });
  if (!value) return null;
  const parsed = parseGenerationFrameReferences(value.payload);
  if (parsed.sourceColorSha256 !== capture.artifacts.color.sha256 || parsed.templateId !== capture.captureSpec.templateId) throw new Error('GENERATION_REFERENCE_SOURCE_STALE');
  return parsed;
}

export function readPinnedCharacterGenerationReference(kernel, plan, frame, required) {
  const frozen = frame?.generationReferences;
  const fail = (code) => { throw Object.assign(new Error(code), { code }); };
  if (!frozen) {
    if (required) fail('PRODUCTION_SEPARATED_REFERENCE_REQUIRED');
    return null; // Legacy offline fixtures only; never a Provider fallback.
  }
  const current = readGenerationFrameReferences(kernel, plan.projectId, frame.capture);
  if (!current || canonicalJson(current) !== canonicalJson(frozen)
    || frozen.projectId !== plan.projectId || frozen.profileRevision !== plan.profileRevision
    || frozen.sourceCaptureRevision !== frame.capture.revision) fail('PRODUCTION_SEPARATED_REFERENCE_STALE');
  kernel.readPinnedArtifact(frozen.character.artifact);
  kernel.readPinnedArtifact(frozen.evidence);
  return { artifact: frozen.character.artifact, revision: frozen.revision };
}

export function prepareGenerationFrameReferences({ kernel, profile, projectId, capture, bundle }) {
  const objects = templateReferenceObjects(profile), artifacts = [];
  const store = (bytes, mediaType) => { const sha256 = hashBytes(bytes); artifacts.push({ bytes, mediaType }); return { artifactRef: `cas:${sha256}`, sha256, mediaType, byteLength: bytes.length }; };
  const decoded = new Map();
  const validateCapture = (frame) => {
    if (!frame || frame.schemaVersion !== 'frame-capture-result-1') throw new Error('GENERATION_REFERENCE_CAPTURE_INVALID');
    const { captureHash, ...core } = frame;
    for (const key of ['color', 'alpha', 'slotId']) {
      const item = frame[key]; if (!item || item.mimeType !== 'image/png' || typeof item.bytes !== 'string' || item.bytes.length > 16 * 1024 * 1024) throw new Error('GENERATION_REFERENCE_CAPTURE_INVALID');
      const bytes = Buffer.from(item.bytes, 'base64'); if (hashBytes(bytes) !== item.sha256 || bytes.length !== item.byteLength) throw new Error('GENERATION_REFERENCE_PIXEL_HASH_INVALID');
      const image = decodeStrictRgbaPng(bytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
      if (image.width !== capture.captureSpec.canvas.width || image.height !== capture.captureSpec.canvas.height) throw new Error('GENERATION_REFERENCE_CANVAS_INVALID');
      decoded.set(item.sha256, image); const { bytes: _bytes, ...metadata } = item; core[key] = metadata;
    }
    if (captureHash !== hashBytes(Buffer.from(canonicalJson(core)))) throw new Error('GENERATION_REFERENCE_CAPTURE_HASH_INVALID');
    const spec = frame.spec, original = capture.captureSpec;
    if (spec.templateId !== profile.templateId || spec.animationName !== original.animationName || spec.effectiveTimeMicros !== original.timeMicros || spec.loop !== original.loop || spec.skinName !== original.skinName || canonicalJson(spec.canvas) !== canonicalJson(original.canvas)) throw new Error('GENERATION_REFERENCE_POSE_INVALID');
    return core;
  };
  const sourceEvidence = validateCapture(bundle.structure);
  if (bundle.structure.spec.hiddenSlotIndices.length || bundle.structure.color.sha256 !== capture.artifacts.color.sha256 || bundle.structure.slotId.sha256 !== capture.artifacts.slotId?.sha256) throw new Error('GENERATION_REFERENCE_SOURCE_MISMATCH');
  kernel.readPinnedArtifact(capture.artifacts.color); kernel.readPinnedArtifact(capture.artifacts.slotId);
  const expectedWeaponSlots = new Set(objects.flatMap((object) => object.useIds).flatMap((id) => {
    const match = /^([^/]+)\/(\d+)\/(.+)$/u.exec(id); if (!match) throw new Error('GENERATION_REFERENCE_USE_INVALID');
    const index = Number(match[2]), name = match[3]; return bundle.structure.drawOrder.some((slot) => slot.slotIndex === index && slot.attachmentName === name && slot.visible) ? [index] : [];
  }));
  const characterEvidence = validateCapture(bundle.character);
  if (bundle.character.spec.framing !== 'full-skeleton' || canonicalJson(bundle.character.spec.hiddenSlotIndices) !== canonicalJson([...expectedWeaponSlots].sort((a, b) => a - b)) || canonicalJson(bundle.character.bones) !== canonicalJson(bundle.structure.bones) || canonicalJson(bundle.character.localBounds) !== canonicalJson(bundle.structure.localBounds)) throw new Error('GENERATION_REFERENCE_CHARACTER_SCOPE_INVALID');
  const slotCounts = (frame) => { const image = decoded.get(frame.slotId.sha256), counts = new Map(); for (let i = 0; i < image.rgba.length; i += 4) if (image.rgba[i + 3]) { const slot = image.rgba[i] + (image.rgba[i + 1] << 8) + (image.rgba[i + 2] << 16) - 1; counts.set(slot, (counts.get(slot) ?? 0) + 1); } return counts; };
  const characterCounts = slotCounts(bundle.character);
  for (const [slot, count] of slotCounts(bundle.structure)) if (!expectedWeaponSlots.has(slot) && (characterCounts.get(slot) ?? 0) < count) throw new Error('GENERATION_REFERENCE_CHARACTER_PIXELS_LOST');
  for (const slot of characterCounts.keys()) if (expectedWeaponSlots.has(slot)) throw new Error('GENERATION_REFERENCE_WEAPON_IN_CHARACTER');
  if (!Array.isArray(bundle.weapons) || bundle.weapons.length !== objects.length) throw new Error('GENERATION_REFERENCE_OBJECTS_INVALID');
  const weaponEvidence = [];
  const weapons = objects.map((object) => {
    const entry = bundle.weapons.find((item) => item.object.objectId === object.objectId);
    if (!entry || canonicalJson([...entry.object.componentIds].sort()) !== canonicalJson(object.componentIds) || canonicalJson([...entry.object.useIds].sort()) !== canonicalJson(object.useIds)) throw new Error('GENERATION_REFERENCE_OBJECTS_INVALID');
    const active = (useId) => { const [, , index, name] = /^([^/]+)\/(\d+)\/(.+)$/u.exec(useId); return bundle.structure.drawOrder.some((slot) => slot.slotIndex === Number(index) && slot.attachmentName === name && slot.visible); };
    const missingComponentIds = object.componentIds.filter((id) => !profile.deliveryComponents.find((component) => component.componentId === id).useIds.some((useId) => object.useIds.includes(useId) && active(useId)));
    if (canonicalJson([...entry.missingComponentIds].sort()) !== canonicalJson(missingComponentIds) || Boolean(entry.capture) === Boolean(missingComponentIds.length)) throw new Error('GENERATION_REFERENCE_COMPLETENESS_INVALID');
    if (!entry.capture) return { ...object, useIds: undefined, missingComponentIds, artifact: null, captureHash: null };
    const evidence = validateCapture(entry.capture); weaponEvidence.push({ objectId: object.objectId, captureHash: entry.capture.captureHash, evidence });
    const allowed = new Set(object.useIds.filter(active).map((id) => Number(id.split('/')[1])));
    const hidden = bundle.structure.drawOrder.map((slot) => slot.slotIndex).filter((slot) => !allowed.has(slot)).sort((a, b) => a - b);
    if (entry.capture.spec.framing !== 'full-skeleton' || canonicalJson(entry.capture.spec.hiddenSlotIndices) !== canonicalJson(hidden) || canonicalJson(entry.capture.bones) !== canonicalJson(bundle.structure.bones) || canonicalJson(entry.capture.localBounds) !== canonicalJson(bundle.structure.localBounds)) throw new Error('GENERATION_REFERENCE_WEAPON_SCOPE_INVALID');
    for (const slot of slotCounts(entry.capture).keys()) if (!allowed.has(slot)) throw new Error('GENERATION_REFERENCE_CHARACTER_IN_WEAPON');
    return { ...object, useIds: undefined, missingComponentIds, artifact: store(Buffer.from(entry.capture.color.bytes, 'base64'), 'image/png'), captureHash: entry.capture.captureHash };
  }).map(({ useIds: _uses, ...entry }) => entry);
  const core = { schemaVersion: 'generation-frame-references-1', bundleId: generationReferencesId(projectId, capture.revision), projectId, templateId: profile.templateId, profileRevision: profile.profileRevision,
    sourceCaptureRevision: capture.revision, sourceColorSha256: capture.artifacts.color.sha256,
    character: { artifact: store(Buffer.from(bundle.character.color.bytes, 'base64'), 'image/png'), captureHash: bundle.character.captureHash }, weapons,
    evidence: store(Buffer.from(JSON.stringify({ sourceCaptureRevision: capture.revision, sourceCaptureHash: bundle.structure.captureHash, sourceEvidence, characterCaptureHash: bundle.character.captureHash, characterEvidence, weaponEvidence })), 'application/json') };
  return { value: parseGenerationFrameReferences({ ...core, revision: workspaceHash(core) }), artifacts };
}
