import fs from 'node:fs';
import path from 'node:path';

export function createRoleProductionAssetsHost({
  staticRealRoot,
  roleProductionPreviewRoot,
  roleProductionTemplateIds,
  productHostMode,
}) {
  let previewCaptures = new Map();

  function safeStaticPath(relativePath) {
    const resolved = path.resolve(staticRealRoot, relativePath);
    const relative = path.relative(staticRealRoot, resolved);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
    if (fs.existsSync(resolved)) {
      const real = fs.realpathSync(resolved);
      const realRelative = path.relative(staticRealRoot, real);
      if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) return null;
      return real;
    }
    return resolved;
  }

  function indexPreviewCaptures(runtimeInputs, profiles) {
    const bytesByHash = new Map(runtimeInputs.captureArtifacts.map((artifact) => [artifact.sha256, artifact.bytes]));
    const sourceByTemplate = new Map(runtimeInputs.captureSource.templates.map((entry) => [entry.templateId, entry]));
    const indexed = new Map();
    for (const profile of profiles) {
      const source = sourceByTemplate.get(profile.templateId);
      const capture = source?.captures.find(
        (entry) =>
          profile.framePresets.some((frame) => frame.framePresetId === entry.framePresetId && frame.visibility === 'visible') &&
          bytesByHash.has(entry.artifacts.color.sha256),
      );
      const bytes = capture ? bytesByHash.get(capture.artifacts.color.sha256) : null;
      if (!bytes && productHostMode !== 'role-production-v3') {
        throw new Error(`ROLE_PRODUCTION_PREVIEW_CAPTURE_MISSING:${profile.templateId}`);
      }
      const frames = new Map();
      for (const preset of profile.framePresets) {
        const frameCapture = source?.captures.find((entry) => entry.framePresetId === preset.framePresetId);
        const frameBytes = frameCapture ? bytesByHash.get(frameCapture.artifacts.color.sha256) : null;
        if (frameCapture && frameBytes) {
          frames.set(preset.framePresetId, {
            bytes: frameBytes,
            size: frameBytes.length,
            assetRevision: frameCapture.captureSpec.captureSpecHash,
          });
        }
      }
      indexed.set(profile.templateId, {
        runtime: bytes ? { bytes, size: bytes.length, assetRevision: profile.profileRevision } : null,
        frames,
      });
    }
    previewCaptures = indexed;
    return indexed;
  }

  function resolveRoleProductionPreviewAsset(pathname) {
    const match = /^\/role-production-preview-assets\/([^/]+)\/(runtime|component-shoulder|frame\/([^/]+))$/u.exec(pathname);
    if (!match) return null;
    let templateId;
    try { templateId = decodeURIComponent(match[1]); }
    catch { return null; }
    if (!roleProductionTemplateIds.has(templateId)) return null;
    if (match[2] === 'runtime') return previewCaptures.get(templateId)?.runtime ?? null;
    if (match[3]) {
      let framePresetId;
      try { framePresetId = decodeURIComponent(match[3]); }
      catch { return null; }
      return previewCaptures.get(templateId)?.frames.get(framePresetId) ?? null;
    }
    if (match[2] === 'component-shoulder' && templateId !== '主角2') return null;
    const relativeSegments = ['images', 'ctm_xiongjia.png'];
    const templateRoot = path.resolve(roleProductionPreviewRoot, templateId);
    const filename = path.resolve(templateRoot, ...relativeSegments);
    const relative = path.relative(templateRoot, filename);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !fs.existsSync(filename)) return null;
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const real = fs.realpathSync(filename);
    const realRelative = path.relative(roleProductionPreviewRoot, real);
    if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) return null;
    return { filename: real, size: stat.size, assetRevision: null };
  }

  function resolveRoleProductionRuntimeAsset(pathname) {
    const match = /^\/role-production-runtime-assets\/([^/]+)\/(skeleton|atlas|texture)$/u.exec(pathname);
    if (!match) return null;
    let templateId;
    try { templateId = decodeURIComponent(match[1]); }
    catch { return null; }
    if (!roleProductionTemplateIds.has(templateId)) return null;
    const exportRoot = path.resolve(roleProductionPreviewRoot, templateId, 'export');
    if (!fs.existsSync(exportRoot) || fs.lstatSync(exportRoot).isSymbolicLink()) return null;
    const suffix = match[2] === 'skeleton' ? '.skel.bytes' : match[2] === 'atlas' ? '.atlas.txt' : '.png';
    const candidates = fs.readdirSync(exportRoot, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && entry.name.endsWith(suffix));
    if (candidates.length !== 1) return null;
    const filename = path.resolve(exportRoot, candidates[0].name);
    const relative = path.relative(exportRoot, filename);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
    const real = fs.realpathSync(filename);
    const realRelative = path.relative(roleProductionPreviewRoot, real);
    if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) return null;
    const stat = fs.lstatSync(real);
    return {
      filename: real,
      size: stat.size,
      mediaType: match[2] === 'skeleton' ? 'application/octet-stream' : match[2] === 'atlas' ? 'text/plain; charset=utf-8' : 'image/png',
    };
  }

  return {
    safeStaticPath,
    indexPreviewCaptures,
    resolveRoleProductionPreviewAsset,
    resolveRoleProductionRuntimeAsset,
  };
}
