import fs from 'node:fs';
import path from 'node:path';
import { hashBytes, WorkspaceContractError, type WorkspaceArtifactRef } from './contracts.ts';

export class WorkspaceCas {
  readonly root: string;
  constructor(workspaceRoot: string) {
    this.root = contained(path.resolve(workspaceRoot), path.join(path.resolve(workspaceRoot), 'cas', 'sha256'));
    fs.mkdirSync(this.root, { recursive: true });
  }

  put(bytesInput: Uint8Array, mediaType: string): WorkspaceArtifactRef {
    const bytes = Buffer.from(bytesInput);
    if (bytes.length === 0) throw new WorkspaceContractError('WORKSPACE_CAS_EMPTY', 'empty bytes');
    if (!/^[-+.a-z0-9]+\/[-+.a-z0-9]+$/u.test(mediaType)) throw new WorkspaceContractError('WORKSPACE_CAS_MEDIA_TYPE_INVALID', mediaType);
    const sha256 = hashBytes(bytes);
    const hex = sha256.slice('sha256-'.length);
    const directory = contained(this.root, path.join(this.root, hex.slice(0, 2)));
    const target = contained(this.root, path.join(directory, hex));
    fs.mkdirSync(directory, { recursive: true });
    if (!fs.existsSync(target)) writeExclusiveFlushed(target, bytes);
    const reread = fs.readFileSync(target);
    if (hashBytes(reread) !== sha256 || reread.length !== bytes.length) throw new WorkspaceContractError('WORKSPACE_CAS_HASH_MISMATCH', sha256);
    return { artifactRef: `cas:${sha256}`, sha256, byteLength: bytes.length, mediaType };
  }

  read(ref: WorkspaceArtifactRef): Buffer {
    if (ref.artifactRef !== `cas:${ref.sha256}` || !/^sha256-[a-f0-9]{64}$/u.test(ref.sha256)) throw new WorkspaceContractError('WORKSPACE_CAS_REF_INVALID', ref.artifactRef);
    const hex = ref.sha256.slice('sha256-'.length);
    const target = contained(this.root, path.join(this.root, hex.slice(0, 2), hex));
    const bytes = fs.readFileSync(target);
    if (bytes.length !== ref.byteLength || hashBytes(bytes) !== ref.sha256) throw new WorkspaceContractError('WORKSPACE_CAS_HASH_MISMATCH', ref.artifactRef);
    return bytes;
  }
}

function writeExclusiveFlushed(filename: string, bytes: Buffer) {
  const handle = fs.openSync(filename, 'wx');
  try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
}

function contained(root: string, target: string): string {
  const relative = path.relative(root, path.resolve(target));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new WorkspaceContractError('WORKSPACE_PATH_BOUNDARY', target);
  return path.resolve(target);
}
