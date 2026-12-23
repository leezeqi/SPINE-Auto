import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson, compareUnicodeCodePoints } from '../../src/modules/contracts/canonical.ts';
import { parseTemplateFrameCoverageCatalog } from '../../src/modules/frame-coverage/templateCoverageCatalog.ts';

export class RoleProductionRuntimeInputError extends Error {
  constructor(code) {
    super(code);
    this.name = 'RoleProductionRuntimeInputError';
    this.code = code;
    this.recoveryAction = 'rebuild-role-production-runtime-inputs';
  }
}

function fail(code) { throw new RoleProductionRuntimeInputError(code); }
function digest(bytes) { return `sha256-${createHash('sha256').update(bytes).digest('hex')}`; }
function exact(value, keys, code) { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join('\0') !== [...keys].sort().join('\0')) fail(code); }

function readEntry(root, entry, code, onUnavailable = null) {
  exact(entry, ['relativePath', 'sha256', 'byteLength', ...(entry.mediaType ? ['mediaType'] : []), ...(Object.hasOwn(entry, 'templateId') ? ['templateId'] : [])], code);
  if (typeof entry.relativePath !== 'string' || entry.relativePath.includes('\\') || path.posix.isAbsolute(entry.relativePath) || entry.relativePath.split('/').some((part) => !part || part === '.' || part === '..')) fail(code);
  const resolved = path.resolve(root, ...entry.relativePath.split('/'));
  const relative = path.relative(root, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) fail(code);
  const realRoot = fs.realpathSync(root);
  // Missing files still require a trustworthy parent. A junction pointing
  // outside the package must not be downgraded to an ordinary missing image.
  let ancestor = path.dirname(resolved);
  while (!fs.existsSync(ancestor)) {
    try { if (fs.lstatSync(ancestor).isSymbolicLink()) fail(code); }
    catch (error) { if (error?.code !== 'ENOENT') throw error; }
    if (ancestor === root) fail(code);
    ancestor = path.dirname(ancestor);
  }
  if (!fs.statSync(ancestor).isDirectory()) fail(code);
  const realAncestorRelative = path.relative(realRoot, fs.realpathSync(ancestor));
  if (realAncestorRelative.startsWith('..') || path.isAbsolute(realAncestorRelative)) fail(code);
  if (!fs.existsSync(resolved)) {
    try { if (fs.lstatSync(resolved).isSymbolicLink()) fail(code); }
    catch (error) { if (error?.code !== 'ENOENT') throw error; }
    if (onUnavailable) { onUnavailable('PREPARED_REFERENCE_MISSING'); return null; }
    fail(code);
  }
  const stat = fs.lstatSync(resolved);
  if (!stat.isFile() || stat.isSymbolicLink()) fail(code);
  const real = fs.realpathSync(resolved);
  const realRelative = path.relative(realRoot, real);
  if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) fail(code);
  const bytes = fs.readFileSync(real);
  if (bytes.length !== entry.byteLength || digest(bytes) !== entry.sha256) {
    if (onUnavailable) { onUnavailable('PREPARED_REFERENCE_CORRUPT'); return null; }
    fail(code.replace('_PATH_', '_DRIFT_'));
  }
  return bytes;
}

export function loadRoleProductionRuntimeInputs({ projectRoot, configRoot = path.join(projectRoot, 'config', 'role-production-runtime'), allowUnavailableCaptures = false }) {
  const root = path.resolve(configRoot);
  if (!fs.existsSync(root) || !fs.lstatSync(root).isDirectory() || fs.lstatSync(root).isSymbolicLink()) fail('RUNTIME_INPUT_ROOT_INVALID');
  const manifestPath = path.join(root, 'runtime-inputs.json');
  if (!fs.existsSync(manifestPath) || fs.lstatSync(manifestPath).isSymbolicLink()) fail('RUNTIME_INPUT_MANIFEST_MISSING');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  exact(manifest, ['schemaVersion','foundationGateRevision','captureSourceRevision','frameCoverageCatalogRevision','foundationGate','captureSource','frameCoverageCatalog','profiles','captures','manifestRevision'], 'RUNTIME_INPUT_MANIFEST_INVALID');
  if (manifest.schemaVersion !== 'role-production-runtime-inputs-2' || !Array.isArray(manifest.profiles) || !Array.isArray(manifest.captures) || manifest.profiles.length !== 16) fail('RUNTIME_INPUT_MANIFEST_INVALID');
  const manifestCore = { ...manifest }; delete manifestCore.manifestRevision;
  if (digest(Buffer.from(canonicalJson(manifestCore))) !== manifest.manifestRevision) fail('RUNTIME_INPUT_MANIFEST_DRIFT');
  const gate = JSON.parse(readEntry(root, manifest.foundationGate, 'RUNTIME_INPUT_GATE_PATH_INVALID').toString('utf8'));
  const captureSource = JSON.parse(readEntry(root, manifest.captureSource, 'RUNTIME_INPUT_CAPTURE_SOURCE_PATH_INVALID').toString('utf8'));
  const frameCoverageCatalog = parseTemplateFrameCoverageCatalog(JSON.parse(readEntry(root, manifest.frameCoverageCatalog, 'RUNTIME_INPUT_FRAME_COVERAGE_PATH_INVALID').toString('utf8')));
  const gateCore = { ...gate }; delete gateCore.gateRevision;
  if (digest(Buffer.from(canonicalJson(gateCore))) !== gate.gateRevision) fail('RUNTIME_INPUT_FOUNDATION_GATE_HASH_DRIFT');
  if (gate.schemaVersion !== 'workflow-foundation-gate-1' || gate.status !== 'ready' || gate.gateRevision !== manifest.foundationGateRevision) fail('RUNTIME_INPUT_FOUNDATION_INVALID');
  if (captureSource.schemaVersion !== 'template-finalization-capture-source-1' || captureSource.foundationGateRevision !== gate.gateRevision || captureSource.sourceRevision !== manifest.captureSourceRevision) fail('RUNTIME_INPUT_CAPTURE_SOURCE_STALE');
  if (frameCoverageCatalog.revision !== manifest.frameCoverageCatalogRevision || captureSource.frameCoverageCatalogRevision !== frameCoverageCatalog.revision) fail('RUNTIME_INPUT_FRAME_COVERAGE_STALE');
  const profileIds = new Set();
  const profileArtifacts = manifest.profiles.map((entry) => {
    exact(entry, ['templateId','relativePath','sha256','byteLength','mediaType'], 'RUNTIME_INPUT_PROFILE_MANIFEST_INVALID');
    if (entry.mediaType !== 'application/json' || typeof entry.templateId !== 'string' || profileIds.has(entry.templateId)) fail('RUNTIME_INPUT_PROFILE_MANIFEST_INVALID');
    profileIds.add(entry.templateId);
    const gateEntry = gate.profiles.find((candidate) => candidate.templateId === entry.templateId);
    if (!gateEntry || gateEntry.fileSha256 !== entry.sha256) fail('RUNTIME_INPUT_PROFILE_MANIFEST_INVALID');
    return { templateId: entry.templateId, bytes: readEntry(root, entry, 'RUNTIME_INPUT_PROFILE_PATH_INVALID'), mediaType: 'application/json' };
  });
  if (profileIds.size !== gate.profiles.length) fail('RUNTIME_INPUT_PROFILE_SET_INVALID');
  const unavailableCaptureArtifacts = [];
  const captureArtifacts = manifest.captures.map((entry) => {
    exact(entry, ['relativePath','sha256','byteLength','mediaType'], 'RUNTIME_INPUT_CAPTURE_MANIFEST_INVALID');
    if (entry.mediaType !== 'image/png') fail('RUNTIME_INPUT_CAPTURE_MANIFEST_INVALID');
    const bytes = readEntry(root, entry, 'RUNTIME_INPUT_CAPTURE_PATH_INVALID', allowUnavailableCaptures ? (reasonCode) => unavailableCaptureArtifacts.push({ sha256: entry.sha256, reasonCode }) : null);
    return bytes ? { sha256: entry.sha256, bytes, mediaType: 'image/png' } : null;
  }).filter(Boolean).sort((left, right) => compareUnicodeCodePoints(left.sha256, right.sha256));
  const referenced = new Set();
  for (const template of captureSource.templates) for (const capture of template.captures) for (const artifact of captureArtifactSources(capture)) referenced.add(artifact.sha256);
  if (referenced.size !== manifest.captures.length || manifest.captures.some((entry) => !referenced.has(entry.sha256)) || new Set(manifest.captures.map((entry) => entry.sha256)).size !== manifest.captures.length) fail('RUNTIME_INPUT_CAPTURE_SET_INVALID');
  return { gate, captureSource, frameCoverageCatalog, profileArtifacts, captureArtifacts, unavailableCaptureArtifacts, manifestRevision: manifest.manifestRevision };
}

function captureArtifactSources(capture) {
  const artifacts = [...Object.values(capture.artifacts ?? {})];
  const bundle = capture.generationReferences;
  if (!bundle) return artifacts;
  for (const frame of [bundle.structure, bundle.character, ...bundle.weapons.flatMap((entry) => entry.capture ? [entry.capture] : [])]) {
    for (const key of ['color', 'alpha', 'slotId']) artifacts.push(frame[key]);
  }
  return artifacts;
}
