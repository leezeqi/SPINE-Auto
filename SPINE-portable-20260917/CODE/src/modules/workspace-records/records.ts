import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/canonical.ts';
import {
  parseWorkspaceRecord,
  stableWorkspaceId,
  workspacePathSegment,
  workspaceHash,
  WorkspaceContractError,
  type WorkspaceOwner,
  type WorkspaceRecordRef,
  type WorkspaceRecordV2,
} from '../workspace-kernel/contracts.ts';

export function createWorkspaceRecord(input: {
  owner: WorkspaceOwner;
  entityType: string;
  entityId: string;
  parentRevisionId: string | null;
  payload: Record<string, unknown>;
}): WorkspaceRecordV2 {
  const payloadSha256 = workspaceHash(input.payload);
  const revisionId = stableWorkspaceId(`${input.entityType}-revision`, [input.entityId, input.parentRevisionId ?? 'root', payloadSha256]);
  const preimage = { schemaVersion: 2 as const, owner: input.owner, entityType: input.entityType, entityId: input.entityId, revisionId, parentRevisionId: input.parentRevisionId, payload: input.payload, payloadSha256 };
  return parseWorkspaceRecord({ ...preimage, sha256: workspaceHash(preimage) });
}

export function recordRef(record: WorkspaceRecordV2): WorkspaceRecordRef {
  return { owner: record.owner, entityType: record.entityType, entityId: record.entityId, revisionId: record.revisionId, sha256: record.sha256 };
}

export function writeWorkspaceRecord(workspaceRoot: string, record: WorkspaceRecordV2): string {
  const parsed = parseWorkspaceRecord(record);
  const target = contained(workspaceRoot, path.join(workspaceRoot, 'entities', parsed.owner, workspacePathSegment(parsed.entityId), 'revisions', `${workspacePathSegment(parsed.revisionId)}.json`));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const bytes = Buffer.from(`${canonicalJson(parsed)}\n`, 'utf8');
  if (fs.existsSync(target)) {
    const existing = fs.readFileSync(target);
    if (!existing.equals(bytes)) throw new WorkspaceContractError('WORKSPACE_RECORD_COLLISION', parsed.revisionId);
  } else writeExclusiveFlushed(target, bytes);
  return target;
}

export function readWorkspaceRecord(workspaceRoot: string, ref: WorkspaceRecordRef): WorkspaceRecordV2 {
  const target = contained(workspaceRoot, path.join(workspaceRoot, 'entities', ref.owner, workspacePathSegment(ref.entityId), 'revisions', `${workspacePathSegment(ref.revisionId)}.json`));
  const parsed = parseWorkspaceRecord(JSON.parse(fs.readFileSync(target, 'utf8')));
  if (parsed.sha256 !== ref.sha256) throw new WorkspaceContractError('WORKSPACE_RECORD_REF_HASH_MISMATCH', ref.revisionId);
  return parsed;
}

function writeExclusiveFlushed(filename: string, bytes: Buffer) { const handle = fs.openSync(filename, 'wx'); try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); } finally { fs.closeSync(handle); } }
function contained(root: string, target: string) { const relative = path.relative(path.resolve(root), path.resolve(target)); if (relative.startsWith('..') || path.isAbsolute(relative)) throw new WorkspaceContractError('WORKSPACE_PATH_BOUNDARY', target); return path.resolve(target); }
