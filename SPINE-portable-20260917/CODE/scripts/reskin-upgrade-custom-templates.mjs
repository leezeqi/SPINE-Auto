#!/usr/bin/env node
// Batch auto-calibration & non-destructive version upgrade utility for uploaded templates (`assets/templates/custom-*`).
// Usage:
//   node scripts/reskin-upgrade-custom-templates.mjs                       # dry-run audit across all uploaded templates
//   node scripts/reskin-upgrade-custom-templates.mjs --apply               # add calibrated TemplateRigProfile versions (keeps old versions/*.json intact)
//   node scripts/reskin-upgrade-custom-templates.mjs --sync-weapon --apply # refresh derived `custom.weapon` 4-gate cache in-place across versions/*.json without changing version hashes
//   node scripts/reskin-upgrade-custom-templates.mjs --sync-dna-in-place --apply # hydrate full `custom.templateDna` (`TemplateDnaV23`) in-place across all versions/*.json without changing version hashes
//   node scripts/reskin-upgrade-custom-templates.mjs --upgrade-dna         # dry-run Template DNA v2.3 recalibration by algorithmRevision (preserving user manual overrides)
//   node scripts/reskin-upgrade-custom-templates.mjs --upgrade-dna --apply # persist Template DNA v2.3 revision stamp & summary non-destructively (keeping old versions/*.json intact)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { calibrateTemplateDraft } from '../src/modules/reskin/core/partKinds.ts';
import { buildSlotLabels } from '../src/modules/reskin/core/slotLabels.ts';
import { buildTemplateDna, TEMPLATE_DNA_ALGORITHM_REVISION } from '../src/modules/reskin/core/templateDna.ts';
import { auditWeaponRigidity } from '../src/modules/reskin/core/weaponSkeleton.ts';
import { readSkel } from '../src/modules/reskin/skel/codec.ts';
import { createTemplateLibraryHost } from './host-modules/templateLibraryHost.mjs';
import { codeRoot } from './reskin-test-lib.mjs';

const apply = process.argv.includes('--apply');
const force = process.argv.includes('--force');
const syncWeaponOnly = process.argv.includes('--sync-weapon');
const syncDnaInPlaceOnly = process.argv.includes('--sync-dna-in-place');
const upgradeDnaOnly = process.argv.includes('--upgrade-dna');
const rootFlagIdx = process.argv.indexOf('--root');
const customRoot = rootFlagIdx >= 0 && process.argv[rootFlagIdx + 1]
  ? path.resolve(process.argv[rootFlagIdx + 1])
  : path.resolve(codeRoot, '..', 'assets', 'templates');
const builtinCatalogFile = path.resolve(codeRoot, 'dist', 'template-assets', 'catalog.json');

if (!fs.existsSync(customRoot)) {
  console.log(`No custom template folder at ${customRoot}; nothing to upgrade.`);
  process.exit(0);
}

function writeJsonAtomic(filename, value) {
  const temporary = `${filename}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 1)}\n`, { flag: 'wx' });
  fs.renameSync(temporary, filename);
}

if (syncWeaponOnly) {
  const containers = [customRoot, path.join(customRoot, '_回收站')].filter((dir) => fs.existsSync(dir));
  let checkedTemplates = 0;
  let checkedVersionFiles = 0;
  let changedVersionFiles = 0;
  for (const container of containers) {
    for (const entry of fs.readdirSync(container, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^custom-[0-9a-f]{12}$/u.test(entry.name)) continue;
      const place = path.join(container, entry.name);
      const versionsDir = path.join(place, 'versions');
      const metaPath = path.join(place, 'template.json');
      if (!fs.existsSync(versionsDir) || !fs.existsSync(metaPath)) continue;
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      checkedTemplates += 1;
      for (const verFile of fs.readdirSync(versionsDir).filter((f) => f.endsWith('.json'))) {
        const fullVerPath = path.join(versionsDir, verFile);
        const tpl = JSON.parse(fs.readFileSync(fullVerPath, 'utf8'));
        const skelRel = tpl.runtimeSets?.[0]?.skeletonPath?.split('/');
        if (!skelRel || !tpl.custom) continue;
        const skelPath = path.join(place, 'files', ...skelRel);
        if (!fs.existsSync(skelPath)) continue;
        checkedVersionFiles += 1;
        const skelBytes = new Uint8Array(fs.readFileSync(skelPath));
        const audit = auditWeaponRigidity(tpl, skelBytes, { fullMetrics: true });
        const prevJson = JSON.stringify(tpl.custom.weapon ?? null);
        const nextJson = JSON.stringify(audit.result);
        if (prevJson !== nextJson) {
          changedVersionFiles += 1;
          const isCurrent = verFile === `${meta.version}.json`;
          console.log(
            `[${apply ? 'SYNC-WEAPON' : 'DRY-RUN'}] ${entry.name} (${meta.code}${meta.name})${isCurrent ? '' : ` [${verFile.slice(0, 15)}…]`}: `
            + `${prevJson} -> ${nextJson} `
            + `(fullShare=${audit.minFullControlBoneShare.toFixed(2)}, maxDeform=${audit.maxDeformOffset.toFixed(2)}, maxResidual=${audit.maxWorldResidual.toFixed(2)}${audit.worstAnimation ? `@${audit.worstAnimation}` : ''})`,
          );
          if (apply) {
            tpl.custom.weapon = audit.result;
            writeJsonAtomic(fullVerPath, tpl);
          }
        }
      }
    }
  }
  console.log(
    `Weapon sync summary: templates=${checkedTemplates} versionFiles=${checkedVersionFiles} `
    + `${apply ? 'updated' : 'wouldUpdate'}=${changedVersionFiles}`,
  );
  process.exit(0);
}

if (syncDnaInPlaceOnly) {
  const containers = [customRoot, path.join(customRoot, '_回收站')].filter((dir) => fs.existsSync(dir));
  let checkedTemplates = 0;
  let checkedVersionFiles = 0;
  let changedVersionFiles = 0;
  for (const container of containers) {
    for (const entry of fs.readdirSync(container, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^custom-[0-9a-f]{12}$/u.test(entry.name)) continue;
      const place = path.join(container, entry.name);
      const versionsDir = path.join(place, 'versions');
      const metaPath = path.join(place, 'template.json');
      if (!fs.existsSync(versionsDir) || !fs.existsSync(metaPath)) continue;
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const templateKey = `${meta.code ?? ''}${meta.name ?? ''}` || entry.name;
      checkedTemplates += 1;
      for (const verFile of fs.readdirSync(versionsDir).filter((f) => f.endsWith('.json'))) {
        const fullVerPath = path.join(versionsDir, verFile);
        const tpl = JSON.parse(fs.readFileSync(fullVerPath, 'utf8'));
        const skelRel = tpl.runtimeSets?.[0]?.skeletonPath?.split('/');
        if (!skelRel || !tpl.custom) continue;
        const skelPath = path.join(place, 'files', ...skelRel);
        if (!fs.existsSync(skelPath)) continue;
        checkedVersionFiles += 1;
        const skelBytes = new Uint8Array(fs.readFileSync(skelPath));
        const dna = buildTemplateDna(
          {
            ...tpl,
            templateId: entry.name,
            templateKey,
            custom: { ...tpl.custom, name: meta.name, code: meta.code },
          },
          readSkel(skelBytes),
          {
            rigProfile: tpl.custom?.rigProfile,
            overrides: tpl.custom?.templateDnaOverrides ?? null,
          },
        );
        const prevJson = JSON.stringify(tpl.custom.templateDna ?? null);
        const nextJson = JSON.stringify(dna);
        if (prevJson !== nextJson || force) {
          changedVersionFiles += 1;
          const isCurrent = verFile === `${meta.version}.json`;
          console.log(
            `[${apply ? 'SYNC-DNA-IN-PLACE' : 'DRY-RUN'}] ${entry.name} (${templateKey})${isCurrent ? '' : ` [${verFile.slice(0, 15)}…]`}: `
            + `archetype=${dna.archetype} posture=${dna.primaryEntity.posture} `
            + `companions=${dna.companions.length} weaponGroups=${dna.weaponGroups.length} `
            + `sharedLR=${dna.sharedLrPairs.length}`,
          );
          if (apply) {
            tpl.custom.templateDna = dna;
            writeJsonAtomic(fullVerPath, tpl);
          }
        }
      }
    }
  }
  console.log(
    `DNA in-place sync summary: templates=${checkedTemplates} versionFiles=${checkedVersionFiles} `
    + `${apply ? 'updated' : 'wouldUpdate'}=${changedVersionFiles}`,
  );
  process.exit(0);
}

if (upgradeDnaOnly) {
  const containers = [customRoot, path.join(customRoot, '_回收站')].filter((dir) => fs.existsSync(dir));
  let checkedTemplates = 0;
  let skippedCurrentRev = 0;
  let upgradedCount = 0;
  let preservedOverridesCount = 0;

  for (const container of containers) {
    for (const entry of fs.readdirSync(container, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^custom-[0-9a-f]{12}$/u.test(entry.name)) continue;
      const place = path.join(container, entry.name);
      const metaPath = path.join(place, 'template.json');
      if (!fs.existsSync(metaPath)) continue;
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const currentVerPath = path.join(place, 'versions', `${meta.version}.json`);
      if (!fs.existsSync(currentVerPath)) continue;

      const tpl = JSON.parse(fs.readFileSync(currentVerPath, 'utf8'));
      const skelRel = tpl.runtimeSets?.[0]?.skeletonPath?.split('/');
      if (!skelRel || !tpl.custom) continue;
      const skelPath = path.join(place, 'files', ...skelRel);
      if (!fs.existsSync(skelPath)) continue;

      checkedTemplates += 1;
      const prevRev = tpl.custom?.templateDna?.algorithmRevision ?? 0;
      const hasRevisionStamp = Boolean(
        tpl.custom?.templateDna?.visibilityCounts
        && typeof tpl.custom?.templateDna?.primaryPosture === 'string',
      );
      const userOverrides = tpl.custom?.templateDnaOverrides;
      if (userOverrides && Object.keys(userOverrides).length > 0) {
        preservedOverridesCount += 1;
      }
      if (prevRev === TEMPLATE_DNA_ALGORITHM_REVISION && hasRevisionStamp && !force) {
        skippedCurrentRev += 1;
        continue;
      }

      const skelBytes = new Uint8Array(fs.readFileSync(skelPath));
      const doc = readSkel(skelBytes);
      const dna = buildTemplateDna(
        {
          ...tpl,
          templateKey: `${meta.code}${meta.name}`,
          custom: { ...tpl.custom, name: meta.name, code: meta.code },
        },
        doc,
        {
          rigProfile: tpl.custom.rigProfile,
          overrides: userOverrides ?? null,
        },
      );
      const weaponAudit = auditWeaponRigidity(tpl, skelBytes);
      const dnaStamp = {
        ...dna,
        primaryPosture: dna.primaryEntity.posture,
        primaryReferenceFrame: {
          animation: dna.primaryEntity.activation.referenceFrame.sampleTime.animation,
          timeSeconds: dna.primaryEntity.activation.referenceFrame.sampleTime.effectiveTimeSeconds,
        },
        visibilityCounts: {
          total: dna.visibility.totalRegions,
          staticUnreferenced: dna.visibility.staticUnreferencedRegions.length,
          staticUnmounted: dna.visibility.staticUnmountedRegions.length,
          sampledTransparent: dna.visibility.sampledTransparentRegions.length,
          sampledOccluded: dna.visibility.sampledOccludedRegions.length,
          visibleIntermittent: dna.visibility.visibleIntermittentRegions.length,
          visibleResident: dna.visibility.visibleResidentRegions.length,
        },
      };

      upgradedCount += 1;
      console.log(
        `[${apply ? 'UPGRADE-DNA' : 'DRY-RUN'}] ${entry.name} (${meta.code}${meta.name}): `
        + `rev ${prevRev} -> ${dna.algorithmRevision} | posture=${dna.primaryEntity.posture} `
        + `companions=${dna.companions.length} weaponGroups=${dna.weaponGroups.length} `
        + `sharedLR=${dna.sharedLrPairs.length} `
        + `dead=${dnaStamp.visibilityCounts.staticUnreferenced + dnaStamp.visibilityCounts.staticUnmounted} `
        + `overrides=${userOverrides ? 'preserved' : 'none'}`,
      );

      if (apply) {
        tpl.custom.weapon = weaponAudit.result;
        tpl.custom.templateDna = dnaStamp;
        if (userOverrides) {
          tpl.custom.templateDnaOverrides = userOverrides;
        }
        writeJsonAtomic(currentVerPath, tpl);
      }
    }
  }

  console.log(
    `DNA upgrade summary (targetRevision=${TEMPLATE_DNA_ALGORITHM_REVISION}): `
    + `templates=${checkedTemplates} upToDate=${skippedCurrentRev} `
    + `preservedOverrides=${preservedOverridesCount} ${apply ? 'upgraded' : 'wouldUpgrade'}=${upgradedCount}`,
  );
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
        ...(tpl.custom.templateDnaOverrides ? { templateDnaOverrides: tpl.custom.templateDnaOverrides } : {}),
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
