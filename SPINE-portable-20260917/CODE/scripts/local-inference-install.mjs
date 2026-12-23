import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const inferenceRoot = path.join(projectRoot, 'local-inference');
const manifestPath = path.join(inferenceRoot, 'model-manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const runtimePython = path.join(inferenceRoot, 'runtime', 'Scripts', 'python.exe');
const args = process.argv.slice(2);
const confirmed = args.includes('--confirmed');
const runtimeRequested = args.includes('--runtime');
const modelIndex = args.indexOf('--model');
const modelId = modelIndex >= 0 ? args[modelIndex + 1] : null;
const taskRootIndex = args.indexOf('--task-root');
const taskRoot = taskRootIndex >= 0 ? path.resolve(args[taskRootIndex + 1]) : null;

if (!confirmed) fail('EXPLICIT_CONFIRMATION_REQUIRED', '安装运行时或模型必须传入 --confirmed。');
if (!runtimeRequested && !modelId) fail('INSTALL_TARGET_REQUIRED', '必须选择 --runtime 或 --model <id>。');
if (modelId && !manifest.models.some((entry) => entry.id === modelId)) fail('MODEL_NOT_ALLOWED', '模型 ID 不在白名单中。');
if (taskRoot && (!isInside(path.join(inferenceRoot, 'temp'), taskRoot) || !fs.statSync(taskRoot, { throwIfNoEntry: false })?.isDirectory())) fail('TEMP_PATH_INVALID', '安装临时目录不在 SPINE 本地推理 temp 中。');

if (runtimeRequested) {
  await installRuntime();
}
if (modelId) {
  if (!fs.existsSync(runtimePython)) fail('RUNTIME_NOT_INSTALLED', '请先显式安装 SPINE 私有 Python 运行时。');
  await installModel(modelId);
}

process.stdout.write(`${JSON.stringify({ schemaVersion: 'local-inference-install-result-1', runtimeInstalled: fs.existsSync(runtimePython), modelId, completed: true })}\n`);

async function installRuntime() {
  if (!fs.existsSync(runtimePython)) {
    fs.mkdirSync(path.dirname(path.dirname(runtimePython)), { recursive: true });
    const bootstrapPython = findBootstrapPython();
    await run(bootstrapPython, ['-m', 'venv', path.join(inferenceRoot, 'runtime')], projectRoot, 180_000);
  }
  const lockPath = path.join(inferenceRoot, manifest.dependencyLock.path);
  const lockHash = await sha256File(lockPath);
  if (lockHash !== manifest.dependencyLock.sha256) fail('DEPENDENCY_LOCK_MISMATCH', 'requirements.lock 的 SHA-256 与清单不一致。');
  // Install the exact official Windows CUDA wheels before resolving the rest of
  // the lock. URL fragments are pip's mandatory downloaded-content SHA-256 check.
  if (manifest.runtimeWheels?.length) {
    const wheels = [];
    for (const wheel of manifest.runtimeWheels) {
      const url = new URL(wheel.url);
      if (url.protocol !== 'https:' || !['download.pytorch.org', 'download-r2.pytorch.org'].includes(url.hostname) || !/^[a-f0-9]{64}$/u.test(wheel.sha256)) fail('RUNTIME_SOURCE_INVALID', '运行时 wheel 必须来自固定 PyTorch 官方来源并绑定 SHA-256。');
      const cached = safeInferencePath(`runtime-wheels/${decodeURIComponent(path.basename(url.pathname))}`);
      wheels.push(fs.existsSync(cached) && await sha256File(cached) === wheel.sha256 ? cached : `${wheel.url}#sha256=${wheel.sha256}`);
    }
    await run(runtimePython, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '--no-deps', ...wheels], projectRoot, 1_800_000);
  }
  await run(runtimePython, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '-r', lockPath], projectRoot, 1_800_000);
}

async function installModel(targetModelId) {
  const definition = manifest.models.find((entry) => entry.id === targetModelId);
  for (const assetId of definition.assets) {
    const asset = manifest.assets[assetId];
    const destination = safeInferencePath(asset.path);
    if (await matchesAsset(destination, asset)) {
      if (asset.kind === 'zip') await extractZip(asset, destination);
      continue;
    }
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    if (asset.kind === 'local-copy') {
      const source = path.resolve(inferenceRoot, asset.sourcePath);
      if (!isInside(projectRoot, source) || !(await matchesAsset(source, asset))) fail('LOCAL_MODEL_SOURCE_INVALID', `SPINE 固定资源缺失或哈希不符：${assetId}`);
      const partial = `${destination}.partial`;
      fs.copyFileSync(source, partial, fs.constants.COPYFILE_EXCL);
      fs.renameSync(partial, destination);
      continue;
    }
    const partial = `${destination}.partial`;
    await downloadVerified(asset.url, partial, asset.bytes, asset.sha256);
    fs.renameSync(partial, destination);
    if (asset.kind === 'zip') await extractZip(asset, destination);
  }
}

async function extractZip(asset, archivePath) {
  const destination = safeInferencePath(asset.extractTo);
  const extractionArgs = [path.join(inferenceRoot, 'extract_archive.py'), '--archive', archivePath, '--destination', destination, '--strip-components', String(asset.stripComponents), '--include-json', JSON.stringify(asset.includeAfterStrip ?? [])];
  if (taskRoot) extractionArgs.push('--staging-root', taskRoot);
  await run(runtimePython, extractionArgs, projectRoot, 180_000);
  for (const relative of asset.requiredAfterExtract) {
    const extracted = path.resolve(destination, relative);
    if (!isInside(destination, extracted) || !fs.statSync(extracted, { throwIfNoEntry: false })?.isFile()) fail('ARCHIVE_CONTENT_MISSING', `压缩包缺少固定资源：${relative}`);
    const expected = asset.extractedSha256?.[relative];
    if (expected && await sha256File(extracted) !== expected) fail('ARCHIVE_CONTENT_HASH_MISMATCH', `解压资源哈希不符：${relative}`);
  }
}

async function downloadVerified(url, destination, expectedBytes, expectedSha256) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') fail('MODEL_SOURCE_INVALID', '模型来源必须使用 HTTPS。');
  let existingBytes = fs.statSync(destination, { throwIfNoEntry: false })?.size ?? 0;
  if (existingBytes >= expectedBytes) { fs.rmSync(destination, { force: true }); existingBytes = 0; }
  let response = await fetch(parsed, { redirect: 'follow', headers: { Accept: 'application/octet-stream', ...(existingBytes ? { Range: `bytes=${existingBytes}-` } : {}) } });
  if (existingBytes && response.status !== 206) {
    fs.rmSync(destination, { force: true }); existingBytes = 0;
    response = await fetch(parsed, { redirect: 'follow', headers: { Accept: 'application/octet-stream' } });
  }
  if (!response.ok || !response.body) fail('MODEL_DOWNLOAD_FAILED', `模型下载失败：HTTP ${response.status}`);
  const stream = fs.createWriteStream(destination, { flags: existingBytes ? 'a' : 'wx' });
  const hash = crypto.createHash('sha256');
  let bytes = existingBytes;
  if (existingBytes) await updateHashFromFile(hash, destination);
  try {
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > expectedBytes) fail('MODEL_SIZE_MISMATCH', '模型下载内容超过固定大小。');
      hash.update(chunk);
      if (!stream.write(chunk)) await new Promise((resolve) => stream.once('drain', resolve));
    }
    await new Promise((resolve, reject) => stream.end((error) => error ? reject(error) : resolve()));
  } catch (error) {
    stream.destroy();
    throw error;
  }
  if (bytes !== expectedBytes || hash.digest('hex') !== expectedSha256) {
    fs.rmSync(destination, { force: true });
    fail('MODEL_HASH_MISMATCH', '下载资源大小或 SHA-256 与固定清单不符。');
  }
}

function updateHashFromFile(hash, filename) {
  return new Promise((resolve, reject) => { const stream = fs.createReadStream(filename); stream.on('data', (chunk) => hash.update(chunk)); stream.once('error', reject); stream.once('end', resolve); });
}

async function matchesAsset(filename, asset) {
  const stat = fs.statSync(filename, { throwIfNoEntry: false });
  return Boolean(stat?.isFile() && stat.size === asset.bytes && await sha256File(filename) === asset.sha256);
}

function safeInferencePath(relative) {
  const resolved = path.resolve(inferenceRoot, relative);
  if (!isInside(inferenceRoot, resolved)) fail('MODEL_PATH_INVALID', '清单资源路径越出 local-inference。');
  return resolved;
}

function isInside(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function sha256File(filename) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filename);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', () => resolve(hash.digest('hex')));
  });
}

function run(command, commandArgs, cwd, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, { cwd, windowsHide: true, shell: false, stdio: ['ignore', 'inherit', 'inherit'] });
    const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`INSTALL_PROCESS_TIMEOUT:${path.basename(command)}`)); }, timeoutMs);
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    child.once('exit', (code) => { clearTimeout(timeout); code === 0 ? resolve() : reject(new Error(`INSTALL_PROCESS_EXITED:${path.basename(command)}:${code}`)); });
  });
}

function findBootstrapPython() {
  const uv = spawnSync('uv', ['python', 'find', '3.11'], { encoding: 'utf8', windowsHide: true, shell: false });
  const uvPath = uv.status === 0 ? uv.stdout.trim().split(/\r?\n/u)[0] : '';
  if (uvPath && fs.statSync(uvPath, { throwIfNoEntry: false })?.isFile()) return uvPath;
  const launcher = spawnSync('py', ['-V:Astral/CPython3.11.15', '-c', 'import sys;print(sys.executable)'], { encoding: 'utf8', windowsHide: true, shell: false });
  const launcherPath = launcher.status === 0 ? launcher.stdout.trim().split(/\r?\n/u).at(-1) : '';
  if (launcherPath && fs.statSync(launcherPath, { throwIfNoEntry: false })?.isFile()) return launcherPath;
  fail('PYTHON_311_NOT_FOUND', '未找到 Python 3.11，无法建立本地模型运行时。');
}

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}
