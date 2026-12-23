import fs from 'node:fs';
import path from 'node:path';
import { workspaceHash } from '../../src/modules/workspace-kernel/contracts.ts';

export class RoleProductionCommandJournal {
  constructor(root) {
    this.root = path.join(path.resolve(root), 'role-production-commands');
    fs.mkdirSync(this.root, { recursive: true });
  }

  lookup(projectId, body) {
    const filename = this.filename(body.commandId);
    if (!fs.existsSync(filename)) return null;
    const record = readRecord(filename);
    if (record.inputHash !== commandHash(projectId, body) || record.projectId !== projectId || record.type !== body.type) fail('COMMAND_ID_INPUT_MISMATCH');
    return record;
  }

  claim(projectId, body) {
    const existing = this.lookup(projectId, body);
    if (existing) return { fresh: false, record: existing };
    const record = { schemaVersion: 'role-production-command-receipt-1', commandId: body.commandId, projectId, type: body.type, inputHash: commandHash(projectId, body), status: 'claimed', resultRef: null };
    const filename = this.filename(body.commandId);
    try { fs.writeFileSync(filename, `${JSON.stringify(record)}\n`, { encoding: 'utf8', flag: 'wx' }); }
    catch (error) { if (error?.code !== 'EEXIST') throw error; return { fresh: false, record: this.lookup(projectId, body) }; }
    return { fresh: true, record };
  }

  complete(projectId, body, resultRef) {
    const current = this.lookup(projectId, body);
    if (!current) fail('COMMAND_RECEIPT_MISSING');
    const record = { ...current, status: 'completed', resultRef };
    const filename = this.filename(body.commandId); const temporary = `${filename}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(record)}\n`, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temporary, filename);
    return record;
  }

  filename(commandId) { return path.join(this.root, `${commandId}.json`); }
}

function commandHash(projectId, body) { return workspaceHash({ projectId, body }); }
function readRecord(filename) {
  let value; try { value = JSON.parse(fs.readFileSync(filename, 'utf8')); } catch { fail('COMMAND_RECEIPT_UNREADABLE'); }
  const keys = ['commandId','inputHash','projectId','resultRef','schemaVersion','status','type'];
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join('\0') !== keys.join('\0') || value.schemaVersion !== 'role-production-command-receipt-1' || !['claimed','completed'].includes(value.status) || typeof value.commandId !== 'string' || typeof value.projectId !== 'string' || typeof value.type !== 'string' || !/^sha256-[a-f0-9]{64}$/u.test(value.inputHash) || (value.resultRef !== null && typeof value.resultRef !== 'string')) fail('COMMAND_RECEIPT_INVALID');
  return value;
}
function fail(code) { throw Object.assign(new Error(code), { code }); }
