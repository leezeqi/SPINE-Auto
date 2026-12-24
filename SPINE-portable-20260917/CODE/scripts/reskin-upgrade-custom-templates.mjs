#!/usr/bin/env node
// Batch auto-calibration & non-destructive version upgrade utility for uploaded templates (`assets/templates/custom-*`).
// Usage:
//   node scripts/reskin-upgrade-custom-templates.mjs              # dry-run audit across all uploaded templates
//   node scripts/reskin-upgrade-custom-templates.mjs --apply      # add calibrated TemplateRigProfile versions (keeps old versions/*.json intact)
import fs from 'node:fs';
import path from 'node:path';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { calibrateTemplateDraft } from '../src/modules/reskin/core/partKinds.ts';
import { buildSlotLabels } from '../src/modules/reskin/core/slotLabels.ts';
import { readSkel } from '../src/modules/reskin/skel/codec.ts';
import { createTemplateLibraryHost } from './host-modules/templateLibraryHost.mjs';
import { codeRoot } from './reskin-test-lib.mjs';

const apply = process.argv.includes('--apply');
const force = process.argv.includes('--force');
const customRoot = path.resolve(codeRoot, '..', 'assets', 'templates');
const builtinCatalogFile = path.resolve(codeRoot, 'dist', 'template-assets', 'catalog.json');

if (!fs.existsSync(customRoot)) {
  console.log(`No custom template folder at ${customRoot}; nothing to upgrade.`);
  process.exit(0);
}

const host = createTemplateLibraryHost({
  root: customRoot,
  builtinCatalogFile,
  nodePath: process.execPath,
});

const catalogRes = host.serve('/template-library/catalog.json');
if (catalogRes.status !== 200 || !catalogRes.json) {
  throw new Error(`Failed to read template library catalog (${catalogRes.status})`);
}

const templates = catalogRes.json.templates ?? [];
let calibratedCount = 0;
let skippedAlreadyCalibrated = 0;
let appliedCount = 0;

for (const tpl of templates) {
  const place = path.join(customRoot, tpl.templateId);
  const skelPath = path.join(place, 'files', ...tpl.runtimeSets[0].skeletonPath.split('/'));
  const doc = readSkel(new Uint8Array(fs.readFileSync(skelPath)));

  if (tpl.custom?.rigProfile && !force) {
    skippedAlreadyCalibrated += 1;
    continue;
  }

  const wasAutoTopology = !tpl.custom?.rigProfile || tpl.custom.rigProfile.calibratedBy === 'auto-topology';
  const cleanForCalibration = wasAutoTopology
    ? { ...tpl, custom: { ...tpl.custom, rigProfile: undefined, labels: undefined, faces: undefined } }
    : tpl;
  const calibrated = calibrateTemplateDraft(cleanForCalibration, doc);
  const preserveFaces = wasAutoTopology
    ? calibrated.faces
    : (tpl.custom?.faces && tpl.custom.faces !== 'other' ? tpl.custom.faces : calibrated.faces);
  const mergedLabels = wasAutoTopology
    ? calibrated.labels
    : { ...calibrated.labels, ...(tpl.custom?.labels ?? {}) };
  const rigProfile = {
    ...calibrated.rigProfile,
    facing: preserveFaces === 'other' ? 'front' : preserveFaces,
  };
  const oldLabels = tpl.custom?.labels && Object.keys(tpl.custom.labels).length > 0 ? tpl.custom.labels : {};
  const unchanged = force
    && JSON.stringify(tpl.custom?.kinds ?? null) === JSON.stringify(calibrated.kinds)
    && JSON.stringify(oldLabels) === JSON.stringify(mergedLabels)
    && JSON.stringify(tpl.custom?.rigProfile ?? null) === JSON.stringify(rigProfile)
    && tpl.custom?.idleAnimation === calibrated.idleAnimation
    && (tpl.custom?.idleReferenceTime ?? 0) === calibrated.idleReferenceTime
    && tpl.custom?.faces === preserveFaces;
  if (unchanged) {
    skippedAlreadyCalibrated += 1;
    continue;
  }
  const deadCount = Object.values(rigProfile.partRoles).filter((role) => role.isUnused).length;
  const prevParts = classifyParts(tpl);
  const prevLabels = buildSlotLabels(tpl, prevParts);
  const nextTpl = {
    ...tpl,
    custom: {
      ...tpl.custom,
      kinds: calibrated.kinds,
      labels: Object.keys(mergedLabels).length > 0 ? mergedLabels : undefined,
      rigProfile,
      faces: preserveFaces,
      idleAnimation: calibrated.idleAnimation,
      idleReferenceTime: calibrated.idleReferenceTime,
    },
  };
  const nextParts = classifyParts(nextTpl);
  const nextLabels = buildSlotLabels(nextTpl, nextParts);
  const nextCharLabels = nextParts.filter((p) => p.lane === 'character').map((p) => nextLabels.get(p.regionName));
  if (new Set(nextCharLabels).size !== nextCharLabels.length) {
    throw new Error(`Duplicate character sheet labels after calibration on ${tpl.templateId}: ${nextCharLabels.join(', ')}`);
  }
  let changedRoleCount = 0;
  for (const part of tpl.runtimeSets[0].parts) {
    const rn = part.regionName;
    if ((tpl.custom?.kinds?.[rn] ?? '') !== (calibrated.kinds[rn] ?? '') || (prevLabels.get(rn) ?? '') !== (nextLabels.get(rn) ?? '')) {
      changedRoleCount += 1;
    }
  }

  calibratedCount += 1;
  console.log(
    `[${apply ? 'APPLY' : 'DRY-RUN'}] ${tpl.templateId} (${tpl.custom.code}${tpl.custom.name}): `
    + `archetype=${rigProfile.archetype} facing=${preserveFaces} `
    + `idle=${calibrated.idleAnimation}@${calibrated.idleReferenceTime.toFixed(2)}s `
    + `chains=${rigProfile.softChains.length} deadSlices=${deadCount} updatedParts=${changedRoleCount}`,
  );

  if (apply) {
    const res = await host.dispatch({
      method: 'POST',
      pathname: '/api/template-library/update',
      body: {
        templateId: tpl.templateId,
        expectedUpdatedAt: tpl.custom.updatedAt,
        name: tpl.custom.name,
        code: tpl.custom.code,
        kinds: calibrated.kinds,
        idleAnimation: calibrated.idleAnimation,
        idleReferenceTime: calibrated.idleReferenceTime,
        faces: preserveFaces,
        labels: mergedLabels,
        rigProfile,
      },
    });
    if (res.status !== 200) {
      throw new Error(`Upgrade failed for ${tpl.templateId} (${tpl.templateKey}): ${JSON.stringify(res.body)}`);
    }
    appliedCount += 1;
  }
}

console.log(
  `Summary: total=${templates.length} calibrated=${calibratedCount} `
  + `alreadyHadProfile=${skippedAlreadyCalibrated} applied=${appliedCount}`,
);
