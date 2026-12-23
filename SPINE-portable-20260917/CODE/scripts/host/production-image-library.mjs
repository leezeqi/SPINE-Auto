import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonicalJson, compareUnicodeCodePoints } from '../../src/modules/contracts/canonical.ts';
import { parseImageOutputReceipt, parseImageTaskResult, parseProductionImage } from '../../src/modules/image-generation/contracts.ts';
import { ImageLifecycleService, generatedImageKey, imageCleanupPlanEntityId, imageLifecycleEntityId, parseArtifactRetirementPlan, parseArtifactRetirementReceipt, parseImageCleanupPlan, parseImageLifecycleRevision } from '../../src/modules/image-generation/imageLifecycle.ts';
import { parseNormalizedProductionImage } from '../../src/modules/image-processing/normalizedProductionImage.ts';
import { parseProductionPlan } from '../../src/modules/production-planner/contracts.ts';
import { commitRoleProductionRecord, commitRoleProductionRecords, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../../src/modules/workspace-records/roleProductionRecords.ts';
import { hashBytes, workspaceHash, workspacePathSegment } from '../../src/modules/workspace-kernel/contracts.ts';

export function projectImageLibrary(kernel, taskRuns, projectId, options = {}) {
  const snapshot = kernel.read('production', roleProductionAggregateId('production', projectId));
  const records = (snapshot.index?.recordRefs ?? []).map((ref) => ({ ref, record: kernel.readRecord(ref) }));
  const plans = records.filter(({ ref }) => ref.entityType === 'ProductionPlan').map(({ record }) => parseProductionPlan(record.payload));
  const requests = records.filter(({ ref }) => ref.entityType === 'ImageExecutionRequest').map(({ record }) => record.payload);
  const results = records.filter(({ ref }) => ref.entityType === 'ImageTaskResult').map(({ record }) => parseImageTaskResult(record.payload));
  const receipts = records.filter(({ ref }) => ref.entityType === 'ImageOutputReceipt').map(({ record }) => parseImageOutputReceipt(record.payload));
  const productions = records.filter(({ ref }) => ref.entityType === 'ProductionImage').map(({ ref, record }) => ({ ref, value: parseProductionImage(record.payload) }));
  const normalized = records.filter(({ ref }) => ref.entityType === 'NormalizedProductionImage').map(({ record }) => parseNormalizedProductionImage(record.payload));
  const currentHeads = new Set((snapshot.index?.currentRecordHeads ?? []).map((ref) => `${ref.entityType}\0${ref.entityId}\0${ref.revisionId}`));
  const currentReceiptRevisions = new Set((snapshot.index?.currentRecordHeads ?? []).filter((ref) => ref.entityType === 'ImageOutputReceipt').map((ref) => parseImageOutputReceipt(kernel.readRecord(ref).payload).receiptRevision));
  const currentProduction = productions.filter(({ ref }) => currentHeads.has(`${ref.entityType}\0${ref.entityId}\0${ref.revisionId}`)).map(({ value }) => value);
  const runs = taskRuns ? taskRuns.list().map((entry) => entry.taskRun).filter((run) => run.scope.kind === 'production' && run.scope.production.projectId === projectId) : [];
  const receiptByRevision = new Map(receipts.map((receipt) => [receipt.receiptRevision, receipt]));
  const items = [], retiredImages = readIndependentRetirements(kernel, projectId);
  for (const result of results) {
    const resultReceipts = result.schemaVersion === 'image-task-result-2'
      ? result.outputReceiptRefs.map((ref) => receiptByRevision.get(ref.receiptRevision)).filter(Boolean)
      : legacyReceipts(kernel, projectId, result);
    for (const receipt of resultReceipts.filter((entry) => entry.role !== 'derived-normalized')) {
      const production = productions.find(({ value }) => value.resultRevision === result.resultRevision && value.rawArtifact.sha256 === receipt.rawSha256)?.value ?? null;
      const plan = plans.find((entry) => entry.planRevision === result.planRevision) ?? null;
      const task = plan?.tasks.find((entry) => entry.task.taskId === result.taskId) ?? null;
      const request = requests.find((entry) => entry.requestRevision === result.requestRevision) ?? null;
      const normalization = production ? normalized.find((entry) => entry.inputHead.productionImageRevision === production.revision) ?? null : null;
      const derived = resultReceipts.find((entry) => entry.role === 'derived-normalized' && entry.parentRevision === receipt.receiptRevision);
      const normalizedArtifact = receipt.normalizedArtifact ?? normalization?.normalizedArtifact ?? derived?.rawArtifact ?? null;
      const imageKey = generatedImageKey(projectId, result.resultId, receipt.outputIndex);
      const lifecycle = readLifecycle(kernel, projectId, imageKey, retiredImages);
      const run = runs.find((entry) => entry.taskRunId === result.taskRunId) ?? null;
      const isCurrent = Boolean(production && currentProduction.some((entry) => entry.revision === production.revision));
      const readable = lifecycle.state !== 'purged' && artifactReadable(kernel, receipt.rawArtifact);
      items.push({
        imageKey, projectId, resultId: result.resultId, resultRevision: result.resultRevision, receiptRevision: receipt.receiptRevision,
        planRevision: result.planRevision, taskId: result.taskId, taskRunId: result.taskRunId, attemptId: result.attemptId, outputIndex: receipt.outputIndex,
        outputScope: production?.outputScope ?? task?.imageTaskSpec?.outputScope ?? null, source: result.source, state: receipt.state,
        lifecycle: lifecycle.state, lifecycleRevision: lifecycle.revision, current: isCurrent, pinned: run?.pinnedResultRef === result.resultRevision,
        quarantined: receipt.quarantined || run?.quarantinedResults?.some((entry) => entry.resultRef === result.resultRevision) === true,
        rawArtifact: receipt.rawArtifact, normalizedArtifact,
        rawSha256: receipt.rawSha256, normalizedSha256: normalizedArtifact?.sha256 ?? null,
        width: receipt.width, height: receipt.height, errorCode: receipt.errorCode, receivedAt: receipt.receivedAt,
        promptSnapshot: request?.schemaVersion === 'image-execution-request-2' ? request.promptSnapshot : null,
        referenceBindings: request?.schemaVersion === 'image-execution-request-2' ? request.referenceBindings : [],
        generationBackground: production?.generationBackground ?? (request?.schemaVersion === 'image-execution-request-2' ? request.generationBackground : null),
        readable, readError: readable ? null : lifecycle.state === 'purged' ? 'IMAGE_PURGED' : 'IMAGE_SOURCE_UNREADABLE',
        previewUrl: readable && receipt.state === 'decoded' && receipt.rawArtifact.mediaType.startsWith('image/') ? `/api/role-production/projects/${encodeURIComponent(projectId)}/artifacts/${receipt.rawSha256}` : null,
        sourceRecordRefs: [`ImageOutputReceipt:${receipt.receiptRevision}`, `ImageTaskResult:${result.resultRevision}`],
      });
    }
  }
  const receiptIdentity = receipt => `${receipt.resultId}\0${receipt.outputIndex}\0${receipt.rawSha256}`;
  const representedReceipts = new Set(items.map(receiptIdentity)), orphanReceipts = new Map();
  for (const receipt of receipts.filter(entry => entry.role !== 'derived-normalized' && !representedReceipts.has(receiptIdentity(entry)))) {
    const key = receiptIdentity(receipt), previous = orphanReceipts.get(key);
    if (!previous || currentReceiptRevisions.has(receipt.receiptRevision) || (!currentReceiptRevisions.has(previous.receiptRevision) && (receipt.state === 'decoded' || receipt.receivedAt > previous.receivedAt))) orphanReceipts.set(key, receipt);
  }
  for (const receipt of orphanReceipts.values()) {
    const plan = plans.find((entry) => entry.planRevision === receipt.planRevision) ?? null;
    const task = plan?.tasks.find((entry) => entry.task.taskId === receipt.taskId) ?? null;
    const request = requests.find((entry) => entry.requestRevision === receipt.requestRevision) ?? null;
    const imageKey = generatedImageKey(projectId, receipt.resultId, receipt.outputIndex);
    const lifecycle = readLifecycle(kernel, projectId, imageKey, retiredImages);
    const run = runs.find((entry) => entry.taskRunId === receipt.taskRunId) ?? null;
    const readable = lifecycle.state !== 'purged' && artifactReadable(kernel, receipt.rawArtifact);
    items.push({
      imageKey, projectId, resultId: receipt.resultId, resultRevision: receipt.receiptRevision, receiptRevision: receipt.receiptRevision,
      planRevision: receipt.planRevision, taskId: receipt.taskId, taskRunId: receipt.taskRunId, attemptId: receipt.attemptId, outputIndex: receipt.outputIndex,
      outputScope: task?.imageTaskSpec?.outputScope ?? null, source: request?.source ?? 'provider', state: receipt.state,
      lifecycle: lifecycle.state, lifecycleRevision: lifecycle.revision, current: false, pinned: false,
      quarantined: receipt.quarantined || run?.quarantinedResults?.some((entry) => entry.resultRef === receipt.receiptRevision) === true,
      rawArtifact: receipt.rawArtifact, normalizedArtifact: receipt.normalizedArtifact, rawSha256: receipt.rawSha256, normalizedSha256: receipt.normalizedSha256,
      width: receipt.width, height: receipt.height, errorCode: receipt.errorCode, receivedAt: receipt.receivedAt,
      promptSnapshot: request?.schemaVersion === 'image-execution-request-2' ? request.promptSnapshot : null,
      referenceBindings: request?.schemaVersion === 'image-execution-request-2' ? request.referenceBindings : [],
      generationBackground: request?.schemaVersion === 'image-execution-request-2' ? request.generationBackground : null,
      readable, readError: readable ? null : lifecycle.state === 'purged' ? 'IMAGE_PURGED' : 'IMAGE_SOURCE_UNREADABLE', previewUrl: null,
      sourceRecordRefs: [`ImageOutputReceipt:${receipt.receiptRevision}`],
    });
  }
  const unique = [...new Map(items.map((item) => [`${item.imageKey}\0${item.receiptRevision}`, item])).values()].sort((left, right) => right.receivedAt.localeCompare(left.receivedAt, 'en') || compareUnicodeCodePoints(left.imageKey, right.imageKey) || compareUnicodeCodePoints(left.receiptRevision, right.receiptRevision));
  const kind = options.kind ?? 'all', lifecycleFilter = options.lifecycle ?? 'active', planRevision = options.planRevision ?? null;
  const filtered = unique.filter((item) => (kind === 'all' || item.outputScope?.kind === kind) && (lifecycleFilter === 'all' || item.lifecycle === lifecycleFilter) && (!planRevision || item.planRevision === planRevision));
  const limit = options._all === true ? filtered.length || 1 : Number.isSafeInteger(options.limit) ? Math.max(1, Math.min(200, options.limit)) : 50;
  const offset = decodeCursor(options.cursor, snapshot.current.workspaceRootRevisionId);
  const page = filtered.slice(offset, offset + limit);
  return {
    schemaVersion: 'production-image-library-1', projectId, workspaceRootRevisionId: snapshot.current.workspaceRootRevisionId,
    counts: { allCount: unique.length, filteredCount: filtered.length, selectedCount: Array.isArray(options.selectedImageKeys) ? options.selectedImageKeys.filter((key) => filtered.some((item) => item.imageKey === key)).length : 0, currentPlanCount: unique.filter((item) => item.planRevision === options.currentPlanRevision).length, activeCount: unique.filter((item) => item.lifecycle === 'active').length, trashedCount: unique.filter((item) => item.lifecycle === 'trashed').length, purgedCount: unique.filter((item) => item.lifecycle === 'purged').length },
    filters: { kind, lifecycle: lifecycleFilter, planRevision }, items: page,
    nextCursor: offset + limit < filtered.length ? encodeCursor(snapshot.current.workspaceRootRevisionId, offset + limit) : null,
    realOrExternalProviderRequests: 0,
  };
}

export function planImageCleanup(kernel, taskRuns, input) {
  const replay = findCleanupPlanByCommand(kernel, input.projectId, input.commandId);
  if (replay) return replay;
  const current = readCurrentRoleProductionRecord(kernel, { entityType: 'ImageCleanupPlan', entityId: imageCleanupPlanEntityId(input.projectId), scopeId: input.projectId });
  const before = kernel.read('production', roleProductionAggregateId('production', input.projectId));
  const library = projectImageLibrary(kernel, taskRuns, input.projectId, { lifecycle: 'all', _all: true });
  const source = input.scope === 'all-project'
    ? library.items.filter((item) => item.lifecycle === (input.operation === 'trash' ? 'active' : 'trashed')).map((item) => item.imageKey)
    : input.imageKeys;
  const imageKeys = [...new Set(source)].sort(compareUnicodeCodePoints);
  if (!imageKeys.length || imageKeys.some((key) => !library.items.some((item) => item.imageKey === key))) throw imageLibraryError('IMAGE_CLEANUP_TARGET_INVALID');
  const targetSet = new Set(imageKeys);
  const items = imageKeys.map((imageKey) => {
    const variants = imageVariants(library.items, imageKey), item = variants[0];
    const wrongState = input.operation === 'trash' ? item.lifecycle !== 'active' : item.lifecycle !== 'trashed';
    const retentionReasons = wrongState ? ['lifecycle-state'] : input.operation === 'purge' ? variants.flatMap((entry) => protectionReasons(kernel, library.items, targetSet, entry)) : [];
    const artifacts = variants.flatMap((entry) => [entry.rawArtifact, entry.normalizedArtifact]).filter(Boolean);
    return { imageKey, disposition: retentionReasons.length ? 'retain' : 'process', artifactSha256s: [...new Set(artifacts.map((artifact) => artifact.sha256))].sort(compareUnicodeCodePoints), byteLength: [...new Map(artifacts.map((artifact) => [artifact.sha256, artifact.byteLength])).values()].reduce((sum, value) => sum + value, 0), retentionReasons: [...new Set(retentionReasons)].sort(compareUnicodeCodePoints) };
  });
  const uniqueBytes = new Map();
  for (const item of items.filter((entry) => entry.disposition === 'process')) {
    for (const libraryItem of imageVariants(library.items, item.imageKey)) for (const artifact of [libraryItem.rawArtifact, libraryItem.normalizedArtifact].filter(Boolean)) uniqueBytes.set(artifact.sha256, artifact.byteLength);
  }
  const core = { schemaVersion: 'image-cleanup-plan-1', cleanupPlanId: imageCleanupPlanEntityId(input.projectId), parentRevision: current ? parseImageCleanupPlan(current.payload).revision : null, projectId: input.projectId, operation: input.operation, scope: input.scope, imageKeys, commandId: input.commandId, expectedDraftHead: input.expectedDraftHead, expectedProductionHeadRevisionId: before.head?.headRevisionId ?? null, expectedWorkspaceRootRevisionId: before.current.workspaceRootRevisionId, expectedWorkspaceRootSha256: before.current.workspaceRootSha256, lifecycleHeads: imageKeys.map((key) => { const item = library.items.find((entry) => entry.imageKey === key); return { imageKey: key, revision: item.lifecycleRevision, state: item.lifecycle }; }), items, uniqueByteLength: [...uniqueBytes.values()].reduce((sum, value) => sum + value, 0), createdAt: input.now ?? new Date().toISOString() };
  const plan = parseImageCleanupPlan({ ...core, revision: workspaceHash(core) });
  commitRoleProductionRecord(kernel, { commandId: input.commandId, entityType: 'ImageCleanupPlan', entityId: plan.cleanupPlanId, scopeId: input.projectId, payload: plan, now: plan.createdAt });
  return plan;
}

export function commitImageCleanup(kernel, taskRuns, input) {
  const plan = findCleanupPlan(kernel, input.projectId, input.planRevision);
  if (plan.expectedDraftHead !== input.expectedDraftHead) throw imageLibraryError('IMAGE_CLEANUP_PLAN_STALE');
  const replay = cleanupCommitReplay(kernel, plan, input.commandId);
  if (replay) return replay;
  assertPlanStillCurrent(kernel, plan);
  const library = projectImageLibrary(kernel, taskRuns, input.projectId, { lifecycle: 'all', _all: true });
  for (const head of plan.lifecycleHeads) {
    const item = library.items.find((entry) => entry.imageKey === head.imageKey);
    if (!item || item.lifecycle !== head.state || item.lifecycleRevision !== head.revision) throw imageLibraryError('IMAGE_CLEANUP_PLAN_STALE');
  }
  const targetSet = new Set(plan.imageKeys);
  if (plan.operation === 'purge') for (const planned of plan.items) {
    const reasons = [...new Set(imageVariants(library.items, planned.imageKey).flatMap((item) => protectionReasons(kernel, library.items, targetSet, item)))].sort(compareUnicodeCodePoints);
    if (canonicalJson(reasons) !== canonicalJson(planned.retentionReasons)) throw imageLibraryError('IMAGE_CLEANUP_PLAN_STALE');
  }
  if (plan.operation === 'trash') {
    const lifecycle = new ImageLifecycleService(kernel); let moved = 0;
    for (const item of plan.items.filter((entry) => entry.disposition === 'process')) { const expected = plan.lifecycleHeads.find((entry) => entry.imageKey === item.imageKey)?.revision ?? null; lifecycle.transition({ projectId: plan.projectId, imageKey: item.imageKey, expectedRevision: expected, state: 'trashed', commandId: `${input.commandId}-${item.imageKey.slice(7, 19)}`, reason: 'user-cleanup', now: input.now }); moved += 1; }
    return { schemaVersion: 'image-cleanup-result-1', operation: 'trash', planRevision: plan.revision, moved, retained: plan.items.length - moved, actualFreedBytes: 0, retirementReceiptRevision: null, realOrExternalProviderRequests: 0 };
  }
  return purgePlannedImages(kernel, library.items, plan, input);
}

export function restoreProjectImages(kernel, taskRuns, input) {
  const library = projectImageLibrary(kernel, taskRuns, input.projectId, { lifecycle: 'all', _all: true });
  const replayedKeys = [...new Set(library.items.filter((item) => item.lifecycle === 'active' && new ImageLifecycleService(kernel).read(input.projectId, item.imageKey)?.commandId === `${input.commandId}-${item.imageKey.slice(7, 19)}`).map((item) => item.imageKey))];
  const keys = (input.scope === 'all-project' ? library.items.filter((item) => item.lifecycle === 'trashed').map((item) => item.imageKey) : input.imageKeys).sort(compareUnicodeCodePoints);
  if (!keys.length && replayedKeys.length) return { schemaVersion: 'image-cleanup-result-1', operation: 'restore', restored: replayedKeys.length, actualFreedBytes: 0, replayed: true, realOrExternalProviderRequests: 0 };
  const lifecycle = new ImageLifecycleService(kernel); let restored = 0;
  for (const key of [...new Set(keys)]) {
    const item = library.items.find((entry) => entry.imageKey === key); if (!item) throw imageLibraryError('IMAGE_CLEANUP_TARGET_INVALID');
    if (item.lifecycle === 'purged') throw imageLibraryError('IMAGE_PURGED');
    if (item.lifecycle !== 'trashed') { const prior = new ImageLifecycleService(kernel).read(input.projectId, key); if (item.lifecycle === 'active' && prior?.commandId === `${input.commandId}-${key.slice(7, 19)}`) continue; throw imageLibraryError('IMAGE_LIFECYCLE_HEAD_CONFLICT'); }
    lifecycle.transition({ projectId: input.projectId, imageKey: key, expectedRevision: item.lifecycleRevision, state: 'active', commandId: `${input.commandId}-${key.slice(7, 19)}`, reason: 'user-restore', now: input.now }); restored += 1;
  }
  return { schemaVersion: 'image-cleanup-result-1', operation: 'restore', restored: restored || replayedKeys.length, actualFreedBytes: 0, replayed: restored === 0 && replayedKeys.length > 0, realOrExternalProviderRequests: 0 };
}

export function recoverImageRetirements(kernel, projectId) {
  const root = path.join(kernel.root, 'kernel', 'gc', 'plans'); if (!fs.existsSync(root)) return { recovered: 0 };
  let recovered = 0;
  for (const name of fs.readdirSync(root).filter((entry) => entry.startsWith('image-retirement-') && entry.endsWith('.json'))) {
    const target = path.join(root, name), journal = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (journal.projectId !== projectId || journal.state === 'rolled-back') continue;
    validateRetirementJournal(kernel, journal);
    if (journal.state === 'completed') { persistIndependentRetirement(kernel, journal); continue; }
    const authorized = retirementAuthorized(kernel, journal);
    kernel.withMaintenanceFence(() => {
      if (!authorized) {
        for (const entry of journal.entries) if (fs.existsSync(entry.stagedPath) && !fs.existsSync(entry.casPath)) fs.renameSync(entry.stagedPath, entry.casPath);
        journal.state = 'rolled-back'; writeJson(target, journal); recovered += 1; return;
      }
      persistIndependentRetirement(kernel, journal);
      for (const entry of journal.entries) { if (fs.existsSync(entry.casPath)) throw imageLibraryError('IMAGE_CLEANUP_RECOVERY_CONFLICT'); if (fs.existsSync(entry.stagedPath)) fs.rmSync(entry.stagedPath); entry.state = 'retired'; writeJson(target, journal); }
      const receipt = completeRetirement(kernel, journal, journal.completedAt ?? new Date().toISOString()); journal.state = 'completed'; journal.completedAt = receipt.createdAt; writeJson(target, journal); recovered += 1;
    });
  }
  return { recovered };
}

function purgePlannedImages(kernel, libraryItems, plan, input) {
  const processItems = plan.items.filter((item) => item.disposition === 'process');
  if (!processItems.length) return { schemaVersion: 'image-cleanup-result-1', operation: 'purge', planRevision: plan.revision, moved: 0, retained: plan.items.length, actualFreedBytes: 0, retirementReceiptRevision: null, realOrExternalProviderRequests: 0 };
  return kernel.withMaintenanceFence(() => {
    assertPlanStillCurrent(kernel, plan);
    const freshLibrary = projectImageLibrary(kernel, null, plan.projectId, { lifecycle: 'all', _all: true });
    const targetSet = new Set(plan.imageKeys);
    for (const planned of plan.items) { const variants = imageVariants(freshLibrary.items, planned.imageKey); const reasons = [...new Set(variants.flatMap((item) => protectionReasons(kernel, freshLibrary.items, targetSet, item)))].sort(compareUnicodeCodePoints); if (!variants.length || canonicalJson(reasons) !== canonicalJson(planned.retentionReasons)) throw imageLibraryError('IMAGE_CLEANUP_PLAN_STALE'); }
    const pointers = new Map();
    for (const planned of processItems) for (const item of imageVariants(freshLibrary.items, planned.imageKey)) for (const [role, artifact] of [['raw', item.rawArtifact], ['normalized', item.normalizedArtifact]].filter(([, artifact]) => Boolean(artifact))) { const known = pointers.get(artifact.sha256) ?? { artifact, roles: new Set(), sourceRecordRefs: new Set() }; known.roles.add(role); item.sourceRecordRefs.forEach((ref) => known.sourceRecordRefs.add(ref)); pointers.set(artifact.sha256, known); }
    let retirementPlan = findRetirementPlanByCleanup(kernel, plan.projectId, plan.revision);
    if (!retirementPlan) {
      const current = kernel.read('production', roleProductionAggregateId('production', plan.projectId));
      const retirementCore = { schemaVersion: 'artifact-retirement-plan-1', retirementPlanId: `artifact-retirement-plan-${workspaceHash({ projectId: plan.projectId, cleanupPlanRevision: plan.revision }).slice(7, 47)}`, parentRevision: null, projectId: plan.projectId, cleanupPlanRevision: plan.revision, displayedPlanHash: plan.revision, expectedWorkspaceRootSha256: current.current.workspaceRootSha256, imageKeys: processItems.map((item) => item.imageKey), artifacts: [...pointers.values()].sort((a, b) => compareUnicodeCodePoints(a.artifact.sha256, b.artifact.sha256)).map((entry) => ({ artifact: entry.artifact, roles: [...entry.roles].sort(compareUnicodeCodePoints), sourceRecordRefs: [...entry.sourceRecordRefs].sort(compareUnicodeCodePoints), metadataExceptionRecordRefs: [...entry.sourceRecordRefs].sort(compareUnicodeCodePoints), disposition: 'retire', retentionReasons: [] })), createdAt: input.now ?? new Date().toISOString() };
      retirementPlan = parseArtifactRetirementPlan({ ...retirementCore, revision: workspaceHash(retirementCore) });
      commitRoleProductionRecord(kernel, { commandId: `${input.commandId}-retirement-plan`, entityType: 'ArtifactRetirementPlan', entityId: retirementPlan.retirementPlanId, scopeId: plan.projectId, payload: retirementPlan, now: retirementPlan.createdAt });
    }
    const journalPath = path.join(kernel.root, 'kernel', 'gc', 'plans', `image-retirement-${retirementPlan.revision.slice(7)}.json`);
    const stageRoot = path.join(kernel.root, 'trash', 'image-retirement', retirementPlan.revision.slice(7)); fs.mkdirSync(stageRoot, { recursive: true });
    const entries = [...pointers.values()].map(({ artifact }) => ({ sha256: artifact.sha256, byteLength: artifact.byteLength, casPath: casPath(kernel.root, artifact.sha256), stagedPath: path.join(stageRoot, artifact.sha256.slice(7)), state: 'pending' }));
    const journal = { schemaVersion: 2, projectId: plan.projectId, cleanupPlanRevision: plan.revision, retirementPlanRevision: retirementPlan.revision, commandId: input.commandId, workspaceRootBeforeSha256: kernel.read('production', roleProductionAggregateId('production', plan.projectId)).current.workspaceRootSha256, imageKeys: processItems.map((item) => item.imageKey), entries, state: 'staging', createdAt: retirementPlan.createdAt };
    validateRetirementJournal(kernel, journal);
    writeJson(journalPath, journal);
    for (const [index, entry] of entries.entries()) { const bytes = fs.readFileSync(entry.casPath); if (bytes.length !== entry.byteLength || hashBytes(bytes) !== entry.sha256 || fs.lstatSync(entry.casPath).isSymbolicLink()) throw imageLibraryError('IMAGE_SOURCE_UNREADABLE'); fs.renameSync(entry.casPath, entry.stagedPath); entry.state = 'staged'; writeJson(journalPath, journal); if (input.crashPoint === 'after-first-move' && index === 0) throw imageLibraryError('IMAGE_CLEANUP_SIMULATED_CRASH'); }
    authorizeRetirement(kernel, journal, input.now ?? new Date().toISOString()); journal.state = 'authorized'; writeJson(journalPath, journal);
    for (const [index, entry] of entries.entries()) { fs.rmSync(entry.stagedPath); entry.state = 'retired'; journal.state = 'retiring'; writeJson(journalPath, journal); if (input.crashPoint === 'after-first-unlink' && index === 0) throw imageLibraryError('IMAGE_CLEANUP_SIMULATED_CRASH'); }
    journal.completedAt = input.now ?? new Date().toISOString();
    const receipt = completeRetirement(kernel, journal, journal.completedAt);
    journal.state = 'completed'; writeJson(journalPath, journal); try { fs.rmSync(stageRoot, { recursive: true, force: true }); } catch {}
    return { schemaVersion: 'image-cleanup-result-1', operation: 'purge', planRevision: plan.revision, moved: processItems.length, retained: plan.items.length - processItems.length, actualFreedBytes: receipt.actualFreedBytes, retirementReceiptRevision: receipt.revision, realOrExternalProviderRequests: 0 };
  });
}

function authorizeRetirement(kernel, journal, now) {
  if (retirementAuthorized(kernel, journal)) { persistIndependentRetirement(kernel, journal); return; }
  const lifecycle = new ImageLifecycleService(kernel); const records = [];
  for (const imageKey of journal.imageKeys) { const current = lifecycle.read(journal.projectId, imageKey); if (!current || current.state !== 'trashed') throw imageLibraryError('IMAGE_CLEANUP_PLAN_STALE'); const core = { schemaVersion: 'image-lifecycle-revision-1', lifecycleId: imageLifecycleEntityId(journal.projectId, imageKey), parentRevision: current.revision, projectId: journal.projectId, imageKey, state: 'purged', commandId: `${journal.commandId}-purged-${imageKey.slice(7, 19)}`, reason: 'confirmed-permanent-delete', createdAt: now }; records.push({ entityType: 'ImageLifecycleRevision', entityId: core.lifecycleId, payload: parseImageLifecycleRevision({ ...core, revision: workspaceHash(core) }) }); }
  const receiptId = `artifact-retirement-receipt-${workspaceHash({ projectId: journal.projectId, planRevision: journal.retirementPlanRevision }).slice(7, 47)}`;
  const core = { schemaVersion: 'artifact-retirement-receipt-1', retirementReceiptId: receiptId, projectId: journal.projectId, planRevision: journal.retirementPlanRevision, workspaceRootBeforeSha256: journal.workspaceRootBeforeSha256, workspaceRootAfterSha256: journal.workspaceRootBeforeSha256, state: 'in-progress', entries: journal.entries.map((entry) => ({ sha256: entry.sha256, byteLength: entry.byteLength, state: 'retained', errorCode: null })).sort((a, b) => compareUnicodeCodePoints(a.sha256, b.sha256)), actualFreedBytes: 0, createdAt: now };
  const receipt = parseArtifactRetirementReceipt({ ...core, revision: workspaceHash(core) }); records.push({ entityType: 'ArtifactRetirementReceipt', entityId: receiptId, payload: receipt });
  commitRoleProductionRecords(kernel, { commandId: `${journal.commandId}-retirement-authorize`, scopeId: journal.projectId, records, now });
  persistIndependentRetirement(kernel, journal);
}

function completeRetirement(kernel, journal, now) {
  const existing = readCurrentRoleProductionRecord(kernel, { entityType: 'ArtifactRetirementReceipt', entityId: `artifact-retirement-receipt-${workspaceHash({ projectId: journal.projectId, planRevision: journal.retirementPlanRevision }).slice(7, 47)}`, scopeId: journal.projectId });
  if (existing && parseArtifactRetirementReceipt(existing.payload).state === 'completed') return parseArtifactRetirementReceipt(existing.payload);
  const before = journal.workspaceRootBeforeSha256;
  const after = kernel.read('production', roleProductionAggregateId('production', journal.projectId)).current.workspaceRootSha256;
  const receiptId = `artifact-retirement-receipt-${workspaceHash({ projectId: journal.projectId, planRevision: journal.retirementPlanRevision }).slice(7, 47)}`;
  const core = { schemaVersion: 'artifact-retirement-receipt-1', retirementReceiptId: receiptId, projectId: journal.projectId, planRevision: journal.retirementPlanRevision, workspaceRootBeforeSha256: before, workspaceRootAfterSha256: after, state: 'completed', entries: journal.entries.map((entry) => ({ sha256: entry.sha256, byteLength: entry.byteLength, state: 'retired', errorCode: null })).sort((a, b) => compareUnicodeCodePoints(a.sha256, b.sha256)), actualFreedBytes: journal.entries.reduce((sum, entry) => sum + entry.byteLength, 0), createdAt: now };
  const receipt = parseArtifactRetirementReceipt({ ...core, revision: workspaceHash(core) });
  commitRoleProductionRecord(kernel, { commandId: `${journal.commandId}-retirement-receipt`, entityType: 'ArtifactRetirementReceipt', entityId: receiptId, scopeId: journal.projectId, payload: receipt, now });
  return receipt;
}

function retirementAuthorized(kernel, journal) { if (readIndependentRetirements(kernel, journal.projectId, journal.retirementPlanRevision).size === journal.imageKeys.length) return true; const id = `artifact-retirement-receipt-${workspaceHash({ projectId: journal.projectId, planRevision: journal.retirementPlanRevision }).slice(7, 47)}`; const current = readCurrentRoleProductionRecord(kernel, { entityType: 'ArtifactRetirementReceipt', entityId: id, scopeId: journal.projectId }); return current ? ['in-progress','completed'].includes(parseArtifactRetirementReceipt(current.payload).state) : false; }

function persistIndependentRetirement(kernel, journal) {
  const directory = path.join(kernel.root, 'kernel', 'gc', 'receipts');
  const target = path.join(directory, `image-retirement-${journal.retirementPlanRevision.slice(7)}.json`);
  if (fs.existsSync(target)) return;
  const plan = findRetirementPlan(kernel, journal.projectId, journal.retirementPlanRevision);
  const id = `artifact-retirement-receipt-${workspaceHash({ projectId: journal.projectId, planRevision: journal.retirementPlanRevision }).slice(7, 47)}`;
  const record = readCurrentRoleProductionRecord(kernel, { entityType: 'ArtifactRetirementReceipt', entityId: id, scopeId: journal.projectId });
  if (!plan || !record) throw imageLibraryError('IMAGE_CLEANUP_RECOVERY_CONFLICT');
  const receipt = parseArtifactRetirementReceipt(record.payload);
  if (!['in-progress', 'completed'].includes(receipt.state)) throw imageLibraryError('IMAGE_CLEANUP_RECOVERY_CONFLICT');
  fs.mkdirSync(directory, { recursive: true });
  // This immutable authorization stays outside the replaceable Workspace root.
  const bytes = `${JSON.stringify({ schemaVersion: 'image-retirement-proof-1', plan, receipt })}\n`;
  const temporary = `${target}.${randomUUID()}.tmp`, descriptor = fs.openSync(temporary, 'wx');
  try { fs.writeFileSync(descriptor, bytes); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
  fs.renameSync(temporary, target);
}
function readIndependentRetirements(kernel, projectId, planRevision) {
  const directory = path.join(kernel.root, 'kernel', 'gc', 'receipts'), images = new Map();
  if (!fs.existsSync(directory)) return images;
  for (const name of fs.readdirSync(directory).filter(name => /^image-retirement-[0-9a-f]{64}\.json$/u.test(name))) {
    const proof = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
    if (proof.schemaVersion !== 'image-retirement-proof-1') throw imageLibraryError('IMAGE_CLEANUP_RECOVERY_CONFLICT');
    const plan = parseArtifactRetirementPlan(proof.plan), receipt = parseArtifactRetirementReceipt(proof.receipt);
    if (name !== `image-retirement-${plan.revision.slice(7)}.json` || receipt.projectId !== plan.projectId || receipt.planRevision !== plan.revision || !['in-progress','completed'].includes(receipt.state)) throw imageLibraryError('IMAGE_CLEANUP_RECOVERY_CONFLICT');
    if (plan.projectId === projectId && (!planRevision || plan.revision === planRevision)) for (const imageKey of plan.imageKeys) images.set(imageKey, receipt.revision);
  }
  return images;
}

function validateRetirementJournal(kernel, journal) {
  if (!/^sha256-[0-9a-f]{64}$/u.test(journal.retirementPlanRevision) || !Array.isArray(journal.entries)) throw imageLibraryError('IMAGE_CLEANUP_RECOVERY_CONFLICT');
  const proofPath = path.join(kernel.root, 'kernel', 'gc', 'receipts', `image-retirement-${journal.retirementPlanRevision.slice(7)}.json`);
  const plan = fs.existsSync(proofPath) ? parseArtifactRetirementPlan(JSON.parse(fs.readFileSync(proofPath, 'utf8')).plan) : findRetirementPlan(kernel, journal.projectId, journal.retirementPlanRevision);
  if (!plan || plan.projectId !== journal.projectId || plan.revision !== journal.retirementPlanRevision || plan.cleanupPlanRevision !== journal.cleanupPlanRevision || canonicalJson(plan.imageKeys) !== canonicalJson(journal.imageKeys) || plan.artifacts.length !== journal.entries.length) throw imageLibraryError('IMAGE_CLEANUP_RECOVERY_CONFLICT');
  const seen = new Set();
  for (const entry of journal.entries) {
    const pinned = plan.artifacts.find(item => item.artifact.sha256 === entry.sha256)?.artifact;
    if (!pinned || seen.has(entry.sha256) || entry.byteLength !== pinned.byteLength || path.resolve(entry.casPath) !== casPath(kernel.root, entry.sha256) || path.resolve(entry.stagedPath) !== path.join(kernel.root, 'trash', 'image-retirement', plan.revision.slice(7), entry.sha256.slice(7))) throw imageLibraryError('IMAGE_CLEANUP_RECOVERY_CONFLICT');
    seen.add(entry.sha256);
    for (const target of [entry.casPath, entry.stagedPath]) {
      const relative = path.relative(kernel.root, target);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw imageLibraryError('IMAGE_CLEANUP_RECOVERY_CONFLICT');
      let current = kernel.root;
      for (const segment of relative.split(path.sep)) { current = path.join(current, segment); if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw imageLibraryError('IMAGE_CLEANUP_RECOVERY_CONFLICT'); }
      if (fs.existsSync(target)) { const bytes = fs.readFileSync(target); if (bytes.length !== entry.byteLength || hashBytes(bytes) !== entry.sha256) throw imageLibraryError('IMAGE_SOURCE_UNREADABLE'); }
    }
  }
}

function legacyReceipts(kernel, projectId, result) {
  const artifacts = result.status === 'succeeded' && result.rawArtifact ? [result.rawArtifact, ...result.additionalRawArtifacts].map((artifact, outputIndex) => ({ artifact, outputIndex })) : legacyFailureArtifacts(kernel, result);
  return artifacts.map(({ artifact, outputIndex }) => ({ receiptId: `legacy-${result.resultId}-${outputIndex}`, receiptRevision: workspaceHash({ resultRevision: result.resultRevision, outputIndex, sha256: artifact.sha256 }), resultId: result.resultId, projectId, draftId: result.draftId, planRevision: result.planRevision, taskId: result.taskId, taskRunId: result.taskRunId, attemptId: result.attemptId, requestRevision: result.requestRevision, outputIndex, role: 'generated-image', parentRevision: null, state: result.status === 'succeeded' ? 'decoded' : 'decode-failed', rawArtifact: artifact, normalizedArtifact: null, declaredMediaType: artifact.mediaType, detectedMediaType: result.status === 'succeeded' ? artifact.mediaType : null, width: result.status === 'succeeded' ? result.technical.width : null, height: result.status === 'succeeded' ? result.technical.height : null, rawSha256: artifact.sha256, normalizedSha256: null, pixelHash: result.status === 'succeeded' ? result.technical.pixelHash : null, decoderVersion: result.status === 'succeeded' ? 'legacy-result-v1' : 'legacy-provider-failure-evidence', errorCode: result.status === 'succeeded' ? null : result.errorCode, receivedAt: result.receivedAt, quarantined: result.status !== 'succeeded' }));
}

function legacyFailureArtifacts(kernel, result) {
  if (!result.responseArtifact) return [];
  try { const manifest = JSON.parse(kernel.readPinnedArtifact(result.responseArtifact).toString('utf8')); return Array.isArray(manifest.candidates) ? manifest.candidates.map((entry, index) => ({ artifact: entry.sourceArtifact, outputIndex: Number.isSafeInteger(entry.ordinal) && entry.ordinal >= 0 ? entry.ordinal : index })).filter((entry) => entry.artifact?.sha256) : []; } catch { return []; }
}
function readLifecycle(kernel, projectId, imageKey, retiredImages) { const value = new ImageLifecycleService(kernel).read(projectId, imageKey); if (retiredImages?.has(imageKey)) return { state: 'purged', revision: value?.state === 'purged' ? value.revision : null }; return value ? { state: value.state, revision: value.revision } : { state: 'active', revision: null }; }
function artifactReadable(kernel, artifact) { try { return hashBytes(kernel.readPinnedArtifact(artifact)) === artifact.sha256; } catch { return false; } }
function protectionReasons(kernel, allItems, targetSet, item) {
  const reasons = [];
  if (item.current) reasons.push('current-selection'); if (item.pinned) reasons.push('pinned-result');
  if (allItems.some((other) => other.imageKey !== item.imageKey && !targetSet.has(other.imageKey) && other.lifecycle !== 'purged' && [other.rawSha256, other.normalizedSha256].some((sha) => sha && [item.rawSha256, item.normalizedSha256].includes(sha)))) reasons.push('shared-image-bytes');
  const shas = [item.rawSha256, item.normalizedSha256].filter(Boolean); const allowed = new Set(item.sourceRecordRefs);
  for (const ownerHead of kernel.read('production', 'production:__probe__').root.ownerHeads) {
    const snapshot = kernel.read(ownerHead.owner, ownerHead.aggregateId);
    for (const ref of snapshot.index?.recordRefs ?? []) {
      const key = `${ref.entityType}:${ref.revisionId}`; if (ownerHead.aggregateId === roleProductionAggregateId('production', item.projectId) && (allowed.has(key) || ['ImageOutputReceipt','ImageTaskResult','ProductionImage','NormalizedProductionImage'].includes(ref.entityType) || ownImageMetadata(ref.entityType, kernel.readRecord(ref).payload, item))) continue;
      if (['ImageLifecycleRevision','ImageCleanupPlan','ArtifactRetirementPlan','ArtifactRetirementReceipt'].includes(ref.entityType)) continue;
      const text = canonicalJson(kernel.readRecord(ref).payload); if (shas.some((sha) => text.includes(sha))) { reasons.push(ownerHead.owner === 'delivery' ? 'export-reference' : ownerHead.aggregateId === roleProductionAggregateId('production', item.projectId) ? 'project-reference' : 'cross-project-reference'); break; }
    }
  }
  return [...new Set(reasons)];
}
function findCleanupPlan(kernel, projectId, revision) { const snapshot = kernel.read('production', roleProductionAggregateId('production', projectId)); for (const ref of snapshot.index?.recordRefs ?? []) if (ref.entityType === 'ImageCleanupPlan') { const plan = parseImageCleanupPlan(kernel.readRecord(ref).payload); if (plan.revision === revision) return plan; } throw imageLibraryError('IMAGE_CLEANUP_PLAN_NOT_FOUND'); }
function findCleanupPlanByCommand(kernel, projectId, commandId) { const snapshot = kernel.read('production', roleProductionAggregateId('production', projectId)); for (const ref of snapshot.index?.recordRefs ?? []) if (ref.entityType === 'ImageCleanupPlan') { const plan = parseImageCleanupPlan(kernel.readRecord(ref).payload); if (plan.commandId === commandId) return plan; } return null; }
function assertPlanStillCurrent(kernel, plan) {
  const snapshot = kernel.read('production', roleProductionAggregateId('production', plan.projectId)); const current = readCurrentRoleProductionRecord(kernel, { entityType: 'ImageCleanupPlan', entityId: plan.cleanupPlanId, scopeId: plan.projectId });
  if (!current || current.payload.revision !== plan.revision) throw imageLibraryError('IMAGE_CLEANUP_PLAN_STALE');
  if (snapshot.root.parentWorkspaceRootRevisionId === plan.expectedWorkspaceRootRevisionId && snapshot.head?.parentHeadRevisionId === plan.expectedProductionHeadRevisionId) return;
  const retirement = findRetirementPlanByCleanup(kernel, plan.projectId, plan.revision);
  const retirementCurrent = retirement && snapshot.index?.currentRecordHeads.some((ref) => ref.entityType === 'ArtifactRetirementPlan' && kernel.readRecord(ref).payload.revision === retirement.revision);
  const parentSha = snapshot.root.parentWorkspaceRootRevisionId ? workspaceHash(JSON.parse(fs.readFileSync(path.join(kernel.root, 'snapshots', `${workspacePathSegment(snapshot.root.parentWorkspaceRootRevisionId)}.json`), 'utf8'))) : null;
  if (!retirementCurrent || parentSha !== retirement.expectedWorkspaceRootSha256) throw imageLibraryError('IMAGE_CLEANUP_PLAN_STALE');
}
function cleanupCommitReplay(kernel, plan, commandId) {
  if (plan.operation === 'trash') {
    const lifecycle = new ImageLifecycleService(kernel); const processed = plan.items.filter((entry) => entry.disposition === 'process');
    if (processed.length && processed.every((entry) => { const current = lifecycle.read(plan.projectId, entry.imageKey); return current?.state === 'trashed' && current.commandId === `${commandId}-${entry.imageKey.slice(7, 19)}`; })) return { schemaVersion: 'image-cleanup-result-1', operation: 'trash', planRevision: plan.revision, moved: processed.length, retained: plan.items.length - processed.length, actualFreedBytes: 0, retirementReceiptRevision: null, replayed: true, realOrExternalProviderRequests: 0 };
    return null;
  }
  const snapshot = kernel.read('production', roleProductionAggregateId('production', plan.projectId));
  for (const ref of snapshot.index?.recordRefs ?? []) if (ref.entityType === 'ArtifactRetirementReceipt') { const receipt = parseArtifactRetirementReceipt(kernel.readRecord(ref).payload); const retirementPlan = findRetirementPlan(kernel, plan.projectId, receipt.planRevision); if (retirementPlan?.cleanupPlanRevision === plan.revision && receipt.state === 'completed') return { schemaVersion: 'image-cleanup-result-1', operation: 'purge', planRevision: plan.revision, moved: plan.items.filter((entry) => entry.disposition === 'process').length, retained: plan.items.filter((entry) => entry.disposition === 'retain').length, actualFreedBytes: receipt.actualFreedBytes, retirementReceiptRevision: receipt.revision, replayed: true, realOrExternalProviderRequests: 0 }; }
  return null;
}
function findRetirementPlan(kernel, projectId, revision) { const snapshot = kernel.read('production', roleProductionAggregateId('production', projectId)); for (const ref of snapshot.index?.recordRefs ?? []) if (ref.entityType === 'ArtifactRetirementPlan') { const plan = parseArtifactRetirementPlan(kernel.readRecord(ref).payload); if (plan.revision === revision) return plan; } return null; }
function findRetirementPlanByCleanup(kernel, projectId, cleanupPlanRevision) { const snapshot = kernel.read('production', roleProductionAggregateId('production', projectId)); for (const ref of snapshot.index?.recordRefs ?? []) if (ref.entityType === 'ArtifactRetirementPlan') { const plan = parseArtifactRetirementPlan(kernel.readRecord(ref).payload); if (plan.cleanupPlanRevision === cleanupPlanRevision) return plan; } return null; }
function ownImageMetadata(entityType, payload, item) { if (entityType === 'ImageOutputReceipt') return payload.resultId === item.resultId && payload.outputIndex === item.outputIndex; if (entityType === 'ImageTaskResult') return payload.resultId === item.resultId; if (entityType === 'ProductionImage') return payload.resultRevision === item.resultRevision && payload.rawArtifact?.sha256 === item.rawSha256; if (entityType === 'NormalizedProductionImage') return payload.inputHead?.rawArtifactSha256 === item.rawSha256; return false; }
function imageVariants(items, imageKey) { return items.filter((entry) => entry.imageKey === imageKey); }
function encodeCursor(root, offset) { return Buffer.from(JSON.stringify({ root, offset }), 'utf8').toString('base64url'); }
function decodeCursor(cursor, root) { if (!cursor) return 0; try { const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); if (value.root !== root || !Number.isSafeInteger(value.offset) || value.offset < 0) throw Error(); return value.offset; } catch { throw imageLibraryError('IMAGE_LIBRARY_CURSOR_STALE'); } }
function casPath(root, sha256) { const hex = sha256.slice(7), target = path.resolve(root, 'cas', 'sha256', hex.slice(0, 2), hex), base = path.resolve(root, 'cas', 'sha256'); const relative = path.relative(base, target); if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw imageLibraryError('IMAGE_SOURCE_UNREADABLE'); return target; }
function writeJson(target, value) { fs.mkdirSync(path.dirname(target), { recursive: true }); const temporary = `${target}.${process.pid}.tmp`; fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8'); fs.renameSync(temporary, target); }
function imageLibraryError(code) { return Object.assign(new Error(code), { code }); }
