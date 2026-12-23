import fs from 'node:fs';
import path from 'node:path';

const RESOURCE_ID = /^res_[A-Za-z0-9_-]{16,96}$/;

export class ResourceRegistry {
  #entries = new Map();

  static fromManifest(manifestPath, resourceRoot) {
    const registry = new ResourceRegistry();
    if (!manifestPath) return registry;
    if (!resourceRoot) throw new Error('resource root is required with a resource manifest');
    const root = fs.realpathSync(resourceRoot);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.schemaVersion !== 'workspace-resource-manifest-1' || !Array.isArray(manifest.entries)) throw new Error('invalid resource manifest schema');
    for (const entry of manifest.entries) registry.register(root, entry);
    return registry;
  }

  register(root, entry) {
    if (!entry || typeof entry !== 'object' || !RESOURCE_ID.test(entry.resourceId) || typeof entry.relativePath !== 'string') throw new Error('invalid opaque resource entry');
    if (Object.keys(entry).sort().join(',') !== ['contentType', 'relativePath', 'resourceId'].sort().join(',')) throw new Error('resource entry has unknown fields');
    if (this.#entries.has(entry.resourceId)) throw new Error(`duplicate resource ID: ${entry.resourceId}`);
    const candidate = path.resolve(root, entry.relativePath);
    const relative = path.relative(root, candidate);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`resource escapes configured root: ${entry.resourceId}`);
    const real = fs.realpathSync(candidate);
    const realRelative = path.relative(root, real);
    if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative) || !fs.statSync(real).isFile()) throw new Error(`resource real path escapes configured root: ${entry.resourceId}`);
    if (typeof entry.contentType !== 'string' || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:; charset=utf-8)?$/i.test(entry.contentType)) throw new Error('invalid resource content type');
    this.#entries.set(entry.resourceId, { filePath: real, contentType: entry.contentType });
  }

  resolve(resourceId) {
    if (!RESOURCE_ID.test(resourceId)) return { ok: false, status: 400, code: 'RESOURCE_ID_INVALID' };
    const entry = this.#entries.get(resourceId);
    return entry ? { ok: true, ...entry } : { ok: false, status: 404, code: 'RESOURCE_NOT_FOUND' };
  }
}
