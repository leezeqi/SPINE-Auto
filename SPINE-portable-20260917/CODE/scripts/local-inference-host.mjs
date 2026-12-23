import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const LOCAL_INFERENCE_HOST_METHODS = Object.freeze({
  '/api/local-inference/models': ['GET'],
  '/api/local-inference/install': ['POST'],
  '/api/local-inference/import': ['POST'],
  '/api/local-inference/verify': ['POST'],
  '/api/local-inference/infer-input': ['POST'],
  '/api/local-inference/infer': ['POST'],
  '/api/local-inference/cancel': ['POST'],
});
export const LOCAL_INFERENCE_MAX_BODY_BYTES = 5 * 1024 * 1024;

const MODEL_IDS = new Set(['isnet-general', 'isnet-anime', 'u2netp', 'frameronin-u2net', 'svl-birefnet-hr', 'svl-corridor-key', 'svl-esr-smoothing']);
const REQUEST_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/u;
const SOURCE_KEY = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,255}$/u;
const SHA256 = /^sha256-([a-f0-9]{64})$/u;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_INPUT_BYTES = 64 * 1024 * 1024;
const MAX_PIXELS = 16_000_000;

export function createLocalInferenceHost(options = {}) {
  const projectRoot = path.resolve(options.projectRoot ?? process.cwd());
  const inferenceRoot = checkedChild(projectRoot, path.join(projectRoot, 'local-inference'));
  const tempRoot = checkedChild(inferenceRoot, path.join(inferenceRoot, 'temp'));
  const runtimePython = checkedChild(inferenceRoot, options.pythonExecutable ?? path.join(inferenceRoot, 'runtime', 'Scripts', 'python.exe'));
  const runner = checkedChild(inferenceRoot, path.join(inferenceRoot, 'runner.py'));
  const installer = checkedChild(projectRoot, path.join(projectRoot, 'scripts', 'local-inference-install.mjs'));
  const manifestPath = checkedChild(inferenceRoot, path.join(inferenceRoot, 'model-manifest.json'));
  const active = new Map();
  const uploads = new Map();
  const inputUploads = new Map();
  fs.mkdirSync(tempRoot, { recursive: true });

  return {
    methods: LOCAL_INFERENCE_HOST_METHODS,
    async dispatch({ method, pathname, body }) {
      const allowed = LOCAL_INFERENCE_HOST_METHODS[pathname];
      if (!allowed) return failure(404, 'LOCAL_INFERENCE_ROUTE_NOT_FOUND', '本地模型端点不存在。');
      if (!allowed.includes(method)) return failure(405, 'METHOD_NOT_ALLOWED', '该本地模型端点不接受此方法。');
      try {
        if (pathname === '/api/local-inference/models') return { status: 200, body: await status() };
        if (pathname === '/api/local-inference/install') return await install(body);
        if (pathname === '/api/local-inference/import') return await importAsset(body);
        if (pathname === '/api/local-inference/verify') return await verify(body);
        if (pathname === '/api/local-inference/infer-input') return await uploadInferenceInput(body);
        if (pathname === '/api/local-inference/infer') return await infer(body);
        return await cancel(body);
      } catch (error) {
        const code = typeof error?.code === 'string' ? error.code : 'LOCAL_INFERENCE_HOST_FAILED';
        const statusCode = Number.isInteger(error?.status) ? error.status : statusForCode(code);
        return failure(statusCode, code, safeMessage(error));
      }
    },
    async shutdown() {
      await Promise.all([...active.values()].map((entry) => terminateTree(entry.child)));
      const taskRoots = new Set([...active.values()].map((entry) => entry.taskRoot).filter(Boolean));
      for (const taskRoot of taskRoots) removeTaskRoot(taskRoot);
      active.clear(); uploads.clear(); inputUploads.clear();
    },
  };

  async function status() {
    if (!fs.statSync(runtimePython, { throwIfNoEntry: false })?.isFile()) return statusWithoutRuntime();
    return runPythonAction({ action: 'status' }, 180_000);
  }

  async function install(body) {
    exactObject(body, ['schemaVersion', 'requestId', 'modelId', 'confirmed']);
    if (body.schemaVersion !== 'cutout-model-install-request-1' || !REQUEST_ID.test(body.requestId) || body.confirmed !== true) throw hostError(400, 'EXPLICIT_CONFIRMATION_REQUIRED', '必须由用户明确触发模型安装。');
    requireModelId(body.modelId);
    requireIdle();
    const taskKey = `install:${body.requestId}`;
    const taskRoot = checkedChild(tempRoot, path.join(tempRoot, crypto.randomUUID()));
    fs.mkdirSync(taskRoot, { recursive: false });
    const child = spawn(process.execPath, [installer, '--runtime', '--model', body.modelId, '--confirmed', '--task-root', taskRoot], {
      cwd: projectRoot, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'], env: safeChildEnvironment(),
    });
    active.set(taskKey, { child, kind: 'install', requestId: body.requestId, taskRoot });
    try {
      await waitChild(child, 30 * 60_000);
    } finally {
      active.delete(taskKey);
      removeTaskRoot(taskRoot);
    }
    return { status: 200, body: await status() };
  }

  async function importAsset(body) {
    exactObject(body, ['schemaVersion', 'modelId', 'assetId', 'fileName', 'sha256', 'uploadId', 'offset', 'totalBytes', 'chunkBase64', 'complete']);
    if (body.schemaVersion !== 'cutout-model-import-chunk-request-1' || !REQUEST_ID.test(body.uploadId) || !Number.isInteger(body.offset) || body.offset < 0 || !Number.isInteger(body.totalBytes) || typeof body.complete !== 'boolean') throw hostError(400, 'REQUEST_SCHEMA_INVALID', '模型分块导入请求无效。');
    requireModelId(body.modelId);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const model = manifest.models.find((entry) => entry.id === body.modelId);
    if (!model?.assets.includes(body.assetId)) throw hostError(400, 'ASSET_NOT_ALLOWED', '该资源不属于所选模型。');
    const asset = manifest.assets[body.assetId];
    if (body.fileName !== path.basename(asset.path)) throw hostError(400, 'ASSET_FILENAME_INVALID', '资源文件名与固定清单不符。');
    if (body.sha256 !== `sha256-${asset.sha256}`) throw hostError(400, 'ASSET_HASH_NOT_EXPECTED', '提交的资源 SHA-256 不是固定清单值。');
    if (body.totalBytes !== asset.bytes) throw hostError(422, 'ASSET_SIZE_MISMATCH', '导入资源大小与固定清单不符。');
    const bytes = decodeBase64(body.chunkBase64, 3 * 1024 * 1024);
    const destination = checkedChild(inferenceRoot, path.join(inferenceRoot, asset.path));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const uploadKey = `import:${body.uploadId}`;
    let upload = uploads.get(body.uploadId);
    if (!upload) {
      if (body.offset !== 0) throw hostError(409, 'IMPORT_OFFSET_INVALID', '模型导入必须从偏移 0 开始。');
      requireIdle();
      const uploadRoot = checkedChild(tempRoot, path.join(tempRoot, crypto.randomUUID()));
      fs.mkdirSync(uploadRoot, { recursive: false });
      upload = { modelId: body.modelId, assetId: body.assetId, expectedOffset: 0, temporary: checkedChild(uploadRoot, path.join(uploadRoot, 'asset.partial')), uploadRoot, destination, asset };
      uploads.set(body.uploadId, upload); active.set(uploadKey, { child: null, kind: 'import', taskRoot: uploadRoot });
    }
    if (upload.modelId !== body.modelId || upload.assetId !== body.assetId || upload.expectedOffset !== body.offset) throw hostError(409, 'IMPORT_OFFSET_INVALID', '模型导入分块身份或偏移不连续。');
    try {
      fs.appendFileSync(upload.temporary, bytes, { flag: upload.expectedOffset === 0 ? 'wx' : 'a' });
      upload.expectedOffset += bytes.length;
      if (upload.expectedOffset > asset.bytes || body.complete !== (upload.expectedOffset === asset.bytes)) throw hostError(422, 'IMPORT_COMPLETION_INVALID', '模型导入完成标记或累计大小无效。');
      if (!body.complete) return { status: 202, body: { schemaVersion: 'cutout-model-list-1', models: [], singleTask: true, implicitDownloads: false, implicitFallbacks: false } };
      if (await sha256File(upload.temporary) !== asset.sha256) throw hostError(422, 'ASSET_HASH_MISMATCH', '导入资源 SHA-256 校验失败。');
      fs.renameSync(upload.temporary, destination);
      if (asset.kind === 'zip') await extractImportedArchive(asset, destination, uploadKey, upload.uploadRoot);
      uploads.delete(body.uploadId); active.delete(uploadKey); removeTaskRoot(upload.uploadRoot);
      return { status: 200, body: await status() };
    } catch (error) {
      uploads.delete(body.uploadId); active.delete(uploadKey); removeTaskRoot(upload.uploadRoot);
      throw error;
    }
  }

  async function verify(body) {
    exactObject(body, ['schemaVersion', 'requestId', 'modelId', 'device']);
    if (body.schemaVersion !== 'cutout-model-verify-request-1' || !REQUEST_ID.test(body.requestId)) throw hostError(400, 'REQUEST_SCHEMA_INVALID', '模型校验请求版本无效。');
    requireModelId(body.modelId);
    if (!['auto', 'cpu', 'cuda', 'vulkan'].includes(body.device)) throw hostError(400, 'DEVICE_INVALID', '设备选项无效。');
    requireIdle();
    const taskKey = `verify:${body.requestId}`;
    active.set(taskKey, { child: null, kind: 'verify', requestId: body.requestId });
    try {
      const timeoutMs = body.modelId === 'svl-corridor-key' ? 30 * 60_000 : 15 * 60_000;
      return { status: 200, body: await runPythonAction({ action: 'probe', modelId: body.modelId, device: body.device }, timeoutMs, taskKey) };
    } finally {
      active.delete(taskKey);
    }
  }

  async function uploadInferenceInput(body) {
    exactObject(body, ['schemaVersion', 'requestId', 'sourceKey', 'sha256', 'offset', 'totalBytes', 'chunkBase64', 'complete']);
    if (body.schemaVersion !== 'cutout-inference-input-chunk-request-1' || !REQUEST_ID.test(body.requestId) || !SOURCE_KEY.test(body.sourceKey) || !SHA256.test(body.sha256) || !Number.isInteger(body.offset) || body.offset < 0 || !Number.isInteger(body.totalBytes) || body.totalBytes < 1 || body.totalBytes > MAX_INPUT_BYTES || typeof body.complete !== 'boolean') throw hostError(400, 'INFERENCE_INPUT_CHUNK_INVALID', '推理输入分块请求无效。');
    const bytes = decodeBase64(body.chunkBase64, 3 * 1024 * 1024);
    const activeKey = `input:${body.requestId}`;
    let upload = inputUploads.get(body.requestId);
    if (!upload) {
      if (body.offset !== 0) throw hostError(409, 'INFERENCE_INPUT_OFFSET_INVALID', '推理输入必须从偏移 0 开始。');
      requireIdle();
      const uploadRoot = checkedChild(tempRoot, path.join(tempRoot, crypto.randomUUID()));
      fs.mkdirSync(uploadRoot, { recursive: false });
      upload = { requestId: body.requestId, sourceKey: body.sourceKey, sha256: body.sha256, totalBytes: body.totalBytes, expectedOffset: 0, uploadRoot, inputPath: checkedChild(uploadRoot, path.join(uploadRoot, 'input.png')), complete: false };
      inputUploads.set(body.requestId, upload); active.set(activeKey, { child: null, kind: 'input', taskRoot: uploadRoot, requestId: body.requestId });
    }
    if (upload.sourceKey !== body.sourceKey || upload.sha256 !== body.sha256 || upload.totalBytes !== body.totalBytes || upload.expectedOffset !== body.offset || upload.complete) throw hostError(409, 'INFERENCE_INPUT_OFFSET_INVALID', '推理输入分块身份或偏移不连续。');
    try {
      fs.appendFileSync(upload.inputPath, bytes, { flag: upload.expectedOffset === 0 ? 'wx' : 'a' });
      upload.expectedOffset += bytes.length;
      if (upload.expectedOffset > upload.totalBytes || body.complete !== (upload.expectedOffset === upload.totalBytes)) throw hostError(422, 'INFERENCE_INPUT_COMPLETION_INVALID', '推理输入完成标记或累计大小无效。');
      if (body.complete) {
        if (`sha256-${await sha256File(upload.inputPath)}` !== upload.sha256) throw hostError(422, 'SOURCE_HASH_MISMATCH', '工作图字节与 source sha256 不一致。');
        upload.dimensions = parsePngDimensions(fs.readFileSync(upload.inputPath)); upload.complete = true;
        if (upload.dimensions.width * upload.dimensions.height > MAX_PIXELS) throw hostError(413, 'INPUT_PIXEL_LIMIT_EXCEEDED', '输入超过 16,000,000 像素。');
      }
      return { status: body.complete ? 201 : 202, body: { schemaVersion: 'cutout-inference-input-upload-result-1', requestId: body.requestId, receivedBytes: upload.expectedOffset, complete: upload.complete } };
    } catch (error) {
      inputUploads.delete(body.requestId); active.delete(activeKey); removeTaskRoot(upload.uploadRoot); throw error;
    }
  }

  async function infer(body) {
    validateInferenceRequest(body);
    const upload = inputUploads.get(body.source.uploadId);
    if (!upload?.complete || upload.requestId !== body.requestId || upload.sourceKey !== body.source.sourceKey || upload.sha256 !== body.source.sha256) throw hostError(409, 'INFERENCE_INPUT_NOT_READY', '推理输入尚未完整上传或身份不匹配。');
    const dimensions = upload.dimensions;
    const taskRoot = upload.uploadRoot;
    const inputPath = upload.inputPath;
    const outputPath = checkedChild(taskRoot, path.join(taskRoot, 'output.png'));
    const taskKey = `infer:${body.requestId}`;
    active.delete(`input:${body.requestId}`);
    active.set(taskKey, { child: null, kind: 'infer', requestId: body.requestId, taskRoot });
    try {
      const execution = await runPythonAction({ action: 'infer', modelId: body.modelId, inputPath, outputPath, parameters: body.parameters }, 15 * 60_000, taskKey);
      const output = fs.readFileSync(outputPath);
      const outputDimensions = parsePngDimensions(output);
      if (outputDimensions.width !== dimensions.width || outputDimensions.height !== dimensions.height || output[25] !== 6) throw hostError(502, 'OUTPUT_CONTRACT_INVALID', '模型没有返回原尺寸 RGBA PNG。');
      const outputHash = crypto.createHash('sha256').update(output).digest('hex');
      return {
        status: 200,
        body: {
          schemaVersion: 'cutout-inference-result-1', requestId: body.requestId, modelId: body.modelId, sourceKey: body.source.sourceKey, sourceSha256: body.source.sha256,
          output: { mediaType: 'image/png', bytesBase64: output.toString('base64'), sha256: `sha256-${outputHash}`, width: dimensions.width, height: dimensions.height, pixelFormat: 'straight-alpha-rgba8' },
          execution: { modelName: execution.modelName, modelVersion: execution.modelVersion, adapterVersion: execution.adapterVersion, actualDevice: execution.actualDevice, stages: execution.stages, durationMs: execution.durationMs },
        },
      };
    } finally {
      active.delete(taskKey);
      inputUploads.delete(body.source.uploadId);
      removeTaskRoot(taskRoot);
    }
  }

  async function cancel(body) {
    exactObject(body, ['schemaVersion', 'requestId']);
    if (body.schemaVersion !== 'cutout-inference-cancel-request-1' || !REQUEST_ID.test(body.requestId)) throw hostError(400, 'CANCEL_REQUEST_INVALID', '取消请求无效。');
    const key = [`infer:${body.requestId}`, `input:${body.requestId}`, `import:${body.requestId}`, `install:${body.requestId}`, `verify:${body.requestId}`].find((candidate) => active.has(candidate));
    const task = active.get(key);
    if (task?.child) await terminateTree(task.child);
    const upload = uploads.get(body.requestId);
    if (upload) { uploads.delete(body.requestId); active.delete(key); removeTaskRoot(upload.uploadRoot); }
    const inputUpload = inputUploads.get(body.requestId);
    if (inputUpload) { inputUploads.delete(body.requestId); active.delete(key); removeTaskRoot(inputUpload.uploadRoot); }
    return { status: 200, body: { schemaVersion: 'cutout-inference-cancel-result-1', requestId: body.requestId, cancelled: Boolean(task) } };
  }

  async function runPythonAction(action, timeoutMs, activeKey = null) {
    if (!fs.statSync(runtimePython, { throwIfNoEntry: false })?.isFile()) throw hostError(503, 'RUNTIME_NOT_INSTALLED', 'SPINE 私有 Python 运行时未安装。');
    const actionRoot = checkedChild(tempRoot, path.join(tempRoot, crypto.randomUUID()));
    fs.mkdirSync(actionRoot, { recursive: false });
    const requestPath = checkedChild(actionRoot, path.join(actionRoot, 'request.json'));
    const responsePath = checkedChild(actionRoot, path.join(actionRoot, 'response.json'));
    fs.writeFileSync(requestPath, JSON.stringify(action), { encoding: 'utf8', flag: 'wx' });
    const child = spawn(runtimePython, [runner, '--request', requestPath, '--response', responsePath], {
      cwd: inferenceRoot, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'], env: safeChildEnvironment(),
    });
    if (activeKey && active.has(activeKey)) active.get(activeKey).child = child;
    try {
      await waitChild(child, timeoutMs);
      if (!fs.statSync(responsePath, { throwIfNoEntry: false })?.isFile()) throw hostError(502, 'WORKER_PROTOCOL_ERROR', '本地推理进程没有返回协议响应。');
      const response = JSON.parse(fs.readFileSync(responsePath, 'utf8'));
      if (response.ok !== true) throw hostError(statusForCode(response.error?.code), response.error?.code ?? 'LOCAL_INFERENCE_FAILED', response.error?.message ?? '本地推理失败。');
      return response.result;
    } finally {
      removeTaskRoot(actionRoot);
    }
  }

  async function extractImportedArchive(asset, archivePath, activeKey, stagingRoot) {
    if (!fs.existsSync(runtimePython)) throw hostError(503, 'RUNTIME_NOT_INSTALLED', '解压固定资源前必须先安装 SPINE 私有运行时。');
    const destination = checkedChild(inferenceRoot, path.join(inferenceRoot, asset.extractTo));
    const extractor = checkedChild(inferenceRoot, path.join(inferenceRoot, 'extract_archive.py'));
    const child = spawn(runtimePython, [extractor, '--archive', archivePath, '--destination', destination, '--strip-components', String(asset.stripComponents), '--include-json', JSON.stringify(asset.includeAfterStrip ?? []), '--staging-root', stagingRoot], { cwd: inferenceRoot, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'], env: safeChildEnvironment() });
    if (active.has(activeKey)) active.get(activeKey).child = child;
    await waitChild(child, 180_000);
  }

  function statusWithoutRuntime() {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return {
      schemaVersion: 'cutout-model-list-1', singleTask: true, implicitDownloads: false, implicitFallbacks: false,
      models: manifest.models.map((model) => {
        const installedBytes = model.assets.reduce((sum, id) => sum + (fs.statSync(path.join(inferenceRoot, manifest.assets[id].path), { throwIfNoEntry: false })?.size ?? 0), 0);
        const missing = model.assets.some((id) => !fs.statSync(path.join(inferenceRoot, manifest.assets[id].path), { throwIfNoEntry: false })?.isFile());
        return { schemaVersion: 'cutout-model-status-1', modelId: model.id, displayName: model.displayName, modelName: model.modelName, modelVersion: model.modelVersion, adapterVersion: model.adapterVersion, state: missing ? 'not-installed' : 'runtime-unavailable', actualDevice: null, supportedDevices: model.supportedDevices, installedBytes, expectedBytes: model.assets.reduce((sum, id) => sum + manifest.assets[id].bytes, 0), checks: [{ id: 'python-runtime', kind: 'python-package', state: 'missing', detail: 'SPINE 私有 Python 3.11 运行时未安装。' }], message: missing ? '模型资源与私有运行时未完整安装。' : '模型文件存在，但私有运行时不可用。', lastVerifiedAt: null };
      }),
    };
  }

  function requireIdle() {
    if (active.size > 0) throw hostError(409, 'LOCAL_INFERENCE_BUSY', '本地模型一次只执行一个安装、校验或推理任务。');
  }
}

function validateInferenceRequest(body) {
  exactObject(body, ['schemaVersion', 'requestId', 'modelId', 'source', 'parameters']);
  if (body.schemaVersion !== 'cutout-inference-request-1' || !REQUEST_ID.test(body.requestId)) throw hostError(400, 'INFERENCE_REQUEST_INVALID', '推理请求版本或 requestId 无效。');
  requireModelId(body.modelId);
  exactObject(body.source, ['sourceKey', 'mediaType', 'sha256', 'uploadId']);
  if (!SOURCE_KEY.test(body.source.sourceKey) || body.source.mediaType !== 'image/png' || !SHA256.test(body.source.sha256) || !REQUEST_ID.test(body.source.uploadId)) throw hostError(400, 'SOURCE_INVALID', '工作图身份、类型、上传身份或哈希无效。');
  validateParameters(body.modelId, body.parameters);
}

function validateParameters(modelId, value) {
  if (modelId === 'isnet-general' || modelId === 'isnet-anime') { exactObject(value, ['device']); device(value.device); return; }
  if (modelId === 'frameronin-u2net' || modelId === 'u2netp') {
    exactObject(value, ['device', 'alphaMatting', 'foregroundThreshold', 'backgroundThreshold', 'trimapErodeRadius']);
    device(value.device); boolean(value.alphaMatting, 'alphaMatting'); integer(value.foregroundThreshold, 1, 255, 'foregroundThreshold'); integer(value.backgroundThreshold, 0, 254, 'backgroundThreshold'); integer(value.trimapErodeRadius, 0, 20, 'trimapErodeRadius');
    if (value.foregroundThreshold <= value.backgroundThreshold) throw hostError(400, 'MATTING_THRESHOLDS_INVALID', '前景阈值必须大于背景阈值。');
    return;
  }
  if (modelId === 'svl-birefnet-hr') {
    exactObject(value, ['device', 'inferenceSize', 'backgroundRgb', 'shrinkRadius']);
    device(value.device); inferenceSize(value.inferenceSize); rgb(value.backgroundRgb); integer(value.shrinkRadius, 0, 20, 'shrinkRadius'); return;
  }
  if (modelId === 'svl-corridor-key') {
    exactObject(value, ['device', 'screen', 'coarseMask', 'backgroundRgb', 'coarseThreshold', 'coarseSoftness', 'inferenceSize', 'colorSpace', 'despillStrength', 'refinerScale', 'despeckleEnabled', 'despeckleSize', 'garbageMatteEnabled', 'garbageMattePixels']);
    device(value.device); oneOf(value.screen, ['green', 'blue'], 'screen'); oneOf(value.coarseMask, ['chroma', 'birefnet'], 'coarseMask'); rgb(value.backgroundRgb); integer(value.coarseThreshold, 0, 255, 'coarseThreshold'); integer(value.coarseSoftness, 1, 255, 'coarseSoftness'); inferenceSize(value.inferenceSize); oneOf(value.colorSpace, ['srgb', 'linear'], 'colorSpace'); numberRange(value.despillStrength, 0, 1, 'despillStrength'); numberRange(value.refinerScale, 0, 3, 'refinerScale'); boolean(value.despeckleEnabled, 'despeckleEnabled'); integer(value.despeckleSize, 0, 999999, 'despeckleSize'); boolean(value.garbageMatteEnabled, 'garbageMatteEnabled'); integer(value.garbageMattePixels, 1, 500, 'garbageMattePixels'); return;
  }
  exactObject(value, ['device']); oneOf(value.device, ['auto', 'vulkan'], 'device');
}

function parsePngDimensions(bytes) {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString('ascii', 12, 16) !== 'IHDR') throw hostError(415, 'PNG_INVALID', '输入不是有效 PNG。');
  const width = bytes.readUInt32BE(16); const height = bytes.readUInt32BE(20);
  if (!width || !height) throw hostError(422, 'PNG_DIMENSIONS_INVALID', 'PNG 尺寸无效。');
  return { width, height };
}

function decodeBase64(value, maxBytes) {
  if (typeof value !== 'string' || value.length === 0 || value.length > Math.ceil(maxBytes / 3) * 4 + 4 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(value)) throw hostError(413, 'BASE64_INVALID', '资源字节不是受限 Base64。');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > maxBytes || bytes.toString('base64') !== value) throw hostError(413, 'INPUT_BYTE_LIMIT_EXCEEDED', '资源字节超过上限或 Base64 非规范。');
  return bytes;
}

function exactObject(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key)) || keys.some((key) => !(key in value))) throw hostError(400, 'REQUEST_FIELDS_INVALID', '请求字段缺失或包含未允许字段。');
}
function requireModelId(value) { if (!MODEL_IDS.has(value)) throw hostError(400, 'MODEL_NOT_ALLOWED', '模型 ID 不在白名单中。'); }
function device(value) { oneOf(value, ['auto', 'cpu', 'cuda'], 'device'); }
function oneOf(value, allowed, name) { if (!allowed.includes(value)) throw hostError(400, 'PARAMETER_INVALID', `${name} 无效。`); }
function boolean(value, name) { if (typeof value !== 'boolean') throw hostError(400, 'PARAMETER_INVALID', `${name} 必须是布尔值。`); }
function integer(value, min, max, name) { if (!Number.isInteger(value) || value < min || value > max) throw hostError(400, 'PARAMETER_INVALID', `${name} 超出范围。`); }
function numberRange(value, min, max, name) { if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw hostError(400, 'PARAMETER_INVALID', `${name} 超出范围。`); }
function rgb(value) { if (!Array.isArray(value) || value.length !== 3 || value.some((entry) => !Number.isInteger(entry) || entry < 0 || entry > 255)) throw hostError(400, 'PARAMETER_INVALID', 'backgroundRgb 必须是三个 0–255 整数。'); }
function inferenceSize(value) { if (value !== 'auto' && (!Number.isInteger(value) || value < 256 || value > 2560 || value % 32 !== 0)) throw hostError(400, 'PARAMETER_INVALID', '推理尺寸必须是 auto 或 256–2560 范围内的 32 倍数。'); }

function checkedChild(root, candidate) { const resolvedRoot = path.resolve(root); const resolved = path.resolve(candidate); const relative = path.relative(resolvedRoot, resolved); if (relative.startsWith('..') || path.isAbsolute(relative)) throw hostError(500, 'LOCAL_PATH_INVALID', '本地推理路径越出固定目录。'); return resolved; }
function removeTaskRoot(taskRoot) { const root = path.resolve(path.dirname(taskRoot)); const candidate = path.resolve(taskRoot); if (path.basename(root) !== 'temp' || !candidate.startsWith(`${root}${path.sep}`)) throw hostError(500, 'TEMP_PATH_INVALID', '拒绝清理非任务临时目录。'); fs.rmSync(candidate, { recursive: true, force: true }); }
function safeChildEnvironment() { return { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', WINDIR: process.env.WINDIR ?? 'C:\\Windows', PATH: process.env.PATH ?? '', TEMP: process.env.TEMP ?? path.join(process.cwd(), 'local-inference', 'temp'), TMP: process.env.TMP ?? path.join(process.cwd(), 'local-inference', 'temp'), PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONNOUSERSITE: '1', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', TOKENIZERS_PARALLELISM: 'false' }; }

function waitChild(child, timeoutMs) { return new Promise((resolve, reject) => { let stderr = ''; child.stderr?.on('data', (chunk) => { if (stderr.length < 4096) stderr += chunk.toString('utf8').slice(0, 4096 - stderr.length); }); child.stdout?.resume(); const timeout = setTimeout(() => { void terminateTree(child); reject(hostError(504, 'LOCAL_INFERENCE_TIMEOUT', '本地模型任务超时并已终止。')); }, timeoutMs); child.once('error', (error) => { clearTimeout(timeout); reject(error); }); child.once('exit', (code) => { clearTimeout(timeout); code === 0 ? resolve() : reject(hostError(502, 'LOCAL_INFERENCE_PROCESS_FAILED', stderr ? `本地推理进程失败：${sanitizeProcessText(stderr)}` : `本地推理进程退出码 ${code}。`)); }); }); }
function terminateTree(child) { if (!child || child.exitCode !== null) return Promise.resolve(); if (process.platform !== 'win32') { child.kill('SIGKILL'); return Promise.resolve(); } return new Promise((resolve) => { const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false, stdio: 'ignore' }); killer.once('error', () => { child.kill('SIGKILL'); resolve(); }); killer.once('exit', () => resolve()); }); }
function sanitizeProcessText(value) { return value.replace(/[\r\n\t]+/gu, ' ').replace(/(?:token|key|secret|authorization)\s*[:=]\s*\S+/giu, '[redacted]').slice(0, 600); }
function sha256File(filename) { return new Promise((resolve, reject) => { const hash = crypto.createHash('sha256'); const stream = fs.createReadStream(filename); stream.on('data', (chunk) => hash.update(chunk)); stream.once('error', reject); stream.once('end', () => resolve(hash.digest('hex'))); }); }
function safeMessage(error) { return typeof error?.message === 'string' ? error.message : '本地模型 Host 处理失败。'; }
function hostError(status, code, message) { const error = new Error(message); error.status = status; error.code = code; return error; }
function failure(status, code, message) { return { status, body: { error: { code, message } } }; }
function statusForCode(code) { if (/NOT_INSTALLED|NOT_READY|NOT_VERIFIABLE|RUNTIME_UNAVAILABLE|DEVICE_UNAVAILABLE/u.test(code ?? '')) return 409; if (/TIMEOUT/u.test(code ?? '')) return 504; if (/INVALID|NOT_ALLOWED|MISMATCH/u.test(code ?? '')) return 400; return 502; }
