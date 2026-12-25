import fs from 'node:fs';
import path from 'node:path';

export function parseAtlasPages(atlasText) {
  const pages = [];
  let expectPage = true;
  for (const raw of atlasText.split(/\r\n|\r|\n/u)) {
    const line = raw.trim();
    if (!line) {
      expectPage = true;
      continue;
    }
    if (expectPage && !line.includes(':')) {
      pages.push(line);
      expectPage = false;
    }
  }
  return pages;
}

export function inspectTemplateExportDir(exportDir, id, source, { dataDir, readRigProfile } = {}) {
  if (!fs.existsSync(exportDir)) return null;
  const files = fs.readdirSync(exportDir);
  const skelFile = files.find((f) => /\.skel(?:\.bytes)?$/iu.test(f));
  const atlasFile = files.find((f) => /\.atlas(?:\.txt)?$/iu.test(f));
  if (!skelFile || !atlasFile) return null;
  const atlasText = fs.readFileSync(path.join(exportDir, atlasFile), 'utf8');
  const pages = parseAtlasPages(atlasText).filter((p) => fs.existsSync(path.join(exportDir, p)));
  if (!pages.length) return null;
  return {
    id,
    name: id,
    source, // 'builtin-readonly' | 'custom'
    recommended: id === '205张让',
    skelFile,
    atlasFile,
    pages,
    exportDir,
    hasConfirmedProfile: Boolean(readRigProfile && dataDir ? readRigProfile(dataDir, id)?.confirmedByUser : false),
  };
}

export function createTemplatesStore({
  dataDir,
  readonlyBackupRoot,
  readRigProfile,
  safeId,
  isInside,
}) {
  function listAllTemplates() {
    const list = [];
    if (fs.existsSync(readonlyBackupRoot)) {
      for (const entry of fs.readdirSync(readonlyBackupRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const item = inspectTemplateExportDir(
          path.join(readonlyBackupRoot, entry.name, 'export'),
          entry.name,
          'builtin-readonly',
          { dataDir, readRigProfile },
        );
        if (item) list.push(item);
      }
    }
    const customRoot = path.join(dataDir, 'templates');
    if (fs.existsSync(customRoot)) {
      for (const entry of fs.readdirSync(customRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const item = inspectTemplateExportDir(
          path.join(customRoot, entry.name),
          entry.name,
          'custom',
          { dataDir, readRigProfile },
        );
        if (item) list.push(item);
      }
    }
    return list.sort((a, b) => (b.recommended ? 1 : 0) - (a.recommended ? 1 : 0) || a.id.localeCompare(b.id, 'zh-CN'));
  }

  function findTemplate(id) {
    return listAllTemplates().find((t) => t.id === id) ?? null;
  }

  function saveUploadedTemplate(body) {
    const id = safeId(body.id || body.name || `custom_${Date.now()}`);
    const skelName = String(body.skelName || `${id}.skel.bytes`).replace(/[^a-zA-Z0-9._-]/gu, '_');
    const atlasName = String(body.atlasName || `${id}.atlas.txt`).replace(/[^a-zA-Z0-9._-]/gu, '_');
    if (typeof body.skelBase64 !== 'string' || typeof body.atlasText !== 'string' || !Array.isArray(body.pages) || !body.pages.length) {
      return { ok: false, status: 400, payload: { ok: false, error: '请同时上传 .skel、.atlas 和至少一张贴图 .png' } };
    }
    const targetDir = path.join(dataDir, 'templates', id);
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, skelName), Buffer.from(body.skelBase64, 'base64'));
    fs.writeFileSync(path.join(targetDir, atlasName), body.atlasText, 'utf8');
    for (const page of body.pages) {
      const safePage = path.basename(String(page.name ?? ''));
      if (!safePage || !/\.(?:png|jpg|jpeg)$/iu.test(safePage)) continue;
      fs.writeFileSync(path.join(targetDir, safePage), Buffer.from(String(page.base64 ?? ''), 'base64'));
    }
    const created = inspectTemplateExportDir(targetDir, id, 'custom', { dataDir, readRigProfile });
    if (!created) {
      return { ok: false, status: 400, payload: { ok: false, error: '上传的文件无法识别为有效的 Spine 模板' } };
    }
    const { exportDir: _, ...publicItem } = created;
    return { ok: true, status: 200, payload: { ok: true, template: publicItem } };
  }

  function resolveTemplateFile(id, kind, pageName, mimeTypes) {
    const tpl = findTemplate(id);
    if (!tpl) return { ok: false, status: 404, payload: { ok: false, error: '模板不存在' } };
    let fileName = kind === 'skel' ? tpl.skelFile : kind === 'atlas' ? tpl.atlasFile : (pageName ?? '');
    fileName = path.basename(fileName);
    const fullPath = path.join(tpl.exportDir, fileName);
    if (!fileName || !isInside(tpl.exportDir, fullPath) || !fs.existsSync(fullPath)) {
      return { ok: false, status: 404, payload: { ok: false, error: '资源文件不存在' } };
    }
    const ext = path.extname(fullPath).toLowerCase();
    const data = fs.readFileSync(fullPath);
    return {
      ok: true,
      contentType: kind === 'atlas' ? 'text/plain; charset=utf-8' : (mimeTypes[ext] || 'application/octet-stream'),
      data,
    };
  }

  return {
    listAllTemplates,
    findTemplate,
    saveUploadedTemplate,
    resolveTemplateFile,
  };
}
