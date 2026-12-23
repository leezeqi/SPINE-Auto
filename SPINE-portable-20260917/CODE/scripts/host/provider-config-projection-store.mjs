import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA_VERSION = 'provider-config-projection-cache-1';
const MAX_BYTES = 1024 * 1024;

export class ProviderConfigProjectionStore {
  constructor(root) {
    if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('provider config projection root is invalid');
    this.root = path.resolve(root);
    this.filename = path.join(this.root, 'current.json');
  }

  load(parseProjection) {
    if (!fs.existsSync(this.filename)) return { status: 'empty', revision: 0, projection: null };
    try {
      const stat = fs.lstatSync(this.filename);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > MAX_BYTES) throw new Error('provider config projection file is invalid');
      const source = JSON.parse(fs.readFileSync(this.filename, 'utf8'));
      exactKeys(source, ['schemaVersion', 'revision', 'updatedAt', 'projectionSha256', 'defaultProviderId', 'providers']);
      if (source.schemaVersion !== SCHEMA_VERSION || !Number.isSafeInteger(source.revision) || source.revision < 1 || typeof source.updatedAt !== 'string' || Number.isNaN(Date.parse(source.updatedAt))) throw new Error('provider config projection metadata is invalid');
      const projection = parseProjection({ defaultProviderId: source.defaultProviderId, providers: source.providers });
      if (source.projectionSha256 !== projectionHash(projection)) throw new Error('provider config projection integrity check failed');
      return { status: 'loaded', revision: source.revision, projection };
    } catch {
      return { status: 'corrupted', revision: 0, projection: null };
    }
  }

  save(value, parseProjection) {
    const projection = parseProjection(value);
    const previous = this.load(parseProjection);
    const record = {
      schemaVersion: SCHEMA_VERSION,
      revision: previous.status === 'loaded' ? previous.revision + 1 : 1,
      updatedAt: new Date().toISOString(),
      projectionSha256: projectionHash(projection),
      defaultProviderId: projection.defaultProviderId,
      providers: projection.providers,
    };
    fs.mkdirSync(this.root, { recursive: true });
    const temporary = path.join(this.root, `.current.${process.pid}.${crypto.randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(record)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      const reread = JSON.parse(fs.readFileSync(temporary, 'utf8'));
      exactKeys(reread, ['schemaVersion', 'revision', 'updatedAt', 'projectionSha256', 'defaultProviderId', 'providers']);
      if (reread.projectionSha256 !== projectionHash(parseProjection({ defaultProviderId: reread.defaultProviderId, providers: reread.providers }))) throw new Error('provider config projection readback failed');
      fs.renameSync(temporary, this.filename);
      return { status: 'saved', revision: record.revision, projection };
    } catch (error) {
      if (fs.existsSync(temporary)) fs.rmSync(temporary, { force: true });
      throw error;
    }
  }
}

function projectionHash(value) {
  return `sha256-${crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
}

function exactKeys(value, expected) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('provider config projection record is invalid');
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.join('\0') !== wanted.join('\0')) throw new Error('provider config projection fields are invalid');
}
