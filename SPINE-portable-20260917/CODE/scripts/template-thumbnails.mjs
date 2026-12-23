#!/usr/bin/env node
// Draws the small pictures the template cards show for the shipped templates, beside their files in
// dist/template-assets (uploaded templates get theirs when they are saved). Run again after a template changed.
import fs from 'node:fs';
import path from 'node:path';
import { idleAnimationOf } from '../src/modules/reskin/core/classify.ts';
import { renderThumb } from './host/template-inspector.mjs';
import { listDistTemplateIds, loadDistTemplate, templateAssetRoot } from './reskin-test-lib.mjs';

for (const id of listDistTemplateIds()) {
  const { template } = loadDistTemplate(id), folder = path.join(templateAssetRoot, id, template.version), png = await renderThumb(folder, template, idleAnimationOf(template));
  fs.writeFileSync(path.join(folder, 'thumb.png'), png);
  console.log(`${id}: ${(png.length / 1024).toFixed(0)} KB`);
}
