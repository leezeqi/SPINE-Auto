import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
const root = path.resolve(import.meta.dirname, '..');
export function buildWorkflowBackgroundAssets(outputRoot) {
  const source = path.join(root, 'workflow-background-assets');
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
  for (const file of manifest.files) {
    const bytes = fs.readFileSync(path.join(source, file.path));
    if (bytes.length !== file.bytes || crypto.createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error(`Local background asset mismatch: ${file.path}`);
  }
  const destination = path.resolve(outputRoot, 'workflow-background-assets');
  if (destination !== source) fs.cpSync(source, destination, { recursive: true });
  return { files: manifest.files.length, destination };
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) console.log(JSON.stringify(buildWorkflowBackgroundAssets(process.argv[2] || path.join(root, 'dist'))));
