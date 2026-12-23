#!/usr/bin/env node
// Builds src/modules/reskin/core/presets.generated.ts from the prebuilt templates in
// dist/template-assets and the frozen Profiles in config/role-production-runtime/profiles.
// Records, per template version: the Profile lane of each region, the self-check result, and whether the
// weapon can be replaced by a new shape (analyzeWeaponTarget). Re-run whenever a template is added or rebuilt
// (twice for a new template: the weapon check classifies parts with the lanes this script just wrote).
import fs from 'node:fs';
import path from 'node:path';
import { selfCheckTemplate } from '../src/modules/reskin/core/atlasPage.ts';
import { overrideLane, prefixLane } from '../src/modules/reskin/core/presetOverrides.ts';
import { analyzeWeaponTarget } from '../src/modules/reskin/core/weaponSkeleton.ts';
import { codeRoot, listDistTemplateIds, loadDistTemplate } from './reskin-test-lib.mjs';

const profileDir = path.join(codeRoot, 'config', 'role-production-runtime', 'profiles');
const profiles = new Map();
for (const name of fs.readdirSync(profileDir).filter((file) => file.endsWith('.profile.json'))) {
  const profile = JSON.parse(fs.readFileSync(path.join(profileDir, name), 'utf8'));
  profiles.set(profile.templateId, profile);
}
const laneValues = new Set(['character', 'weapon', 'effect', 'mount']);

const presets = {};
for (const templateId of listDistTemplateIds()) {
  const loaded = loadDistTemplate(templateId);
  const { template, runtime } = loaded;
  const regionByPath = new Map(runtime.parts.filter((part) => part.originalRelativePath).map((part) => [part.originalRelativePath, part.regionName]));
  const profileLanes = {};
  for (const component of profiles.get(templateId)?.deliveryComponents ?? []) {
    if (!laneValues.has(component.lane)) continue;
    for (const ref of component.evidenceRefs ?? []) {
      const match = /^asset:\/\/[^/]+\/(.+?)#/u.exec(ref);
      const regionName = match && regionByPath.get(match[1]);
      if (regionName && !(regionName in profileLanes)) profileLanes[regionName] = component.lane;
    }
  }
  const originals = loaded.loadOriginals();
  const selfCheck = selfCheckTemplate(loaded.loadPagePma(), runtime.parts.map((part) => ({ region: part.region, original: originals.get(part.regionName) })));
  const skelBytes = new Uint8Array(fs.readFileSync(path.join(codeRoot, 'dist', 'template-assets', template.templateId, template.version, ...runtime.skeletonPath.split('/'))));
  const weapon = analyzeWeaponTarget(template, skelBytes);
  presets[templateId] = { templateVersion: template.version, profileLanes: Object.fromEntries(Object.entries(profileLanes).sort()), selfCheck, weapon };

  const fallback = runtime.parts
    .filter((part) => overrideLane(templateId, part.regionName) === null && prefixLane(part.regionName) === null && !(part.regionName in profileLanes))
    .map((part) => part.regionName);
  console.log(`${templateId}: profile lanes ${Object.keys(profileLanes).length}/${runtime.parts.length}, self-check ${selfCheck.ok ? "ok" : "FAILED"}, weapon ${weapon.ok ? "replaceable" : weapon.reason}${fallback.length ? `, default-rule regions: ${fallback.join(' ')}` : ''}`);
}

const target = path.join(codeRoot, 'src', 'modules', 'reskin', 'core', 'presets.generated.ts');
fs.writeFileSync(target, [
  '// 自动生成，勿手改：由 scripts/reskin-compile-presets.mjs 根据 dist/template-assets 与模板 Profile 生成。',
  "import type { ReskinPreset } from './contracts.ts';",
  '',
  `export const RESKIN_PRESETS: Record<string, ReskinPreset> = ${JSON.stringify(presets, null, 2)};`,
  '',
].join('\n'));
console.log(`wrote ${path.relative(codeRoot, target)}`);
