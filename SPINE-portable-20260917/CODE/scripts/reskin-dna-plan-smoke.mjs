#!/usr/bin/env node
// Stage 3 Smoke Verification Suite:
// 1. `TemplateDnaV23` across all 17 shipped `dist` + 43 `custom-*` templates (including all Golden 10 rules).
// 2. Two-stage `ReskinExecutionPlan` (`compilePreExecutionPlan` real `planSheets()` pre-layout proving `502 魔神司马懿`
//    15 large `kl_*` candidates yield `2` optional sheets instead of `Math.ceil(15 / 16) = 1`, + `freezePostPoseExecutionPlan`).
// 3. Persistent atomic `BudgetReservation` ledger + `runner/transport.ts` `sendRequest` + `core/autoAdvance.ts`
//    (concurrent cap enforcement, `design -> pose` pause at `cap = 1`, `operationId` reconnect deduplication,
//    pre-start `prepare` failure release, and terminal `consumed` preservation after downstream local cutout failure).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { codeRoot, readDistCatalog, runTests, templateAssetRoot } from './reskin-test-lib.mjs';
import { readSkel } from '../src/modules/reskin/skel/codec.ts';
import {
  applyTemplateDnaOverrides,
  buildTemplateDna,
  defaultUserReskinConfig,
  TEMPLATE_DNA_ALGORITHM_REVISION,
} from '../src/modules/reskin/core/templateDna.ts';
import {
  compilePreExecutionPlan,
  freezePostPoseExecutionPlan,
  summarizeExecutionPlan,
} from '../src/modules/reskin/core/executionPlan.ts';
import {
  BUDGET_CAP_EXCEEDED_CODE,
  clearBudgetLedgerForTests,
  ensureOperationBudgetReservation,
  getBudgetSummary,
  markBudgetReservationConsumed,
  markBudgetReservationSubmitted,
  releaseBudgetReservation,
  reserveBudgetSlot,
} from '../src/modules/reskin/budgetLedger.ts';
import { executeAutoAdvancePipeline } from '../src/modules/reskin/core/autoAdvance.ts';

// Minimal ESM loader hook so we can ALSO import `src/modules/reskin/runner/transport.ts` directly in Node 24
// without WebGL/IndexedDB/Dexie browser globals.
const fflateUrl = pathToFileURL(
  path.resolve(codeRoot, '.toolchain/npm-workspace/node_modules/fflate/esm/index.mjs'),
).href;

const memRuns = new Map();
const memBlobs = new Map();
globalThis.__DNA_PLAN_SMOKE_STORAGE__ = { memRuns, memBlobs };

function dataModuleUrl(jsSource) {
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(jsSource)}`;
}

const storageShimUrl = dataModuleUrl(`
const { memRuns, memBlobs } = globalThis.__DNA_PLAN_SMOKE_STORAGE__;
export const blobKey = {
  reference: (runId) => \`\${runId}:reference\`,
  referenceThumb: (runId) => \`\${runId}:reference-thumb\`,
  weaponReference: (runId) => \`\${runId}:weapon-reference\`,
  guide: (runId) => \`\${runId}:guide\`,
  guideNoWeapon: (runId) => \`\${runId}:guide-no-weapon\`,
  poseHead: (runId, index) => \`\${runId}:pose-head:\${index}\`,
  sheet: (runId, index) => \`\${runId}:sheet:\${index}\`,
  result: (runId, index) => \`\${runId}:result:\${index}\`,
};
export async function saveRun(record) { memRuns.set(record.runId, structuredClone(record)); }
export async function saveRunWith(record, blobs) {
  for (const [k, b] of blobs) { if (b) memBlobs.set(k, b); else memBlobs.delete(k); }
  memRuns.set(record.runId, structuredClone(record));
}
export async function getRun(runId) { const r = memRuns.get(runId); return r ? structuredClone(r) : undefined; }
export async function listRuns() { return [...memRuns.values()].map((r) => structuredClone(r)); }
export async function deleteRun(runId) { memRuns.delete(runId); }
export async function putBlob(key, blob) { memBlobs.set(key, blob); }
export async function getBlob(key) { return memBlobs.get(key); }
export async function deleteBlob(key) { memBlobs.delete(key); }
export async function listBlobKeys(runId) { return [...memBlobs.keys()].filter((k) => k.startsWith(\`\${runId}:\`)); }
export async function getRunThumbnails() { return {}; }
`);

const noopShimUrl = dataModuleUrl(`
export function reskinModelIssue() { return null; }
export async function prepareImageInput() { throw new Error('UNUSED'); }
export async function captureSpineFrame() { throw new Error('UNUSED'); }
export async function captureSpineFrameWithSnapshot() { throw new Error('UNUSED'); }
export async function loadTemplateRuntime() { throw new Error('UNUSED'); }
export async function loadTemplateSpineFiles() { throw new Error('UNUSED'); }
export async function loadTemplateForReskin() { throw new Error('UNUSED'); }
export function decodePng() { throw new Error('UNUSED'); }
export async function findCurrentTemplate() { return null; }
export async function findRunTemplate() { return null; }
export const WORKFLOW_POLL_MS = 5;
export async function workflowBlobHash() { return 'sha256-0000'; }
export async function prepareWorkflowGeneration() { throw new Error('NOT_MOCKED'); }
export async function startWorkflowGeneration() { throw new Error('NOT_MOCKED'); }
export async function getWorkflowGeneration() { throw new Error('NOT_MOCKED'); }
export async function getWorkflowGenerationBatch() { throw new Error('NOT_MOCKED'); }
export async function receiveWorkflowGeneration() { throw new Error('NOT_MOCKED'); }
export async function cancelWorkflowGeneration() { return false; }
`);

const reskinModuleRoot = path.resolve(codeRoot, 'src/modules/reskin');
const shimMap = new Map([
  [path.resolve(codeRoot, 'src/modules/reskin/storage'), storageShimUrl],
  [path.resolve(codeRoot, 'src/modules/reskin/templateFiles'), noopShimUrl],
  [path.resolve(codeRoot, 'src/modules/reskin/templateLibrary'), noopShimUrl],
  [path.resolve(codeRoot, 'src/modules/image-processing/browserImageInput'), noopShimUrl],
  [path.resolve(codeRoot, 'src/modules/frame-capture/browserCapture'), noopShimUrl],
  [path.resolve(codeRoot, 'src/modules/template-index/staticTemplateRepository'), noopShimUrl],
  [path.resolve(codeRoot, 'src/domain/api-settings/dmxImageBindingManifest'), noopShimUrl],
  [path.resolve(codeRoot, 'src/modules/workflow-generation'), noopShimUrl],
  [path.resolve(codeRoot, 'src/modules/workflow-generation/readScheduler'), noopShimUrl],
]);

module.registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'fflate') return { url: fflateUrl, shortCircuit: true };
    if (specifier === 'pixi.js') return { url: noopShimUrl, shortCircuit: true };
    const parentPath = context.parentURL?.startsWith('file:') ? fileURLToPath(context.parentURL) : '';
    const inRunner = parentPath.startsWith(`${path.join(reskinModuleRoot, 'runner')}${path.sep}`);
    if (inRunner && specifier.startsWith('.')) {
      const targetNoExt = path.resolve(path.dirname(parentPath), specifier).replace(/\.(?:tsx?|mjs|js)$/u, '');
      const shim = shimMap.get(targetNoExt);
      if (shim) return { url: shim, shortCircuit: true };
    }
    if (specifier.startsWith('.') && !path.extname(specifier) && parentPath) {
      const candidateTs = path.resolve(path.dirname(parentPath), `${specifier}.ts`);
      if (fs.existsSync(candidateTs)) {
        return { url: pathToFileURL(candidateTs).href, shortCircuit: true };
      }
      const candidateIdx = path.resolve(path.dirname(parentPath), specifier, 'index.ts');
      if (fs.existsSync(candidateIdx)) {
        return { url: pathToFileURL(candidateIdx).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
});

const { sendRequest, waitForRequest } = await import('../src/modules/reskin/runner/transport.ts');
const { cancelRequested } = await import('../src/modules/reskin/runner/state.ts');

// ---- Template Loaders ----

const distTemplates = readDistCatalog().templates;
function loadDistEntry(templateId) {
  const template = distTemplates.find((t) => t.templateId === templateId);
  assert.ok(template, `Missing dist template ${templateId}`);
  const skelPath = path.join(templateAssetRoot, template.templateId, template.version, ...template.runtimeSets[0].skeletonPath.split('/'));
  const skelBytes = new Uint8Array(fs.readFileSync(skelPath));
  return { id: template.templateId, fullName: template.templateId, template, doc: readSkel(skelBytes) };
}

const customRoot = path.resolve(codeRoot, '..', 'assets', 'templates');
const customMetaList = [];
if (fs.existsSync(customRoot)) {
  for (const d of fs.readdirSync(customRoot, { withFileTypes: true })) {
    if (!d.isDirectory() || !d.name.startsWith('custom-')) continue;
    const folder = path.join(customRoot, d.name);
    const metaFile = path.join(folder, 'template.json');
    if (!fs.existsSync(metaFile)) continue;
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    const verFile = path.join(folder, 'versions', `${meta.version}.json`);
    if (!fs.existsSync(verFile)) continue;
    customMetaList.push({
      id: d.name,
      code: meta.code ?? '',
      name: meta.name ?? '',
      fullName: `${meta.code ?? ''}${meta.name ?? ''}`.trim(),
      folder,
      verFile,
    });
  }
}

function loadCustomMeta(item) {
  const template = JSON.parse(fs.readFileSync(item.verFile, 'utf8'));
  const skelRel = template.runtimeSets?.[0]?.skeletonPath?.split('/');
  if (!skelRel) return null;
  const skelBytes = new Uint8Array(fs.readFileSync(path.join(item.folder, 'files', ...skelRel)));
  return {
    id: item.id,
    code: item.code,
    name: item.name,
    fullName: item.fullName,
    template,
    doc: readSkel(skelBytes),
  };
}

function* iterCustomEntries() {
  for (const item of customMetaList) {
    const loaded = loadCustomMeta(item);
    if (loaded) yield loaded;
  }
}

const targetedCustomCache = new Map();
function findCustom(idOrFullName) {
  const item = customMetaList.find((e) => e.id === idOrFullName || e.fullName === idOrFullName || e.name === idOrFullName);
  assert.ok(item, `Expected custom template ${idOrFullName}`);
  let cached = targetedCustomCache.get(item.id);
  if (!cached) {
    cached = loadCustomMeta(item);
    assert.ok(cached, `Failed to load custom template ${idOrFullName}`);
    targetedCustomCache.set(item.id, cached);
  }
  return cached;
}

const dnaCache = new Map();
function getDna(entry, cache = true) {
  let dna = dnaCache.get(entry.id);
  if (!dna) {
    dna = buildTemplateDna(entry.template, entry.doc);
    if (cache) dnaCache.set(entry.id, dna);
  }
  return dna;
}

function makeFakeChoice() {
  return {
    providerId: 'p',
    providerProfileId: 'pp',
    localModelId: 'm',
    remoteModelId: 'gpt-image-2',
    modelName: 'GPT Image 2',
    providerConfigRevision: 'r',
    manifestRevision: 'mr',
    operationProfileId: 'op',
    bindingId: 'b',
    requestCodecId: 'rc',
    resultCodecId: 'rr',
    capabilities: {
      maxReferenceCount: 4,
      supportedSizes: ['1024x1024', '1536x1024', '1024x1536'],
      supportsAlpha: true,
      maxBatchCount: 1,
    },
  };
}

function makeRunRecord(runId, autoBudgetCap, requestCount = 2, batchId = undefined) {
  const basePlan = {
    sheetIndex: 0,
    width: 1536,
    height: 1024,
    scale: 1,
    backgroundColor: '#808080',
    slots: [],
    detailLossWarning: false,
  };
  const kinds = ['design', 'pose', 'sheet', 'weapon'];
  return {
    runId,
    ...(batchId ? { batchId } : {}),
    createdAt: '2026-12-25T08:00:00.000Z',
    templateId: '217双刀兵',
    templateVersion: 'v1',
    autoAdvance: true,
    autoBudgetCap,
    userPrompt: '',
    status: 'waiting',
    checkpoint: 'design',
    requests: Array.from({ length: requestCount }, (_, idx) => ({
      kind: kinds[idx] ?? 'sheet',
      group: 0,
      plan: basePlan,
      note: '',
      operationId: null,
      finalPrompt: null,
      status: 'pending',
      errorCode: null,
      suspects: [],
      aspectMismatch: false,
    })),
    picks: {},
    lastRepaint: null,
    sheetCount: 1,
    warnings: [],
    suspectRegions: [],
    errorCode: null,
    fake: false,
    remoteModelId: null,
  };
}

await runTests({
  allDistAndCustomTemplatesClassifyCleanlyWithDisjointEntities() {
    assert.equal(TEMPLATE_DNA_ALGORITHM_REVISION, 1);
    assert.equal(distTemplates.length, 17, '17 shipped dist templates');
    if (customMetaList.length > 0) {
      assert.ok(customMetaList.length >= 43, 'at least 43 local custom-* templates');
    }

    const verifyEntryDna = (entry, cacheDna) => {
      const dna = getDna(entry, cacheDna);
      assert.equal(dna.schemaVersion, '2.3', `${entry.fullName}: schemaVersion`);
      assert.equal(dna.algorithmRevision, 1, `${entry.fullName}: algorithmRevision`);
      assert.equal(dna.visibility.totalRegions, entry.template.runtimeSets[0].parts.length, `${entry.fullName}: totalRegions`);

      // Verify strict entity region partition disjointness (no region ever claimed by two entities or weapon + entity).
      const seen = new Map();
      const claim = (owner, regions) => {
        for (const r of regions) {
          assert.ok(!seen.has(r), `${entry.fullName}: region ${r} doubly claimed by ${seen.get(r)} and ${owner}`);
          seen.set(r, owner);
        }
      };
      claim('primaryEntity', dna.primaryEntity.regions);
      for (const comp of dna.companions) {
        claim(comp.assetId, comp.regions);
        assert.ok(comp.instances.length >= 1, `${entry.fullName} ${comp.assetId}: >= 1 instance`);
        assert.equal(
          comp.instances.filter((i) => i.isPrimaryRepresentative).length,
          1,
          `${entry.fullName} ${comp.assetId}: strictly 1 primary representative instance`,
        );
      }
      for (const wg of dna.weaponGroups) {
        claim(wg.groupId, wg.units.map((u) => u.regionName));
      }
      claim('effects', dna.effectRegions);
    };

    for (const t of distTemplates) {
      verifyEntryDna(loadDistEntry(t.templateId), true);
    }
    for (const entry of iterCustomEntries()) {
      verifyEntryDna(entry, false);
    }

    // Verify shipped dist highlights:
    const lvbu = getDna(loadDistEntry('6028吕布'));
    assert.equal(lvbu.primaryEntity.posture, 'grounded_normal', '6028吕布 stands grounded in idle (horse only in coming)');
    assert.equal(lvbu.companions.length, 1);
    assert.equal(lvbu.companions[0].kind, 'mount');
    assert.equal(lvbu.companions[0].activation.presenceMode, 'skill_summoned');
    assert.deepEqual(lvbu.companions[0].activation.activeAnimations, ['coming']);
    assert.equal(lvbu.companions[0].regions.length, 31);
    assert.equal(lvbu.weaponGroups[0].relation, 'single');
    assert.equal(lvbu.weaponGroups[0].units[0].strategy, 'rigid_free_reshape');

    const machao = getDna(loadDistEntry('505魔神马超'));
    assert.equal(machao.primaryEntity.posture, 'mounted_straddle');
    assert.equal(machao.companions.length, 1);
    assert.equal(machao.companions[0].kind, 'mount');
    assert.equal(machao.companions[0].activation.presenceMode, 'resident');
    assert.equal(machao.weaponGroups[0].relation, 'single', '505魔神马超 single transfer weapon (NOT mirrored)');
    assert.equal(machao.weaponGroups[0].constraints.hasSlotTransfer, true);
    assert.equal(machao.weaponGroups[0].units[0].strategy, 'mesh_preserving_repaint');

    // Genuine dual-wielder in dist (`217双刀兵`) vs single-weapon slot-transfer (`6018董卓`) & coupled bow+string (`216火攻兵1`, `6013孙尚香`)
    const shuangdao = getDna(loadDistEntry('217双刀兵'));
    assert.equal(shuangdao.weaponGroups[0].relation, 'mirrored', '217双刀兵 dual-wield mirrored');

    const dongzhuo = getDna(loadDistEntry('6018董卓'));
    assert.equal(dongzhuo.weaponGroups[0].relation, 'single', '6018董卓 single weapon with slot transfer (NOT mirrored)');
    assert.equal(dongzhuo.weaponGroups[0].constraints.hasSlotTransfer, true);

    const huogong = getDna(loadDistEntry('216火攻兵1'));
    const bowGroup216 = huogong.weaponGroups.find((g) => g.units.some((u) => u.regionName === 'gong'));
    assert.equal(bowGroup216?.relation, 'composite', '216火攻兵1 coupled bow+bowstring is composite');
    assert.equal(bowGroup216?.enforceSharedGeometry, true);
    assert.deepEqual(
      bowGroup216?.units.map((u) => u.regionName).sort(),
      ['gong', 'gongxia', 'gongxian'],
      '216火攻兵1 couples upper bow gong, lower limb gongxia, and bowstring gongxian together',
    );
    const arrowGroup216 = huogong.weaponGroups.find((g) => g.units.some((u) => u.regionName === 'gongjian'));
    assert.ok(arrowGroup216 && arrowGroup216 !== bowGroup216, '216火攻兵1 rigid arrow gongjian is separate from composite bow');

    const zhangfei = getDna(loadDistEntry('500魔神张飞'));
    assert.equal(zhangfei.weaponGroups.length, 0, '500魔神张飞 anatomical forearms/plumes must NEVER be classified as weaponGroups');

    const sunshangxiang = getDna(loadDistEntry('6013孙尚香'));
    const bowGroup6013 = sunshangxiang.weaponGroups.find((g) => g.units.some((u) => u.regionName === 'gonga2'));
    assert.equal(bowGroup6013?.relation, 'composite', '6013孙尚香 coupled bow+bowstring is composite');
    assert.equal(bowGroup6013?.enforceSharedGeometry, true);

    const zj1 = getDna(loadDistEntry('主角1'));
    assert.equal(zj1.primaryEntity.posture, 'grounded_normal');
    assert.equal(zj1.companions.length, 1);
    assert.equal(zj1.companions[0].activation.presenceMode, 'skill_summoned');
    assert.ok(zj1.companions[0].activation.activeAnimations.includes('skill_charge'));
    assert.ok(zj1.sharedLrPairs.some((p) => p.regionName === 'z_jiao_02'), '主角1 shared foot z_jiao_02');
  },

  golden10AndMultiWeaponTemplatesMatchFrozenSpec() {
    if (customMetaList.length === 0) return;

    // 1. `502 魔神司马懿` (`custom-c512e00e16e6`)
    const simayi = getDna(findCustom('custom-c512e00e16e6'));
    assert.equal(simayi.primaryEntity.posture, 'floating_airborne', '502 floating airborne posture');
    assert.equal(simayi.primaryEntity.regions.length, 30, '502 protagonist 30 character regions');
    assert.equal(simayi.companions.length, 1, '502 1 phantom_avatar companion');
    const phantom = simayi.companions[0];
    assert.equal(phantom.kind, 'phantom_avatar');
    assert.equal(phantom.regions.length, 41, '502 phantom subtree has all 41 regions (34 kl_* + 7 phantom cape/hair/sleeve slices)');
    for (const capeSlice of ['yidai1', 'yidai2', 'yidai3', 'yidai4', 'z_houfa', 'z_z_yuoyixiu22', 'z_z_zuoyixiu22']) {
      assert.ok(phantom.regions.includes(capeSlice), `502 phantom owns ${capeSlice}`);
      assert.ok(!simayi.primaryEntity.regions.includes(capeSlice), `502 protagonist excludes phantom ${capeSlice}`);
    }
    assert.equal(simayi.weaponGroups.length, 1);
    assert.equal(simayi.weaponGroups[0].units[0].regionName, 'wuqibing');
    assert.equal(simayi.weaponGroups[0].units[0].gateMetrics.failureReason, 'deforming-mesh');
    assert.equal(simayi.weaponGroups[0].units[0].strategy, 'mesh_preserving_repaint');
    assert.ok(
      simayi.sharedLrPairs.every((p) => p.splitByDefault === (p.liveBothSides === true)),
      '502 single-sided foot meshes (liveBothSides=false) do not false-positive split by default',
    );

    // 2. `主角召唤` 4 variants (`custom-434e68bab274`, `custom-0a2210b32adf`, `custom-a515288773b1`, `custom-b50e6f7434be`)
    for (const zjId of ['custom-434e68bab274', 'custom-0a2210b32adf', 'custom-a515288773b1', 'custom-b50e6f7434be']) {
      const zj = getDna(findCustom(zjId));
      assert.equal(zj.primaryEntity.posture, 'grounded_normal', `${zjId} idle posture is grounded_normal (NOT straddle)`);
      assert.equal(zj.companions.length, 1, `${zjId} 1 horse companion`);
      const horse = zj.companions[0];
      assert.equal(horse.kind, 'mount');
      assert.equal(horse.activation.presenceMode, 'skill_summoned', `${zjId} horse skill_summoned`);
      assert.ok(horse.activation.activeAnimations.includes('skill_charge2'), `${zjId} horse active in skill_charge2`);
      assert.equal(horse.activeRegions.length, 26, `${zjId} 26 active mounted horse regions`);
      assert.equal(horse.unmountedRegions.length, 1, `${zjId} 1 static_unmounted dead horse slice`);
      assert.ok(zj.visibility.staticUnmountedRegions.includes(horse.unmountedRegions[0]));
      assert.equal(horse.activation.referenceFrame.sampleTime.animation, 'skill_charge2', `${zjId} optimal referenceFrame inside skill_charge2`);
      assert.equal(horse.activation.referenceFrame.mountedRegionCount, 26);
    }

    // 3. `211 祝融` (`custom-06c8ea9a4e97`)
    const zhurong = getDna(findCustom('custom-06c8ea9a4e97'));
    assert.equal(zhurong.primaryEntity.rootBone, 2, '211 protagonist root bone 2:ren');
    assert.equal(zhurong.primaryEntity.rootBoneName, 'ren');
    assert.equal(zhurong.primaryEntity.regions.length, 27, '211 protagonist 27 regions');
    assert.equal(zhurong.companions.length, 2, '211 2 companion assets (mount bird + falcon)');
    const mountBird = zhurong.companions.find((c) => c.subtreeRootBone === 8);
    const falcon = zhurong.companions.find((c) => c.subtreeRootBone === 66);
    assert.ok(mountBird && falcon, '211 both 8:ji and 66:niao2 detected');
    assert.equal(mountBird.kind, 'mount');
    assert.equal(mountBird.regions.length, 15, '211 mount bird 15 regions');
    assert.equal(mountBird.instances.length, 1, '211 mount bird 1 instance');
    assert.equal(falcon.kind, 'pet_bird');
    assert.equal(falcon.regions.length, 11, '211 falcon 11 unique textures');
    assert.equal(falcon.instances.length, 2, '211 falcon 2 CompanionInstances');
    assert.deepEqual(
      falcon.instances.map((i) => `${i.rootBone}:${i.rootBoneName}`),
      ['67:niao2zx', '142:niao2zx2'],
    );

    // 4. `234 孟获` (`custom-11f0f4dec4ca`)
    const menghuo = getDna(findCustom('custom-11f0f4dec4ca'));
    assert.equal(menghuo.weaponGroups.length, 1);
    assert.equal(menghuo.weaponGroups[0].relation, 'state_swap');
    assert.equal(menghuo.weaponGroups[0].enforceSharedGeometry, true);
    assert.deepEqual(
      menghuo.weaponGroups[0].units.map((u) => u.regionName).sort(),
      ['wq', 'wq2'],
    );
    assert.ok(
      menghuo.weaponGroups[0].units.every((u) => u.strategy === 'mesh_preserving_repaint'),
      '234 whole state_swap group demoted to mesh_preserving_repaint',
    );

    // 5. `201 张宝` (`custom-966e06b66db6`) & `233 华佗` (`custom-0673f1c8372a`)
    const zhangbao = getDna(findCustom('custom-966e06b66db6'));
    const fanGroup = zhangbao.weaponGroups.find((g) => g.units.some((u) => u.regionName === 'shanzi'));
    const zitherGroups = zhangbao.weaponGroups.filter((g) => g !== fanGroup);
    assert.ok(fanGroup, '201 fan group found');
    assert.equal(fanGroup.relation, 'composite');
    assert.deepEqual(fanGroup.units.map((u) => u.regionName).sort(), ['shanzi', 'shanzi1']);
    assert.ok(fanGroup.units.every((u) => u.strategy === 'rigid_free_reshape'), '201 composite fan stays rigid_free_reshape');
    assert.ok(zitherGroups.length >= 1 && zitherGroups.every((g) => g.units.every((u) => u.strategy === 'mesh_preserving_repaint')));

    const huatuo = getDna(findCustom('custom-0673f1c8372a'));
    const staffGroup = huatuo.weaponGroups.find((g) => g.units.some((u) => u.regionName === 'h_139'));
    const charmGroup = huatuo.weaponGroups.find((g) => g.units.some((u) => u.regionName === 'h_138'));
    assert.ok(staffGroup && charmGroup && staffGroup !== charmGroup, '233 rigid staff separated from flexible charm');
    assert.equal(staffGroup.units[0].strategy, 'rigid_free_reshape');
    assert.equal(charmGroup.units[0].strategy, 'mesh_preserving_repaint');

    // 6. `6017 典韦` (`custom-ca7fa33ecbb2`) vs single-weapon slot-transfer custom rigs (`227长戟兵`, `213铁甲兵`, `6007李典`, `210南蛮女卫`)
    const dianwei = getDna(findCustom('custom-ca7fa33ecbb2'));
    assert.equal(dianwei.weaponGroups.length, 1);
    assert.equal(dianwei.weaponGroups[0].relation, 'mirrored');
    assert.equal(dianwei.weaponGroups[0].units[0].strategy, 'rigid_free_reshape');
    for (const singleTransferName of ['227长戟兵', '213铁甲兵', '6007李典', '210南蛮女卫']) {
      const stDna = getDna(findCustom(singleTransferName));
      assert.equal(stDna.weaponGroups[0].relation, 'single', `${singleTransferName} is single with slot transfer (NOT mirrored)`);
      assert.equal(stDna.weaponGroups[0].constraints.hasSlotTransfer, true);
    }

    // 7. `200 刀兵` (`custom-f0cf5b135f86`)
    const daobing = getDna(findCustom('custom-f0cf5b135f86'));
    assert.ok(daobing.visibility.staticUnmountedRegions.includes('dao2'), '200 dao2 static_unmounted');
    assert.equal(daobing.weaponGroups.length, 1);
    assert.equal(daobing.weaponGroups[0].relation, 'single');
    assert.deepEqual(daobing.weaponGroups[0].units.map((u) => u.regionName), ['dao1']);
    assert.equal(
      daobing.weaponGroups[0].units[0].strategy,
      'mesh_preserving_repaint',
      '200 dao1 non-affine trapezoid mesh (fitError=11.23px > 1.5px, worldResidual=3.024 > 1.5) protected by 4-Gate via mesh_preserving_repaint',
    );

    // 8. `228 庞德` (`custom-689d765a84a1`)
    const pangde = getDna(findCustom('custom-689d765a84a1'));
    assert.equal(pangde.weaponGroups.length, 1);
    assert.equal(pangde.weaponGroups[0].relation, 'independent');
    assert.equal(pangde.weaponGroups[0].enforceSharedGeometry, false);
    assert.deepEqual(pangde.weaponGroups[0].units.map((u) => u.regionName).sort(), ['00z_7', 'dun']);
    assert.ok(pangde.weaponGroups[0].units.every((u) => u.strategy === 'rigid_free_reshape'));

    // 9. `206 樊稠` (`custom-2c41b9b21972`)
    const fanchou = getDna(findCustom('custom-2c41b9b21972'));
    assert.equal(fanchou.weaponGroups.length, 1);
    assert.equal(fanchou.weaponGroups[0].relation, 'chain');
    const tieqiu = fanchou.weaponGroups[0].units.find((u) => u.regionName === 'tieqiu');
    const links = fanchou.weaponGroups[0].units.filter((u) => u.regionName !== 'tieqiu');
    assert.equal(tieqiu?.strategy, 'rigid_free_reshape');
    assert.equal(links.length, 2);
    assert.ok(links.every((u) => u.strategy === 'repeating_chain_tile'));

    // 10. `6002 赵忠` (`custom-7fb9ab71efaa`)
    const zhaozhong = getDna(findCustom('custom-7fb9ab71efaa'));
    assert.equal(zhaozhong.weaponGroups.length, 1);
    assert.equal(zhaozhong.weaponGroups[0].relation, 'articulated');
    assert.equal(zhaozhong.weaponGroups[0].enforceSharedGeometry, true);
    assert.deepEqual(zhaozhong.weaponGroups[0].constraints, {
      hasStateSwap: true,
      hasSharedTexture: true,
      hasPivotCoupling: true,
      hasSlotTransfer: true,
      hasRigidAssembly: false,
    });
    assert.ok(zhaozhong.weaponGroups[0].units.every((u) => u.strategy === 'mesh_preserving_repaint'));

    // 11. `6009 沙摩柯` (`custom-4ad1a11c2fae`)
    const shamoke = getDna(findCustom('custom-4ad1a11c2fae'));
    assert.equal(shamoke.weaponGroups.length, 1);
    assert.ok(shamoke.weaponGroups[0].units[0].gateMetrics.minFullControlBoneShare < 0.98);
    assert.equal(shamoke.weaponGroups[0].units[0].strategy, 'mesh_preserving_repaint');

    // 12. Verify `applyTemplateDnaOverrides` non-destructive patching
    const patched = applyTemplateDnaOverrides(simayi, {
      primaryPosture: 'grounded_normal',
      companionOverrides: { [phantom.assetId]: { defaultPolicy: 'harmonize' } },
      sharedLrSplits: { z_youjiao: false, z_zuojiao: false },
    });
    assert.equal(patched.primaryEntity.posture, 'grounded_normal');
    assert.equal(patched.companions[0].defaultPolicy, 'harmonize');
    assert.ok(patched.sharedLrPairs.every((p) => p.splitByDefault === false));
    assert.equal(simayi.primaryEntity.posture, 'floating_airborne', 'original DNA untouched');
  },

  twoStageExecutionPlanUsesRealPlanSheetsAndValidatesAutoBudgetCap() {
    if (customMetaList.length > 0) {
      const entry502 = findCustom('custom-c512e00e16e6');
      const dna502 = getDna(entry502);
      const phantom = dna502.companions[0];

      // All 41 active demotable phantom slices included so Stage A `maxTotal` is a true upper bound for Stage B!
      assert.equal(phantom.completionCandidateRegions.length, 41, 'All 41 active phantom slices included in completion candidates');

      const config = defaultUserReskinConfig(dna502, {
        partMode: 'free',
        withDesign: true,
        hasWeaponReference: false,
        weaponPolicy: 'keep_original',
        sharedLRPolicy: 'auto_dna',
        autoBudgetCap: 8,
      });
      const prePlan = compilePreExecutionPlan({
        template: entry502.template,
        dna: dna502,
        config,
        backgroundHex: '#808080',
      });

      assert.equal(prePlan.maxOptionalCompletionSheets, 3, 'real planSheets() proves 41 phantom slices require at most 3 sheets');
      assert.deepEqual(prePlan.optionalCompletionRange, [0, 3]);
      assert.equal(prePlan.designRequests, 1);
      assert.equal(prePlan.protagonistPoseRequests, 1);
      assert.equal(prePlan.companionPoseRequests, 1);
      assert.equal(prePlan.virtualLrSlots.length, 0, '502 single-sided feet (liveBothSides=false) produce 0 false-positive virtual L/R slots');
      assert.equal(prePlan.maxTotal, prePlan.baseRequests + 3);

      // Genuine dual-mounted LRshare rig (`程远志` `custom-1b68af3659fc`) expands virtual L/R slots under `'auto_dna'`:
      const entryCyz = findCustom('custom-1b68af3659fc');
      const dnaCyz = getDna(entryCyz);
      const prePlanCyz = compilePreExecutionPlan({
        template: entryCyz.template,
        dna: dnaCyz,
        config: defaultUserReskinConfig(dnaCyz, { partMode: 'free', withDesign: true, sharedLRPolicy: 'auto_dna' }),
        backgroundHex: '#808080',
      });
      assert.ok(prePlanCyz.virtualLrSlots.length >= 2, '程远志 liveBothSides=true expands virtual L/R slots under auto_dna');

      const summaryPre = summarizeExecutionPlan(prePlan);
      assert.equal(summaryPre.stage, 'pre');
      assert.deepEqual(summaryPre.optionalCompletionRange, [0, 3]);

      // Stage B: 3 actual low-vis strips (`kl_fa6`, `kl_81`, `kl_fa5`) fit in 1 completion sheet -> within cap
      const earlyConsumed = prePlan.designRequests + prePlan.protagonistPoseRequests + prePlan.companionPoseRequests;
      const cappedConfigPlan = compilePreExecutionPlan({
        template: entry502.template,
        dna: dna502,
        config: { ...config, autoBudgetCap: prePlan.baseRequests + 1 },
      });
      const frozenOk = freezePostPoseExecutionPlan(cappedConfigPlan, ['kl_fa6', 'kl_81', 'kl_fa5'], earlyConsumed);
      assert.equal(frozenOk.status, 'ok');
      assert.equal(frozenOk.completionSheets.length, 1);
      assert.equal(frozenOk.totalRequests, prePlan.baseRequests + 1);

      // Stage B: All 41 phantom slices need 3 completion sheets -> exceeds `baseRequests + 1` cap and stays <= Stage A `maxTotal`!
      const frozenPaused = freezePostPoseExecutionPlan(
        cappedConfigPlan,
        phantom.completionCandidateRegions,
        earlyConsumed,
      );
      assert.equal(frozenPaused.status, 'paused_budget_cap');
      assert.equal(frozenPaused.completionSheets.length, 3);
      assert.equal(frozenPaused.totalRequests, prePlan.baseRequests + 3);
      assert.ok(frozenPaused.totalRequests <= prePlan.maxTotal, 'Stage B frozen total never breaches Stage A maxTotal ceiling');

      // Stage B with `onCapExceeded: 'fallback_harmonize'` degrades optional completion sheets cleanly to fit cap!
      const frozenHarmonize = freezePostPoseExecutionPlan(
        cappedConfigPlan,
        phantom.completionCandidateRegions,
        earlyConsumed,
        { onCapExceeded: 'fallback_harmonize' },
      );
      assert.equal(frozenHarmonize.status, 'fallback_harmonize');
      assert.equal(frozenHarmonize.completionSheets.length, 0);
      assert.equal(frozenHarmonize.wouldHaveNeededCompletionSheets.length, 3);
      assert.equal(frozenHarmonize.totalRequests, prePlan.baseRequests);
    }
  },

  async budgetLedgerEnforcesConcurrentCapReconnectAndNeverRefundsConsumedAfterLocalCutoutFailure() {
    await clearBudgetLedgerForTests();

    // 1. Atomic concurrent reservation race (`cap = 2`, 6 parallel callers -> 2 succeed, 4 blocked with RESKIN_BUDGET_CAP_EXCEEDED)
    const batchId = 'batch-race-1';
    const parallelResults = await Promise.all(
      [0, 1, 2, 3, 4, 5].map((idx) =>
        reserveBudgetSlot({
          runId: `run-race-${idx}`,
          batchId,
          requestIndex: 0,
          cap: 2,
        }),
      ),
    );
    const winners = parallelResults.filter((r) => r.ok);
    const losers = parallelResults.filter((r) => !r.ok);
    assert.equal(winners.length, 2, 'strictly 2 concurrent callers acquire slots');
    assert.equal(losers.length, 4, '4 overflow concurrent callers blocked atomically');
    assert.ok(losers.every((l) => l.errorCode === BUDGET_CAP_EXCEEDED_CODE));

    // Release 1 pre-start reservation -> 1 new caller can reserve; transition both to submitted + consumed -> terminal!
    await releaseBudgetReservation(winners[0].reservation.reservationId);
    const replacement = await reserveBudgetSlot({ runId: 'run-race-replace', batchId, requestIndex: 0, cap: 2 });
    assert.equal(replacement.ok, true, 'pre-start released slot becomes reusable');
    await markBudgetReservationSubmitted(winners[1].reservation.reservationId, 'op-race-1');
    await markBudgetReservationSubmitted(replacement.reservation.reservationId, 'op-race-2');
    // Reconnecting / re-polling `op-race-1` reuses existing reservation without double counting!
    const reconnected = await ensureOperationBudgetReservation({
      runId: winners[1].reservation.runId,
      batchId,
      requestIndex: 0,
      operationId: 'op-race-1',
    });
    assert.equal(reconnected.reservationId, winners[1].reservation.reservationId, 'reconnect reuses existing operationId reservation');
    await markBudgetReservationConsumed({ operationId: 'op-race-1' });
    // Attempting to release a `consumed` reservation MUST be refused!
    const afterReleaseAttempt = await releaseBudgetReservation(winners[1].reservation.reservationId);
    assert.equal(afterReleaseAttempt?.status, 'consumed', 'consumed reservation refuses release');
    const summaryRace = await getBudgetSummary({ runId: 'run-race-1', batchId });
    assert.equal(summaryRace.occupied, 2);
    assert.equal(summaryRace.consumed, 1);
    assert.equal(summaryRace.submitted, 1);
    assert.equal(summaryRace.released, 1);

    // 2. End-to-end `sendRequest` (`runner/transport.ts`) + `executeAutoAdvancePipeline` (`core/autoAdvance.ts`):
    //    `design -> pose` with `autoBudgetCap = 1` MUST execute `design` (1 paid call) and block `pose` before `deps.prepare`/`deps.start`!
    await clearBudgetLedgerForTests();
    memRuns.clear();
    memBlobs.clear();

    const choice = makeFakeChoice();
    let prepareCalls = 0;
    let startCalls = 0;
    const resultBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });

    const makeMockTransportDeps = (options = {}) => ({
      pollMs: 1,
      prepare: async (input) => {
        prepareCalls += 1;
        if (options.failPrepare) throw new Error('UPLOAD_PREPARE_FAILED');
        if (options.cancelDuringPrepare) cancelRequested.add(options.cancelDuringPrepare);
        return {
          ...input,
          operationId: `op-live-${prepareCalls}`,
          finalPrompt: 'compiled prompt',
        };
      },
      start: async () => {
        startCalls += 1;
      },
      get: async (operationId, projectId) => ({
        generationId: operationId,
        projectId,
        status: 'complete',
        outputs: [{ outputIndex: 0 }],
      }),
      getBatch: async () => [],
      receive: async (_receipt, write) => {
        await write({ outputIndex: 0, blob: resultBlob });
      },
      cancel: async () => true,
    });

    // 2a. Verify `deps.prepare` failure and pre-start cancellation release reservation cleanly:
    const runPrepFail = makeRunRecord('run-prep-fail', 1, 1);
    memRuns.set(runPrepFail.runId, structuredClone(runPrepFail));
    const prepFailOut = await sendRequest(runPrepFail, 0, choice, makeMockTransportDeps({ failPrepare: true }), [], 'test', 'reskin-design');
    assert.equal(prepFailOut.outcome, 'failed');
    assert.equal((await getBudgetSummary({ runId: runPrepFail.runId })).occupied, 0, 'prepare failure released slot');

    const runCancelPreStart = makeRunRecord('run-cancel-prestart', 1, 1);
    memRuns.set(runCancelPreStart.runId, structuredClone(runCancelPreStart));
    const cancelOut = await sendRequest(
      runCancelPreStart,
      0,
      choice,
      makeMockTransportDeps({ cancelDuringPrepare: runCancelPreStart.runId }),
      [],
      'test',
      'reskin-design',
    );
    cancelRequested.delete(runCancelPreStart.runId);
    assert.equal(cancelOut.outcome, 'cancelled');
    assert.equal(startCalls, 0, 'deps.start never called when cancelled during prepare');
    assert.equal((await getBudgetSummary({ runId: runCancelPreStart.runId })).occupied, 0, 'pre-start cancel released slot');

    // 2b. Verify `design -> pose` sequential auto-advance with `autoBudgetCap = 1`:
    prepareCalls = 0;
    startCalls = 0;
    let stateCap1 = makeRunRecord('run-cap-1-design-pose', 1, 1);
    memRuns.set(stateCap1.runId, structuredClone(stateCap1));
    const transportDeps = makeMockTransportDeps();

    const autoOut = await executeAutoAdvancePipeline({
      runId: stateCap1.runId,
      choice,
      isStopped: () => false,
      isDeleted: () => false,
      onStepUpdate: () => {},
      onRecordChanged: () => {},
      deps: {
        getRun: async () => structuredClone(stateCap1),
        setReskinMeta: async (_id, patch) => {
          if ('autoAdvance' in patch) stateCap1.autoAdvance = patch.autoAdvance;
          return structuredClone(stateCap1);
        },
        generateDesign: async () => {
          const out = await sendRequest(stateCap1, 0, choice, transportDeps, [], 'design', 'reskin-design');
          stateCap1.requests[0].status = out.outcome === 'received' ? 'received' : 'failed';
          stateCap1.requests[0].errorCode = out.errorCode;
          if (out.errorCode) stateCap1.errorCode = out.errorCode;
          return structuredClone(stateCap1);
        },
        acceptDesign: async () => {
          stateCap1.design = 0;
          stateCap1.checkpoint = 'pose';
          return structuredClone(stateCap1);
        },
        drawPose: async () => {
          stateCap1.requests.push({
            kind: 'pose',
            group: 0,
            design: 0,
            plan: stateCap1.requests[0].plan,
            note: '',
            operationId: null,
            finalPrompt: null,
            status: 'pending',
            errorCode: null,
            suspects: [],
            aspectMismatch: false,
          });
          const idx = stateCap1.requests.length - 1;
          const out = await sendRequest(stateCap1, idx, choice, transportDeps, [], 'pose', 'reskin-pose');
          stateCap1.requests[idx].status = out.outcome === 'received' ? 'received' : 'failed';
          stateCap1.requests[idx].errorCode = out.errorCode;
          if (out.errorCode) stateCap1.errorCode = out.errorCode;
          return structuredClone(stateCap1);
        },
        acceptPose: async () => structuredClone(stateCap1),
        generateReskinRun: async () => structuredClone(stateCap1),
        setReskinCheckpoint: async () => structuredClone(stateCap1),
      },
    });

    assert.equal(autoOut.status, 'paused-budget', 'design -> pose paused cleanly at cap = 1');
    assert.equal(autoOut.errorCode, BUDGET_CAP_EXCEEDED_CODE);
    assert.equal(startCalls, 1, 'strictly 1 upstream start call (design); pose never sent');
    // Even a direct manual `sendRequest` call on request #1 is blocked by `transport.ts`!
    stateCap1.requests.push({
      kind: 'pose',
      group: 0,
      design: 0,
      plan: stateCap1.requests[0].plan,
      note: '',
      operationId: null,
      finalPrompt: null,
      status: 'pending',
      errorCode: null,
      suspects: [],
      aspectMismatch: false,
    });
    const directBlocked = await sendRequest(stateCap1, 1, choice, transportDeps, [], 'pose', 'reskin-pose');
    assert.equal(directBlocked.outcome, 'failed');
    assert.equal(directBlocked.errorCode, BUDGET_CAP_EXCEEDED_CODE);
    assert.equal(startCalls, 1, 'direct sendRequest blocked before prepare/start');

    // 2c. Verify local cutout failure AFTER upstream model completes NEVER refunds `consumed` quota!
    const runCutoutFail = makeRunRecord('run-local-cutout-fail', 1, 2);
    memRuns.set(runCutoutFail.runId, structuredClone(runCutoutFail));
    const sheetOut = await sendRequest(runCutoutFail, 0, choice, transportDeps, [], 'sheet', 'reskin-sheet');
    assert.equal(sheetOut.outcome, 'received');
    // Simulate downstream local cutout / weapon skeleton rewrite throwing an error and marking `request.status = 'failed'`:
    runCutoutFail.requests[0].status = 'failed';
    runCutoutFail.requests[0].errorCode = 'RESKIN_CUTOUT_EMPTY';

    // Re-polling `waitForRequest` on the same operationId does NOT double-charge, and quota stays `consumed = 1`:
    await waitForRequest(runCutoutFail, 0, transportDeps);
    const ledgerAfterCutoutFail = await getBudgetSummary({ runId: runCutoutFail.runId });
    assert.equal(ledgerAfterCutoutFail.consumed, 1, 'quota remains consumed despite request.status = failed');
    assert.equal(ledgerAfterCutoutFail.occupied, 1);

    // Attempting a 2nd paid call under `autoBudgetCap = 1` MUST still be blocked because the 1st call already consumed real model quota!
    const retryAfterLocalFail = await sendRequest(runCutoutFail, 1, choice, transportDeps, [], 'sheet-retry', 'reskin-sheet');
    assert.equal(retryAfterLocalFail.outcome, 'failed');
    assert.equal(retryAfterLocalFail.errorCode, BUDGET_CAP_EXCEEDED_CODE, 'local cutout failure never refunds consumed model quota');

    // 2d. Verify legacy `autoBudgetCap == null` stays 100% unrestricted:
    const runUnrestricted = makeRunRecord('run-unrestricted', null, 3);
    memRuns.set(runUnrestricted.runId, structuredClone(runUnrestricted));
    for (let i = 0; i < 3; i += 1) {
      const uOut = await sendRequest(runUnrestricted, i, choice, transportDeps, [], `req-${i}`, 'reskin-sheet');
      assert.equal(uOut.outcome, 'received');
    }
  },
});

process.exit(process.exitCode ?? 0);
