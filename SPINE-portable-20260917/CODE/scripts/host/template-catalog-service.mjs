import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseTemplateManifestV1 } from '../../src/modules/template-index/contracts.ts';
import { parseMappingRevisionV1 } from '../../src/modules/template-index/mapping.ts';
import { createLayeredTemplateCatalog } from '../../src/modules/template-index/templateCatalog.ts';

export class TemplateCatalogService {
  constructor(projectRoot) { this.projectRoot = path.resolve(projectRoot); this.backupRoot = path.resolve(this.projectRoot, '..', 'assets', 'backup'); this.mappingRoot = path.resolve(this.projectRoot, '..', 'outputs', 'analysis', 'template-mappings'); }
  async list() {
    const catalog = await createLayeredTemplateCatalog();
    return catalog.map((entry) => {
      const templateRoot = path.join(this.backupRoot, entry.templateKey);
      const layeredDocumentCount = fs.readdirSync(templateRoot, { withFileTypes: true }).filter((item) => item.isFile() && /\.(?:psd|psb)$/iu.test(item.name)).length;
      const resolved = this.resolveManifest(entry.templateKey);
      return { templateKey: entry.templateKey, layeredDocumentCount, indexStatus: resolved.status === 'ready' ? 'ready' : fs.existsSync(path.join(this.mappingRoot, '..', 'template-fixtures', entry.templateKey)) ? 'indexed' : 'not-indexed', mappingStatus: resolved.status, componentCount: resolved.manifest?.components.length ?? null, sourceAssetCount: resolved.manifest?.sourceAssets.length ?? null, templateFingerprint: resolved.manifest?.templateFingerprint ?? null, mappingRevisionId: resolved.manifest?.mappingRevisionId ?? null, semanticGroups: entry.semanticGroups, diagnosticCount: resolved.manifest?.diagnostics.length ?? 0, canCreateDraft: resolved.status === 'ready', previewArtifactRef: resolved.manifest?.composite.artifactRef ?? null, previewCanvas: resolved.manifest?.canvas ?? null };
    });
  }
  manifest(templateKey) { const resolved = this.resolveManifest(templateKey); if (resolved.status !== 'ready') throw Object.assign(new Error('template manifest is not uniquely ready'), { safeCode: 'TEMPLATE_NOT_READY', statusCode: 409 }); return resolved.manifest; }
  mappingRevision(templateKey, expectedMappingRevisionId) {
    const resolved = this.resolveManifest(templateKey);
    if (resolved.status !== 'ready' || !resolved.manifestPath) throw Object.assign(new Error('template mapping is not uniquely ready'), { safeCode: 'TEMPLATE_NOT_READY', statusCode: 409 });
    const revision = parseMappingRevisionV1(JSON.parse(fs.readFileSync(path.join(path.dirname(resolved.manifestPath), 'mapping-revision.json'), 'utf8')));
    if (revision.mappingRevisionId !== expectedMappingRevisionId) throw Object.assign(new Error('template mapping pin differs'), { safeCode: 'TEMPLATE_MAPPING_PIN_CONFLICT', statusCode: 409 });
    return revision;
  }
  resolveArtifact(templateKey, artifactRef) {
    const manifest = this.manifest(templateKey); const allowed = new Set([manifest.composite.artifactRef, ...manifest.components.flatMap((component) => [component.originalLayerPreviewRef, component.originalMaskRef]).filter(Boolean)]); if (!allowed.has(artifactRef)) throw Object.assign(new Error('template artifact is not in manifest'), { safeCode: 'TEMPLATE_ARTIFACT_NOT_ALLOWED', statusCode: 404 }); const prefix = `template-index:${manifest.templateFingerprint}/`; if (!artifactRef.startsWith(prefix)) throw Object.assign(new Error('template artifact pin differs'), { safeCode: 'TEMPLATE_ARTIFACT_PIN_CONFLICT', statusCode: 409 }); const fixtureRoot = path.resolve(this.mappingRoot, '..', 'template-fixtures', templateKey, manifest.templateFingerprint); const filename = path.resolve(fixtureRoot, artifactRef.slice(prefix.length)); const relative = path.relative(fixtureRoot, filename); if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !fs.existsSync(filename) || !fs.lstatSync(filename).isFile() || fs.lstatSync(filename).isSymbolicLink()) throw Object.assign(new Error('template artifact is unavailable'), { safeCode: 'TEMPLATE_ARTIFACT_UNAVAILABLE', statusCode: 404 }); return { filename, mediaType: 'image/png' };
  }
  resolveSourceAsset(templateKey, sourceAssetId) { const manifest = this.manifest(templateKey); const source = manifest.sourceAssets.find((entry) => entry.sourceAssetId === sourceAssetId); if (!source) throw Object.assign(new Error('source asset is unavailable'), { safeCode: 'TEMPLATE_SOURCE_ASSET_UNAVAILABLE', statusCode: 404 }); const root = path.resolve(this.backupRoot, templateKey); const filename = path.resolve(root, source.relativePath); const relative = path.relative(root, filename); if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !fs.existsSync(filename) || !fs.lstatSync(filename).isFile() || fs.lstatSync(filename).isSymbolicLink()) throw Object.assign(new Error('source asset is unavailable'), { safeCode: 'TEMPLATE_SOURCE_ASSET_UNAVAILABLE', statusCode: 404 }); const actual = `sha256-${createHash('sha256').update(fs.readFileSync(filename)).digest('hex')}`; if (actual !== source.fileHash) throw Object.assign(new Error('source asset hash differs'), { safeCode: 'TEMPLATE_SOURCE_ASSET_HASH_CONFLICT', statusCode: 409 }); return { filename, mediaType: 'image/png', sourceEvidenceRef: `template-source:${source.sourceAssetId}`, fileHash: actual, source }; }
  resolveComponentSource(templateKey, componentId) { const manifest = this.manifest(templateKey); const component = manifest.components.find((entry) => entry.componentId === componentId); if (!component?.sourcePngRef) throw Object.assign(new Error('component source is unavailable'), { safeCode: 'TEMPLATE_COMPONENT_SOURCE_UNAVAILABLE', statusCode: 404 }); const sourceId = component.sourcePngRef.replace(/^template-source:/u, ''); const resolved = this.resolveSourceAsset(templateKey, sourceId); if (resolved.source.kind !== 'component') throw Object.assign(new Error('component source pin differs'), { safeCode: 'TEMPLATE_COMPONENT_SOURCE_PIN_CONFLICT', statusCode: 409 }); return resolved; }
  resolveManifest(templateKey) {
    if (typeof templateKey !== 'string' || !templateKey || /[\\/]/u.test(templateKey)) return { status: 'not-indexed', manifest: null };
    const root = path.join(this.mappingRoot, templateKey); if (!fs.existsSync(root)) return { status: 'not-indexed', manifest: null };
    const candidates = [];
    for (const fingerprint of fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name, 'en'))) for (const revision of fs.readdirSync(path.join(root, fingerprint.name), { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name, 'en'))) { const filename = path.join(root, fingerprint.name, revision.name, 'template-manifest.json'); if (fs.existsSync(filename)) candidates.push(filename); }
    if (candidates.length !== 1) return { status: candidates.length ? 'ambiguous' : 'not-mapped', manifest: null };
    try { return { status: 'ready', manifest: parseTemplateManifestV1(JSON.parse(fs.readFileSync(candidates[0], 'utf8'))), manifestPath: candidates[0] }; }
    catch { return { status: 'invalid', manifest: null }; }
  }
}
