// 只读校验：确认包内构建产物（CODE/dist）与其源码快照互相一致，且都等于随包构建回执。
// 不修改任何文件，不访问网络，不读取凭据。
import fs from 'node:fs';
import path from 'node:path';
import {
  buildCurrentProductBuildSnapshot,
  buildCurrentProductSourceSnapshot,
} from '../CODE/scripts/role-production-v3/product-source-snapshot.mjs';

const packageRoot = path.resolve(import.meta.dirname, '..');
const receiptPath = path.join(packageRoot, 'CODE', 'dist', 'product-build-receipt.json');
const fail = (code, message) => { process.stdout.write(`${JSON.stringify({ ok: false, code, message })}\n`); process.exit(1); };

if (!fs.existsSync(receiptPath)) fail('RECEIPT_MISSING', 'CODE/dist/product-build-receipt.json 不存在。');
const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));

let source;
try { source = buildCurrentProductSourceSnapshot(packageRoot); }
catch (error) { fail('SOURCE_SNAPSHOT_FAILED', `源码快照不可用：${error?.message ?? error}`); }
let build;
try { build = buildCurrentProductBuildSnapshot(packageRoot); }
catch (error) { fail('BUILD_SNAPSHOT_FAILED', `构建快照不可用：${error?.message ?? error}`); }

const sourceMatches = source.treeSha256 === receipt.sourceTreeSha256;
const buildMatches = build.treeSha256 === receipt.treeSha256;
process.stdout.write(`${JSON.stringify({
  ok: sourceMatches && buildMatches,
  receiptSchemaVersion: receipt.schemaVersion,
  sourceTreeSha256: receipt.sourceTreeSha256,
  buildTreeSha256: receipt.treeSha256,
  sourceMatchesReceipt: sourceMatches,
  buildMatchesReceipt: buildMatches,
  checkedBuildFiles: build.files.length,
  checkedSourceFiles: source.files.length,
}, null, 2)}\n`);
if (!sourceMatches || !buildMatches) process.exit(1);
