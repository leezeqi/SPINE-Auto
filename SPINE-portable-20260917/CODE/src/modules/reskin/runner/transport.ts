import type { StaticTemplate } from '../../template-index/staticTemplateContracts';
import { workflowBlobHash, type WorkflowReferenceInput } from '../../workflow-generation';
import { WORKFLOW_POLL_MS } from '../../workflow-generation/readScheduler';
import { parseFocusedRepaintContext } from '../../workflow-generation/prompts';
import type { ReskinOutputKind } from '../../workflow-generation/reskinReferenceShapes';
import {
  ensureOperationBudgetReservation,
  markBudgetReservationConsumed,
  markBudgetReservationSubmitted,
  markBudgetReservationUnknown,
  normalizeAutoBudgetCap,
  releaseBudgetReservation,
  releaseBudgetReservationBySelector,
  reserveBudgetSlot,
} from '../budgetLedger.ts';
import { classifyParts } from '../core/classify.ts';
import type { ReskinRunRecord, RgbaImage } from '../core/contracts.ts';
import { STUDIO_MID_GRAY_HEX } from '../core/neuralMatting.ts';
import { latestCompanionPose } from '../core/revisions.ts';
import { parseVirtualLrRegionName } from '../core/sharedLrSplit.ts';
import {
  composeOriginalStyleAnchorImage, isReskinStyleLockActive, resolveReskinStylePrompt,
  shouldAttachOriginalStyleAnchorForSheet,
} from '../core/stylePresets.ts';
import { resolveTemplateDnaForPlan } from '../requestPlan.ts';
import { matteRgbaImage } from '../mattingClient';
import { QueueCancelledError, requestConcurrencyPool } from '../scheduler';
import { readSkel } from '../skel/codec.ts';
import { blobKey, getBlob } from '../storage';
import { decodePng } from '../templateFiles';
import {
  companionAiPoseGuideOf, companionTemplateGuideOf, guideOf, poseAiGuideOf,
  protagonistPoseAiGuideOf, protagonistTemplateGuideOf,
} from './capture.ts';
import {
  bytesOf, cancelRequested, cancelledOperations, decodeResult, errorCode, imageCache, isDeleted,
  isRateLimitedCode, notReady, outcomeKnown, persistBlob, persistRun, pngBlob, poseBlob,
  poseMasterMattedBlobKey, projectIdOf, protagonistPrimaryPoseBlob, sleep, spineFilesOf, viewPoseBlob,
} from './state.ts';
import {
  defaultBatchPoller, defaultReskinDeps, MAX_BACKOFF_MS, MAX_TRANSIENT_FAILURES,
  type Outcome, type ReskinModelChoice, type ReskinServiceDeps,
} from './types.ts';

/** Loads (or lazily neural-mattes) the approved 2K Pose Master for Dual-Domain generation and export. */
export async function loadPoseMasterMatted(record: ReskinRunRecord): Promise<RgbaImage> {
  const poseIdx = record.dualDomain?.poseIndex ?? record.pose;
  if (poseIdx == null) throw notReady();
  const mKey = poseMasterMattedBlobKey(record.runId, poseIdx);
  const cached = imageCache.get(mKey);
  if (cached) return cached;
  const stored = await getBlob(mKey);
  if (stored) {
    const decoded = decodePng(await bytesOf(stored));
    imageCache.set(mKey, decoded);
    return decoded;
  }
  const rawBlob = await poseBlob(record, poseIdx);
  if (!rawBlob) throw notReady();
  const raw = await decodeResult(rawBlob);
  const bgHex = record.dualDomain?.backgroundHex ?? record.requests[poseIdx]?.plan.backgroundColor ?? STUDIO_MID_GRAY_HEX;
  const matted = (await matteRgbaImage(raw, { expectedBackgroundHex: bgHex, minSpeckShare: 0.002 })).image;
  await persistBlob(mKey, pngBlob(matted));
  imageCache.set(mKey, matted);
  return matted;
}

export async function dualDomainAppendageReferences(
  record: ReskinRunRecord,
  index: number,
  sheet: Blob,
  reference: Blob,
): Promise<WorkflowReferenceInput[]> {
  const pose = await referenceInput('pose', (await poseBlob(record, record.pose!))!, 'reskin-pose-image', 'generated');
  const character = await characterInput(record, reference);
  const weapon = record.hasWeaponReference ? await getBlob(blobKey.weaponReference(record.runId)) : null;
  return withoutRepeats([
    await referenceInput(`appendages-${index + 1}`, sheet, 'reskin-parts-sheet', 'composed'),
    pose,
    character,
    ...(weapon ? [await referenceInput('weapon-picture', weapon, 'reskin-target-weapon', 'uploaded')] : []),
  ]);
}

export async function recordOriginalStyleAnchorBlob(record: ReskinRunRecord, reference?: Blob | null): Promise<Blob> {
  const refBlob = reference ?? (await getBlob(blobKey.reference(record.runId)))!;
  const decoded = decodePng(await bytesOf(refBlob));
  return pngBlob(composeOriginalStyleAnchorImage(decoded));
}

export function recordHasAiDesign(record: ReskinRunRecord): boolean {
  return record.design != null && !record.requests[record.design]?.uploaded;
}

export function recordHasAiDesignOrPose(record: ReskinRunRecord): boolean {
  return recordHasAiDesign(record) || (record.pose != null && !record.requests[record.pose]?.uploaded);
}

export async function dualDomainPaperDollReferences(
  record: ReskinRunRecord,
  index: number,
  sheet: Blob,
  reference: Blob,
  anchor?: Blob | null,
): Promise<WorkflowReferenceInput[]> {
  const pose = await referenceInput('pose', (await poseBlob(record, record.pose!))!, 'reskin-pose-image', 'generated');
  const character = await characterInput(record, reference);
  const styleActive = isReskinStyleLockActive(record.stylePresetId, record.stylePrompt);
  const effectiveAnchor = anchor ?? (
    shouldAttachOriginalStyleAnchorForSheet({
      styleLockActive: styleActive,
      hasAiDesignOrPose: recordHasAiDesignOrPose(record),
      existingExtraRole: null,
    })
      ? await recordOriginalStyleAnchorBlob(record, reference)
      : null
  );
  return withoutRepeats([
    await referenceInput(`paperdoll-${index + 1}`, sheet, 'reskin-parts-sheet', 'composed'),
    pose,
    character,
    ...(effectiveAnchor ? [await referenceInput(`anchor-${index + 1}`, effectiveAnchor, 'reskin-style-anchor', 'composed')] : []),
  ]);
}

/** The target character for the sheet and weapon requests: the approved design sheet, else the uploaded picture. */
export async function characterInput(record: ReskinRunRecord, reference: Blob): Promise<WorkflowReferenceInput> {
  if (record.design != null) return referenceInput('design', (await getBlob(blobKey.result(record.runId, record.design)))!, 'reskin-design-sheet', 'generated');
  return referenceInput('reference', reference, 'reskin-target-character', 'uploaded');
}

/** A picture the user gives may be one the request already sends; the Host refuses one picture in two roles, so the extra one is left out. */
export function withoutRepeats(references: WorkflowReferenceInput[]): WorkflowReferenceInput[] {
  const extra = (entry: WorkflowReferenceInput) => entry.roles[0] === 'reskin-part-reference' || entry.roles[0] === 'reskin-target-weapon';
  return references.filter((entry) => !extra(entry) || !references.some((other) => other !== entry && other.sha256 === entry.sha256));
}

/**
 * A parts-sheet request: the sheet, who to paint, and how the pieces fit together — the approved pose image (with
 * the design sheet for what it does not show) or else the character and the guide. The user's picture for the
 * pieces being redrawn takes the style anchor's place, as at most 4 images can be sent.
 */
export async function sheetReferences(record: ReskinRunRecord, index: number, sheet: Blob, reference: Blob, template: StaticTemplate, extra: { anchor?: Blob | null; part?: Blob | null }): Promise<WorkflowReferenceInput[]> {
  const start = [await referenceInput(`sheet-${index + 1}`, sheet, 'reskin-parts-sheet', 'composed')];
  const req = record.requests[index];
  const isCompanionTrack = req?.trackRole === 'phantom-completion' || req?.trackRole === 'companion-sheet';
  const companionRefBlob = isCompanionTrack && req?.trackEntityId && record.companionReferenceAssetIds?.includes(req.trackEntityId)
    ? (await getBlob(blobKey.companionReference(record.runId, req.trackEntityId))) ?? null
    : null;
  // An uploaded design sheet or pose image is sent as if drawn here: the request shapes (reskinReferenceShapes.ts) know them so.
  // A pose image goes with a design sheet (or explicit companion reference); with an uploaded one and none, the character picture stands in for it.
  const character = companionRefBlob
    ? await referenceInput(`companion-ref-${req!.trackEntityId}`, companionRefBlob, 'reskin-target-companion', 'uploaded')
    : await characterInput(record, reference);

  let pose: WorkflowReferenceInput | null = null;
  let designLeadsPose = false;
  const isSecondaryViewSheet = !isCompanionTrack && Boolean(
    req?.viewKind && req.viewKind !== 'front' && req.viewKind !== 'local_variant',
  );
  if (isCompanionTrack) {
    // Companion & phantom completion sheets MUST reference that companion's own approved `companion-pose` image, NEVER the protagonist's pose!
    const storedCompPoseIdx = req?.trackEntityId ? record.companionPoses?.[req.trackEntityId] : undefined;
    const validStored = storedCompPoseIdx !== undefined
      && record.requests[storedCompPoseIdx]?.kind === 'pose'
      && record.requests[storedCompPoseIdx]?.status === 'received'
      ? storedCompPoseIdx
      : undefined;
    const fallbackCompPoseIdx = validStored === undefined && req?.trackEntityId
      ? latestCompanionPose(record.requests, record.design, req.trackEntityId) ?? undefined
      : undefined;
    const validCompPose = validStored ?? fallbackCompPoseIdx;
    const compPoseFile = validCompPose !== undefined ? await poseBlob(record, validCompPose) : undefined;
    pose = compPoseFile ? await referenceInput('pose', compPoseFile, 'reskin-pose-image', 'generated') : null;
  } else if (isSecondaryViewSheet) {
    // Back/side view sheets: prefer that exact view's pose panel (from Mode A composite or Mode B per-view pose);
    // otherwise promote the 3-view design sheet to Image 2 (primary authority) and demote front pose to Image 3 (style/color only)!
    const ownViewPoseFile = req?.viewGroupId ? await viewPoseBlob(record, req.viewGroupId) : undefined;
    if (ownViewPoseFile) {
      pose = await referenceInput(`pose-${req!.viewGroupId}`, ownViewPoseFile, 'reskin-pose-image', 'generated');
    } else if (record.pose != null) {
      const frontPoseFile = await protagonistPrimaryPoseBlob(record, record.pose);
      pose = frontPoseFile ? await referenceInput('pose', frontPoseFile, 'reskin-pose-image', 'generated') : null;
      if (pose) designLeadsPose = true;
    }
  } else {
    const primaryPoseFile = record.pose == null ? undefined : await protagonistPrimaryPoseBlob(record, record.pose);
    pose = primaryPoseFile ? await referenceInput('pose', primaryPoseFile, 'reskin-pose-image', 'generated') : null;
  }

  // The same picture twice (a pose image that is the character picture) would be refused: then it goes as without one.
  if (pose && pose.sha256 !== character.sha256) {
    const design = companionRefBlob || character.roles[0] === 'reskin-design-sheet'
      ? character
      : { ...character, imageId: 'design', roles: ['reskin-design-sheet'] as WorkflowReferenceInput['roles'], sourceKind: 'generated' as const };
    // When a back/side sheet has no dedicated back/side pose, promote the 3-view design sheet to Image 2 so it leads
    // and the front pose stays Image 3 (style/color reference only). Otherwise pose leads before design!
    if (designLeadsPose) {
      start.push(design, pose);
    } else {
      start.push(pose, design);
    }
  } else {
    const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
    const dna = resolveTemplateDnaForPlan(template, { doc });
    let guideBlob: Blob;
    if (isCompanionTrack && dna) {
      const comp = (req?.trackEntityId ? dna.companions.find((c) => c.assetId === req.trackEntityId) : undefined) ?? dna.companions[0];
      if (comp) {
        guideBlob = (record.partMode ?? 'template') === 'free'
          ? await companionAiPoseGuideOf(record.runId, template, comp)
          : await companionTemplateGuideOf(record.runId, template, comp);
      } else {
        guideBlob = (record.partMode ?? 'template') === 'free'
          ? await poseAiGuideOf(record.runId, template)
          : await guideOf(record.runId, template);
      }
    } else if (dna && dna.companions.length > 0 && dna.primaryEntity.entityKind === 'humanoid_protagonist') {
      guideBlob = (record.partMode ?? 'template') === 'free'
        ? await protagonistPoseAiGuideOf(record.runId, template)
        : await protagonistTemplateGuideOf(record.runId, template);
    } else {
      guideBlob = (record.partMode ?? 'template') === 'free'
        ? await poseAiGuideOf(record.runId, template)
        : await guideOf(record.runId, template);
    }
    start.push(
      character,
      await referenceInput('guide', guideBlob, 'reskin-assembly-guide', 'composed'),
    );
  }
  let effectivePart = extra.part ?? null;
  const effectiveWeaponPolicy = record.weaponPolicy ?? record.userConfig?.weaponPolicy ?? (record.hasWeaponReference ? 'custom_ref' : 'keep_original');
  if (!effectivePart && record.hasWeaponReference && effectiveWeaponPolicy === 'custom_ref' && !recordHasAiDesign(record)) {
    const dedicatedWeaponRegionsInWave = new Set<string>(
      record.requests
        .filter((r) => r.kind === 'weapon' && r.group === (req?.group ?? 0))
        .flatMap((r) => r.plan.slots.map((s) => parseVirtualLrRegionName(s.regionName)?.baseRegionName ?? s.regionName)),
    );
    const weaponRegionSet = new Set(classifyParts(template).filter((p) => p.lane === 'weapon').map((p) => p.regionName));
    const hasEmbeddedWeaponSlot = Boolean(
      req?.plan.slots.some((slot) => {
        const baseName = parseVirtualLrRegionName(slot.regionName)?.baseRegionName ?? slot.regionName;
        return weaponRegionSet.has(baseName) && !dedicatedWeaponRegionsInWave.has(baseName);
      }),
    );
    if (hasEmbeddedWeaponSlot) {
      effectivePart = (await getBlob(blobKey.weaponReference(record.runId))) ?? null;
    }
  }
  const withPart = effectivePart ? withoutRepeats([...start, await referenceInput('part-reference', effectivePart, 'reskin-part-reference', 'uploaded')]) : start;
  if (withPart.length > start.length) return withPart;
  if (extra.anchor) return [...start, await referenceInput(`anchor-${index + 1}`, extra.anchor, 'reskin-style-anchor', 'composed')];
  if (!companionRefBlob && shouldAttachOriginalStyleAnchorForSheet({
    styleLockActive: isReskinStyleLockActive(record.stylePresetId, record.stylePrompt),
    hasAiDesignOrPose: recordHasAiDesignOrPose(record),
    existingExtraRole: null,
  })) {
    const origAnchor = await recordOriginalStyleAnchorBlob(record, reference);
    return [...start, await referenceInput(`orig-style-anchor-${index + 1}`, origAnchor, 'reskin-style-anchor', 'composed')];
  }
  return withPart;
}

/** A weapon request sends its canvas, the weapon picture (`part` for this redraw, else the one given with the run), the character and the guide without the old weapon. */
export async function weaponReferences(record: ReskinRunRecord, index: number, canvas: Blob, reference: Blob, guide: Blob, part: Blob | null = null): Promise<WorkflowReferenceInput[]> {
  const picture = part ?? (record.hasWeaponReference ? await getBlob(blobKey.weaponReference(record.runId)) : null);
  return withoutRepeats([
    await referenceInput(`weapon-${index + 1}`, canvas, 'reskin-weapon-canvas', 'composed'),
    ...(picture ? [await referenceInput('weapon-picture', picture, 'reskin-target-weapon', 'uploaded')] : []),
    await characterInput(record, reference),
    await referenceInput('guide-no-weapon', guide, 'reskin-assembly-guide', 'composed'),
  ]);
}

export async function referenceInput(imageId: string, blob: Blob, role: WorkflowReferenceInput['roles'][number], sourceKind: 'composed' | 'uploaded' | 'generated'): Promise<WorkflowReferenceInput> {
  return { imageId, version: 'v1', sha256: await workflowBlobHash(blob), roles: [role], sourceKind, blob };
}

/** Cancels one Host request once it exists; a cancel that found nothing may be retried later. */
export async function cancelOperation(operationId: string, projectId: string, deps: ReskinServiceDeps): Promise<void> {
  if (cancelledOperations.has(operationId)) return;
  try { if (await deps.cancel(operationId, projectId)) cancelledOperations.add(operationId); } catch { /* not created yet, or already finished */ }
}

/**
 * Polls one request until it ends; stores the result before the Host is told it was received.
 * Network blips and failed downloads are retried with backoff; after 10 in a row it reports
 * 'paused' so the run stays in flight and the next page load resumes it. Nothing is re-sent.
 * Never changes the run's status: the caller decides what the outcome means.
 */
export async function waitForRequest(record: ReskinRunRecord, index: number, deps: ReskinServiceDeps): Promise<Outcome> {
  const operationId = record.requests[index].operationId!, projectId = projectIdOf(record.runId), pollMs = deps.pollMs ?? WORKFLOW_POLL_MS;
  if (operationId) {
    // Re-polling or reconnecting an existing operationId reuses its reservation without double counting (always tracked even when autoBudgetCap == null)!
    await ensureOperationBudgetReservation({
      runId: record.runId,
      ...(record.batchId ? { batchId: record.batchId } : {}),
      requestIndex: index,
      operationId,
    });
  }
  const useBatch = deps.get === defaultReskinDeps.get && deps.getBatch === defaultReskinDeps.getBatch;
  let failures = 0;
  for (;;) {
    if (cancelRequested.has(record.runId) || isDeleted(record.runId)) {
      await cancelOperation(operationId, projectId, deps);
      await releaseBudgetReservationBySelector({
        operationId,
        runId: record.runId,
        requestIndex: index,
        allowSubmitted: true,
      });
      return { outcome: 'cancelled', errorCode: null };
    }
    try {
      const receipt = useBatch ? await defaultBatchPoller.poll(operationId, projectId) : await deps.get(operationId, projectId);
      if (receipt.status === 'complete') {
        // Immediately transition reservation to terminal `consumed` as soon as upstream model output exists!
        // Even if downstream blob decode, matting, cutout, or skeleton assembly later sets `request.status = 'failed'`,
        // this quota stays `consumed` and is never refunded.
        await markBudgetReservationConsumed({ operationId, runId: record.runId, requestIndex: index });
        await deps.receive(receipt, async (output) => { if (output.outputIndex === 0) await persistBlob(blobKey.result(record.runId, index), output.blob); });
        if (!(await getBlob(blobKey.result(record.runId, index)))) throw new Error('RESKIN_RESULT_MISSING');
        return { outcome: 'received', errorCode: null };
      }
      if (receipt.status === 'unknown') {
        await markBudgetReservationUnknown({ operationId });
      }
      if (receipt.status === 'failed' || receipt.status === 'cancelled') {
        const hasOutputs = Array.isArray((receipt as { outputs?: unknown[] }).outputs)
          && ((receipt as { outputs?: unknown[] }).outputs?.length ?? 0) > 0;
        if (hasOutputs) {
          await markBudgetReservationConsumed({ operationId, runId: record.runId, requestIndex: index });
        } else {
          await releaseBudgetReservationBySelector({
            operationId,
            runId: record.runId,
            requestIndex: index,
            allowSubmitted: true,
          });
        }
        return { outcome: receipt.status, errorCode: receipt.errorCode ?? null };
      }
      if (receipt.status === 'unknown') return { outcome: receipt.status, errorCode: receipt.errorCode ?? null };
      failures = 0;
      // Synchronize multi-run poll ticks to the same pollMs boundary so BatchStatusPoller merges them into 1 HTTP call.
      await sleep(useBatch ? Math.max(300, pollMs - (Date.now() % pollMs)) : pollMs);
    } catch (error) {
      if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') {
        await cancelOperation(operationId, projectId, deps);
        await releaseBudgetReservationBySelector({
          operationId,
          runId: record.runId,
          requestIndex: index,
          allowSubmitted: true,
        });
        return { outcome: 'cancelled', errorCode: null };
      }
      if (errorCode(error) === 'WORKFLOW_REQUEST_NOT_FOUND') {
        await releaseBudgetReservationBySelector({
          operationId,
          runId: record.runId,
          requestIndex: index,
          allowSubmitted: true,
        });
        return { outcome: 'failed', errorCode: 'RESKIN_INTERRUPTED_BEFORE_SEND' };
      }
      if (outcomeKnown(error)) return { outcome: 'failed', errorCode: errorCode(error) };
      failures += 1;
      if (failures >= MAX_TRANSIENT_FAILURES) {
        await markBudgetReservationUnknown({ operationId });
        return { outcome: 'paused', errorCode: 'RESKIN_RECEIVE_PAUSED' };
      }
      await sleep(Math.min(MAX_BACKOFF_MS, pollMs * 2 ** failures));
    }
  }
}

/** Freezes, records and sends one request, then waits for it. The operation is saved before the paid call starts. */
export async function sendRequest(
  record: ReskinRunRecord,
  index: number,
  choice: ReskinModelChoice,
  deps: ReskinServiceDeps,
  references: WorkflowReferenceInput[],
  userPrompt: string,
  outputKind: ReskinOutputKind = 'reskin-sheet',
  onSlotState?: (state: 'queued' | 'active') => void,
  customFinalPrompt?: string | null,
): Promise<Outcome> {
  const request = record.requests[index], plan = request.plan, runId = record.runId;
  const budgetCap = normalizeAutoBudgetCap(record.autoBudgetCap);
  let releaseSlot: (() => void) | null = null;
  try {
    releaseSlot = await requestConcurrencyPool.acquire({
      key: runId,
      isCancelled: () => cancelRequested.has(runId) || isDeleted(runId),
      onQueued: () => onSlotState?.('queued'),
    });
  } catch (error) {
    if (error instanceof QueueCancelledError || cancelRequested.has(runId) || isDeleted(runId)) {
      return { outcome: 'cancelled', errorCode: null };
    }
    return { outcome: 'failed', errorCode: errorCode(error) };
  }
  onSlotState?.('active');
  try {
    if (cancelRequested.has(runId) || isDeleted(runId)) {
      return { outcome: 'cancelled', errorCode: null };
    }
    const reserved = await reserveBudgetSlot({
      runId,
      ...(record.batchId ? { batchId: record.batchId } : {}),
      requestIndex: index,
      operationId: request.operationId,
      cap: budgetCap,
      recordRequests: record.requests,
    });
    if (!reserved.ok) {
      return { outcome: 'failed', errorCode: reserved.errorCode };
    }
    const reservationId = reserved.reservation.reservationId;

    let frozen;
    try {
      const trimmedCustom = typeof customFinalPrompt === 'string' ? customFinalPrompt.trim() : '';
      const repaintCtx = parseFocusedRepaintContext(outputKind, userPrompt, references.map((r) => r.roles[0]));
      const resolvedStylePrompt = resolveReskinStylePrompt({
        stylePresetId: record.stylePresetId,
        stylePrompt: record.stylePrompt,
        outputKind,
        isPartRepaint: repaintCtx.isFocusedRepaint,
        hasHeadSlot: repaintCtx.hasHeadSlot,
      });
      frozen = await deps.prepare({
        projectId: projectIdOf(runId), outputKind, intent: 'new', userPrompt,
        ...(trimmedCustom ? { customFinalPrompt: trimmedCustom } : {}),
        ...(resolvedStylePrompt ? { reskinStylePrompt: resolvedStylePrompt } : {}),
        model: choice, capabilities: choice.capabilities,
        parameters: { size: `${plan.width}x${plan.height}`, background: 'solid', backgroundColor: plan.backgroundColor, ...(choice.detail?.resolution ? { resolution: choice.detail.resolution } : {}), quality: choice.detail?.quality ?? 'auto' }, references,
      });
    } catch (error) {
      // Uploading the pictures failed before upstream submission: release the pre-reserved slot.
      await releaseBudgetReservation(reservationId);
      const code = errorCode(error);
      if (isRateLimitedCode(code)) requestConcurrencyPool.triggerCooldown(10_000);
      return cancelRequested.has(runId) || isDeleted(runId) ? { outcome: 'cancelled', errorCode: null } : { outcome: 'failed', errorCode: code };
    }
    // Cancelled while the pictures were uploading: release before `deps.start` creates the paid upstream request.
    if (cancelRequested.has(runId) || isDeleted(runId)) {
      await releaseBudgetReservation(reservationId);
      return { outcome: 'cancelled', errorCode: null };
    }
    request.operationId = frozen.operationId;
    request.finalPrompt = frozen.finalPrompt;
    request.remoteModelId = choice.remoteModelId;
    request.modelName = choice.modelName;
    request.status = 'sent';
    record.remoteModelId = choice.remoteModelId;
    try {
      await persistRun(record);
    } catch (error) {
      await releaseBudgetReservation(reservationId);
      throw error;
    }
    await markBudgetReservationSubmitted(reservationId, frozen.operationId);
    try { await deps.start(frozen); }
    catch (error) {
      if (outcomeKnown(error)) {
        await releaseBudgetReservation(reservationId, { allowBeforeStartSubmitted: true });
        const code = errorCode(error);
        if (isRateLimitedCode(code)) requestConcurrencyPool.triggerCooldown(10_000);
        return { outcome: 'failed', errorCode: code };
      }
      // Outcome unknown (the reply was lost): ask the Host below instead of abandoning a possibly paid request.
    }
    const outcome = await waitForRequest(record, index, deps);
    if (isRateLimitedCode(outcome.errorCode)) requestConcurrencyPool.triggerCooldown(10_000);
    return outcome;
  } finally {
    releaseSlot();
  }
}
