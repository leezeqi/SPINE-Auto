import type { StaticTemplate } from '../../template-index/staticTemplateContracts';
import type { PoseHead, ReskinRunRecord, ReskinWiden } from '../core/contracts.ts';
import { clampGrowth, EVEN_GROWTH, findGrowth, growEvenly, GROWTH_LIMIT, straightenHead } from '../core/growth.ts';
import { buildRigPoseFrame } from '../core/mannequinGuide.ts';
import type { PoseBones, PoseFrame } from '../core/poseGeometry.ts';
import { placementOf } from '../core/pipeline.ts';
import { resizeRgba } from '../core/resample.ts';
import { buildShapedOutput } from '../core/shapedOutput.ts';
import { heavyComputeMutex } from '../scheduler';
import { readSkel } from '../skel/codec.ts';
import { blobKey, deleteBlob, getBlob, getRun } from '../storage';
import { cachedPoseFrame } from './capture.ts';
import { prepareRun, protagonistPoseFramingOf, templateDnaOfDoc } from './rigPrep.ts';
import {
  decodeResult, errorCode, isDeleted, lookingAtPoses, persistBlob, persistRunWith, pngBlob, poseBlob, requireRun,
  spineFilesOf,
} from './state.ts';
import { GUIDE_SIZE, POSE_RULES } from './types.ts';

/**
 * What the approved pose image changes about the parts: which ones it makes wider (by at most `share` of their size), and
 * how the heads look, with the pictures stored for the run. Anything that goes wrong only means nothing changes: the run
 * goes on with the template's.
 */
export async function widenAfterPose(record: ReskinRunRecord, template: StaticTemplate, reference: Blob, share = GROWTH_LIMIT): Promise<ReskinWiden> {
  return heavyComputeMutex.run(() => widenAfterPoseInner(record, template, reference, share));
}

export async function widenAfterPoseInner(record: ReskinRunRecord, template: StaticTemplate, reference: Blob, share = GROWTH_LIMIT): Promise<ReskinWiden> {
  const limit = clampGrowth(share);
  let idle: PoseBones | null = null;
  try {
    const files = await spineFilesOf(template), doc = readSkel(files.skeletonBytes);
    const plain = await prepareRun(template, reference, null);
    const framingOpts = protagonistPoseFramingOf(template, doc);
    let frame: PoseFrame;
    try {
      frame = await cachedPoseFrame(template, doc, framingOpts);
    } catch (err) {
      if (typeof document !== 'undefined') throw err;
      frame = buildRigPoseFrame(template, doc, plain.templateOriginals, { canvasSize: GUIDE_SIZE, ...framingOpts }).frame;
    }
    idle = { animation: frame.animation, bones: frame.bones, active: frame.active };
    const pose = await decodeResult((await poseBlob(record, record.pose!))!);
    const found = findGrowth(
      { template, doc, frame, pose, originals: plain.templateOriginals },
      limit,
      (record.partMode ?? 'template') === 'free' ? { absorbHeadOrnaments: true } : undefined,
    );
    if (!found.parts.size && !found.heads.size) return { enabled: false, reason: found.reason, parts: {}, idle, limit };
    const heads = [...found.heads].map(([regionName, picture]) => { const placement = placementOf(plain, regionName)!, image = resizeRgba(picture, placement.width, placement.height); return { regionName, original: plain.templateOriginals.get(regionName)!, widened: { image, placement }, image }; });
    // Built once as it will be at the end, so what cannot be built is known before anything is sent.
    buildShapedOutput({
      skelBytes: files.skeletonBytes, atlasText: files.atlasText, pagesPma: [plain.pagePma], idle,
      widened: [...heads, ...[...found.parts].map(([regionName, widened]) => ({ regionName, original: plain.templateOriginals.get(regionName)!, widened, image: widened.image }))],
    });
    for (const [regionName, { image, picture }] of found.parts) {
      await persistBlob(blobKey.widened(record.runId, regionName), pngBlob(image));
      if (picture) await persistBlob(blobKey.picture(record.runId, regionName), pngBlob(picture));
    }
    for (const [regionName, picture] of found.heads) await persistBlob(blobKey.picture(record.runId, regionName), pngBlob(picture));
    return { enabled: found.reason === 'ok', reason: found.reason, parts: Object.fromEntries([...found.parts].map(([regionName, { placement }]) => [regionName, placement])), heads: [...found.heads.keys()], idle, limit };
  } catch (error) {
    if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
    console.warn('reskin: widening skipped', error);
    return { enabled: false, reason: 'failed', parts: {}, idle, limit };
  }
}

/**
 * Without a pose image to follow: every part that can be widened grows by `share` of its size all round, the pictures
 * stored for the run. Turned off, only the share is kept. 'none-needed' when the template has no such part, 'failed' when
 * the output could not be built with them.
 */
export async function widenAllRound(record: ReskinRunRecord, template: StaticTemplate, reference: Blob, share: number, enabled: boolean): Promise<ReskinWiden> {
  return heavyComputeMutex.run(() => widenAllRoundInner(record, template, reference, share, enabled));
}

export async function widenAllRoundInner(record: ReskinRunRecord, template: StaticTemplate, reference: Blob, share: number, enabled: boolean): Promise<ReskinWiden> {
  const limit = clampGrowth(share), off: ReskinWiden = { mode: 'even', enabled: false, reason: 'ok', parts: {}, heads: [], idle: null, limit };
  if (!enabled) return off;
  try {
    const files = await spineFilesOf(template), plain = await prepareRun(template, reference, null);
    const parts = growEvenly(template, plain.templateOriginals, limit);
    if (!parts.size) return { ...off, reason: 'none-needed' };
    buildShapedOutput({ skelBytes: files.skeletonBytes, atlasText: files.atlasText, pagesPma: [plain.pagePma], idle: null, widened: [...parts].map(([regionName, widened]) => ({ regionName, original: plain.templateOriginals.get(regionName)!, widened, image: widened.image })) });
    // No finer picture for the sheet: one left by an earlier pose image must not be shown instead.
    for (const [regionName, { image }] of parts) { await persistBlob(blobKey.widened(record.runId, regionName), pngBlob(image)); await deleteBlob(blobKey.picture(record.runId, regionName)); }
    return { ...off, enabled: true, parts: Object.fromEntries([...parts].map(([regionName, { placement }]) => [regionName, placement])) };
  } catch (error) {
    if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
    console.warn('reskin: widening all round skipped', error);
    return { ...off, reason: 'failed' };
  }
}

/** The run's widening worked out again as it was chosen (after the pose image, or all round), e.g. for parts sheets laid out anew. */
export async function widenAgain(record: ReskinRunRecord, template: StaticTemplate, reference: Blob): Promise<ReskinWiden | null> {
  if (record.pipelineVersion === 2 || (record.partMode ?? 'template') === 'free') return null;
  const before = record.widen;
  if (before?.mode === 'even') return widenAllRound(record, template, reference, before.limit ?? EVEN_GROWTH, before.enabled);
  if (record.pose == null) return null;
  const widen = await widenAfterPose(record, template, reference, before?.limit ?? GROWTH_LIMIT);
  if (before && !before.enabled) widen.enabled = false;
  return widen;
}

/**
 * Manual head flip for one pose image. Default (`turn === false`) leaves the model's raw image completely untouched so
 * heuristic face detection can never slice or mirror a good picture (e.g., scars, bangs, beards, non-warm skin, or varied poses).
 */
export async function headOfPose(record: ReskinRunRecord, template: StaticTemplate, reference: Blob, index: number, turn: boolean): Promise<{ head: PoseHead; image: Blob | null }> {
  const req = record.requests[index];
  if (req?.trackRole === 'companion-pose') {
    return { head: { changed: false, turned: false, enlarged: false, turn: false, ...(turn ? { blocked: true as const } : {}) }, image: null };
  }
  if (!turn) return { head: { changed: false, turned: false, enlarged: false, turn: false }, image: null };
  try {
    const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
    const dna = templateDnaOfDoc(template, doc);
    if (dna.primaryEntity.entityKind === 'pure_creature') {
      return { head: { changed: false, turned: false, enlarged: false, turn: false, blocked: true }, image: null };
    }
    const originals = (await prepareRun(template, reference, null)).templateOriginals;
    const framingOpts = protagonistPoseFramingOf(template, doc);
    let frame: PoseFrame;
    try {
      frame = await cachedPoseFrame(template, doc, framingOpts);
    } catch (err) {
      if (typeof document !== 'undefined') throw err;
      frame = buildRigPoseFrame(template, doc, originals, { canvasSize: GUIDE_SIZE, ...framingOpts }).frame;
    }
    const pose = await decodeResult((await getBlob(blobKey.result(record.runId, index)))!);
    const found = straightenHead({ template, doc, frame, pose, originals }, { turn: true, mode: 'manual' });
    return found?.image
      ? { head: { changed: true, turned: true, enlarged: false, turn: true }, image: pngBlob(found.image) }
      : { head: { changed: false, turned: false, enlarged: false, turn: false, blocked: true }, image: null };
  } catch (error) {
    console.warn('reskin: pose head left as drawn', error);
    return { head: { changed: false, turned: false, enlarged: false, turn: false, blocked: true }, image: null };
  }
}

/** On the pose step, every picture drawn from the approved design sheet gets its head put right once. Sends nothing. */
export async function straightenPoses(runId: string, template: StaticTemplate): Promise<void> {
  const running = lookingAtPoses.get(runId);
  if (running) return running;
  const work = (async () => {
    const record = await requireRun(runId), reference = await getBlob(blobKey.reference(runId));
    const waiting = record.requests.flatMap((request, index) => (request.kind === 'pose' && request.status === 'received' && request.headRules !== POSE_RULES && (request.design ?? null) === (record.design ?? null) ? [index] : []));
    if (!reference || !waiting.length || record.status !== 'waiting' || record.checkpoint !== 'pose' || template.version !== record.templateVersion) return;
    const found = [];
    for (const index of waiting) found.push({ index, ...await headOfPose(record, template, reference, index, record.requests[index].head?.turn ?? false) });
    // Only these fields are written, into the run as it is now.
    const now = await getRun(runId);
    if (!now || isDeleted(runId) || now.status !== 'waiting' || now.checkpoint !== 'pose') return;
    for (const { index, head } of found) { now.requests[index].head = head; now.requests[index].headRules = POSE_RULES; }
    await persistRunWith(now, found.map(({ index, image }): [string, Blob | null] => [blobKey.poseHead(runId, index), image]));
  })().finally(() => lookingAtPoses.delete(runId));
  lookingAtPoses.set(runId, work);
  return work;
}

/**
 * How the clothes may be widened at ①: after the pose image when it matches the template, else all round (no pose
 * image, or one that does not match); null when neither (the pose image says nothing has to be widened, or was not looked at).
 */
export function widenChoiceOf(record: ReskinRunRecord): 'pose' | 'even' | null {
  const widen = record.widen;
  if (widen?.mode === 'even') return 'even';
  if (widen?.reason === 'ok') return 'pose';
  if (record.pose == null) return widen ? null : 'even';
  return widen && (widen.reason === 'pose-mismatch' || widen.reason === 'failed') ? 'even' : null;
}
