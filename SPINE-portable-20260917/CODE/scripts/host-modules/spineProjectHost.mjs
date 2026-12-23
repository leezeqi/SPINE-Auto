// Optional server-side Spine CLI integration: when Spine 3.8.75 is installed on the workbench
// machine, downloads can include a freshly generated `.spine` project with zero user steps.
// When Spine is absent or fails, callers gracefully fall back to the launcher script inside the ZIP.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SPINE_PROJECT_API = '/api/spine-project/';
export const SPINE_PROJECT_MAX_BODY_BYTES = 96 * 1024 * 1024;
const SPINE_VERSION = '3.8.75';
const MAX_SKEL_BYTES = 12 * 1024 * 1024;
const MAX_IMAGES_COUNT = 512;
const MAX_TOTAL_IMAGE_BYTES = 64 * 1024 * 1024;
const CONVERT_TIMEOUT_MS = 60_000;
const DETECT_CACHE_MS = 60_000;
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)$/iu;
const WINDOWS_RESERVED_SEG = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu;

function isSafeImageRelPath(regionName) {
  if (typeof regionName !== 'string' || !regionName || regionName.length > 240 || regionName.startsWith('/') || regionName.includes('\\')) return false;
  return regionName.split('/').every((seg) => (
    seg.length > 0
    && seg !== '.'
    && seg !== '..'
    && !/[<>:"|?*\u0000-\u001f]/u.test(seg)
    && !/[. ]$/u.test(seg)
    && !WINDOWS_RESERVED_SEG.test(seg)
  ));
}

function isSafeBaseName(name) {
  return typeof name === 'string'
    && name.length > 0
    && name.length <= 80
    && !/[<>:"/\\|?*\u0000-\u001f]/u.test(name)
    && !/[. ]$/u.test(name)
    && name !== '.'
    && name !== '..'
    && !WINDOWS_RESERVED.test(name);
}

function inTurn(limit) {
  const waiting = [];
  let running = 0;
  const next = () => { if (running < limit && waiting.length) { running += 1; waiting.shift()(); } };
  return async (task) => {
    await new Promise((resolve) => { waiting.push(resolve); next(); });
    try { return await task(); } finally { running -= 1; next(); }
  };
}

function isFile(target) {
  try { return Boolean(target) && fs.lstatSync(target).isFile(); }
  catch { return false; }
}

function preferConsoleWrapper(executable) {
  if (!executable) return null;
  const clean = executable.replace(/^"+|"+$/gu, '');
  if (!isFile(clean)) return null;
  const comSibling = path.join(path.dirname(clean), 'Spine.com');
  return isFile(comSibling) ? comSibling : clean;
}

function detectSpineCliWindows() {
  const candidates = [];
  if (process.env.SPINE_CLI_PATH) candidates.push(process.env.SPINE_CLI_PATH);

  for (const name of ['Spine.com', 'Spine.exe']) {
    const res = spawnSync('where.exe', [name], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
    if (res.status === 0 && res.stdout) {
      for (const line of res.stdout.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (trimmed) candidates.push(trimmed);
      }
    }
  }

  for (const regKey of [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Spine.exe',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Spine.exe',
    'HKCR\\SpineProject\\shell\\open\\command',
  ]) {
    const res = spawnSync('reg.exe', ['query', regKey, '/ve'], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
    if (res.status === 0 && res.stdout) {
      const match = /"([^"]+Spine\.(?:exe|com))"|([^\s"]+Spine\.(?:exe|com))/iu.exec(res.stdout);
      const hit = match?.[1] ?? match?.[2];
      if (hit) candidates.push(hit);
    }
  }

  for (const drive of ['C:', 'D:', 'E:', 'F:']) {
    for (const rel of [
      'Program Files\\Spine',
      'Program Files (x86)\\Spine',
      'Spine',
      'Tools\\Spine',
      'Software\\Spine',
      'Apps\\Spine',
    ]) {
      const dir = path.join(`${drive}\\`, rel);
      candidates.push(path.join(dir, 'Spine.com'), path.join(dir, 'Spine.exe'));
    }
  }

  for (const candidate of candidates) {
    const found = preferConsoleWrapper(candidate);
    if (found) return found;
  }
  return null;
}

function defaultDetectSpineCli() {
  if (process.env.SPINE_CLI_PATH && isFile(process.env.SPINE_CLI_PATH)) return preferConsoleWrapper(process.env.SPINE_CLI_PATH);
  if (process.platform === 'win32') return detectSpineCliWindows();
  const macPath = '/Applications/Spine.app/Contents/MacOS/Spine';
  return isFile(macPath) ? macPath : null;
}

function defaultRunCli(cli, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(cli, args, { windowsHide: true, cwd, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let settled = false;
    const finish = (code, timedOut = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stderr, timedOut });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish(null, true);
    }, CONVERT_TIMEOUT_MS);
    child.stderr?.on('data', (chunk) => { if (stderr.length < 2000) stderr += chunk.toString('utf8'); });
    child.on('error', () => finish(-1, false));
    child.on('close', (code) => finish(code, false));
  });
}

export function createSpineProjectHost({
  log = () => {},
  cliPath = undefined,
  detectCli = defaultDetectSpineCli,
  runCli = defaultRunCli,
  now = () => Date.now(),
} = {}) {
  const serialize = inTurn(1);
  let cached = { at: -Infinity, value: null };

  function resolveCli() {
    if (cliPath !== undefined) return cliPath && isFile(cliPath) ? preferConsoleWrapper(cliPath) : null;
    const stamp = now();
    if (stamp - cached.at < DETECT_CACHE_MS) return cached.value;
    const value = detectCli();
    cached = { at: stamp, value };
    return value;
  }

  async function build(body) {
    const baseName = body?.baseName;
    const skelBase64 = body?.skelBase64;
    const rawImages = body?.images;
    if (!isSafeBaseName(baseName)) return { status: 400, body: { ok: false, code: 'SPINE_PROJECT_NAME_INVALID' } };
    if (typeof skelBase64 !== 'string' || !skelBase64 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(skelBase64)) {
      return { status: 400, body: { ok: false, code: 'SPINE_PROJECT_SKEL_INVALID' } };
    }
    const skelBytes = Buffer.from(skelBase64, 'base64');
    if (skelBytes.length === 0 || skelBytes.length > MAX_SKEL_BYTES) {
      return { status: 400, body: { ok: false, code: 'SPINE_PROJECT_SKEL_INVALID' } };
    }

    const parsedImages = [];
    if (rawImages !== undefined) {
      if (!Array.isArray(rawImages) || rawImages.length > MAX_IMAGES_COUNT) {
        return { status: 400, body: { ok: false, code: 'SPINE_PROJECT_IMAGES_INVALID' } };
      }
      let totalImageBytes = 0;
      for (const item of rawImages) {
        const regionName = item?.regionName;
        const pngBase64 = item?.pngBase64;
        if (!isSafeImageRelPath(regionName) || typeof pngBase64 !== 'string' || !pngBase64 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(pngBase64)) {
          return { status: 400, body: { ok: false, code: 'SPINE_PROJECT_IMAGES_INVALID' } };
        }
        const pngBytes = Buffer.from(pngBase64, 'base64');
        totalImageBytes += pngBytes.length;
        if (pngBytes.length === 0 || totalImageBytes > MAX_TOTAL_IMAGE_BYTES) {
          return { status: 400, body: { ok: false, code: 'SPINE_PROJECT_IMAGES_INVALID' } };
        }
        parsedImages.push({ regionName, pngBytes });
      }
    }

    const cli = resolveCli();
    if (!cli) return { status: 200, body: { ok: false, code: 'SPINE_CLI_UNAVAILABLE' } };

    return serialize(async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-proj-'));
      try {
        const skelFile = path.join(tmpDir, `${baseName}.skel`);
        const fileName = `${baseName}.spine`;
        const outFile = path.join(tmpDir, fileName);
        const imagesDir = path.join(tmpDir, 'images');
        fs.mkdirSync(imagesDir, { recursive: true });
        for (const { regionName, pngBytes } of parsedImages) {
          const dest = path.join(imagesDir, ...regionName.split('/')) + '.png';
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, pngBytes);
        }
        fs.writeFileSync(skelFile, skelBytes);

        const result = await runCli(cli, ['-u', SPINE_VERSION, '-i', skelFile, '-o', outFile, '-r'], tmpDir);
        if (result.timedOut || result.code !== 0 || !isFile(outFile)) {
          log({ event: 'spine-project-build-failed', code: result.timedOut ? 'timeout' : String(result.code) });
          return { status: 200, body: { ok: false, code: result.timedOut ? 'SPINE_CLI_TIMEOUT' : 'SPINE_CLI_FAILED' } };
        }
        const spineBytes = fs.readFileSync(outFile);
        if (spineBytes.length === 0) {
          return { status: 200, body: { ok: false, code: 'SPINE_CLI_FAILED' } };
        }
        return {
          status: 200,
          body: { ok: true, fileName, spineBase64: spineBytes.toString('base64') },
        };
      } catch (error) {
        log({ event: 'spine-project-build-error', code: String(error?.code ?? error?.message ?? 'unknown').slice(0, 120) });
        return { status: 200, body: { ok: false, code: 'SPINE_CLI_FAILED' } };
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  }

  return {
    async dispatch({ method, pathname, body }) {
      const action = pathname.slice(SPINE_PROJECT_API.length);
      if (method === 'GET' && action === 'status') {
        return { status: 200, body: { ok: true, available: Boolean(resolveCli()), version: SPINE_VERSION } };
      }
      if (method === 'POST' && action === 'build') {
        return build(body && typeof body === 'object' ? body : {});
      }
      return { status: 404, body: { ok: false, code: 'SPINE_PROJECT_ROUTE_NOT_FOUND' } };
    },
  };
}
