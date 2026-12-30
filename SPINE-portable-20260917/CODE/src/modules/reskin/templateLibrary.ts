// The templates a reskin can use: the shipped ones and those the team uploaded. Uploaded ones have versions, and
// a run always goes on with the version it was begun on, also when the template was changed or deleted since.
import type { CustomTemplateInfo, StaticTemplate, StaticTemplateCatalog } from '../template-index/staticTemplateContracts';
import { loadStaticTemplateCatalog, parseStaticTemplate, readTemplateAsset, StaticTemplateError } from '../template-index/staticTemplateRepository';
import { extractOriginalPart } from './core/atlasPage.ts';
import { isTemplateReskinReady } from './core/classify.ts';
import type { RgbaImage, WeaponTargetResult } from './core/contracts.ts';
import { analyzeWeaponTarget } from './core/weaponSkeleton.ts';
import { decodePng, loadTemplateSpineFiles } from './templateFiles';

export type DeletedTemplate = { templateId: string; name: string; code: string; deletedAt: string };
/** Lightweight summary for the template gallery & dropdowns — avoids shipping 54 MB of `runtimeSets`/`templateDna`/`rigProfile` upfront. */
export type TemplateSummary = {
  templateId: string;
  templateKey: string;
  version: string;
  name: string;
  code: string;
  createdAt?: string;
  updatedAt?: string;
  isCustom: boolean;
};
/** What the uploader decides about a template. */
export type TemplateRules = Pick<CustomTemplateInfo, 'name' | 'code' | 'kinds' | 'idleAnimation' | 'idleReferenceTime' | 'faces' | 'labels' | 'rigProfile'>;

export class TemplateLibraryError extends Error {
  constructor(readonly code: string, readonly detail = '') { super(code); this.name = 'TemplateLibraryError'; }
}

const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;
const isUploaded = (templateId: string) => templateId.startsWith('custom-');
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function uploadedTemplate(value: unknown): StaticTemplate {
  const template = parseStaticTemplate(value), custom = template.custom;
  if (!isUploaded(template.templateId) || !custom || typeof custom.name !== 'string' || typeof custom.code !== 'string' || typeof custom.idleAnimation !== 'string' || !isRecord(custom.kinds) || !isRecord(custom.selfCheck) || !isRecord(custom.weapon)) throw new TemplateLibraryError('TEMPLATE_UNREADABLE');
  return template;
}

/** 'none': the workbench runs a version from before the library (it answers unknown addresses with the page), until it is restarted. 'unreachable': it did not answer just now. */
export type LibraryState = 'ready' | 'none' | 'unreachable';

let shippedCatalogCache: Promise<StaticTemplateCatalog> | null = null;
function readShippedCatalog(): Promise<StaticTemplateCatalog> {
  if (!shippedCatalogCache) {
    shippedCatalogCache = loadStaticTemplateCatalog().catch((error) => {
      shippedCatalogCache = null;
      throw error;
    });
  }
  return shippedCatalogCache;
}

export function summaryOfTemplate(template: StaticTemplate): TemplateSummary {
  const { name, code } = templateLabel(template);
  return {
    templateId: template.templateId,
    templateKey: template.templateKey,
    version: template.version,
    name,
    code,
    ...(template.custom?.createdAt ? { createdAt: template.custom.createdAt } : {}),
    ...(template.custom?.updatedAt ? { updatedAt: template.custom.updatedAt } : {}),
    isCustom: Boolean(template.custom || isUploaded(template.templateId)),
  };
}

function parseIndexEntry(value: unknown): TemplateSummary | null {
  if (!isRecord(value) || value.hidden === true) return null;
  const templateId = typeof value.templateId === 'string' ? value.templateId : '';
  const templateKey = typeof value.templateKey === 'string' ? value.templateKey : '';
  const version = typeof value.version === 'string' ? value.version : '';
  const name = typeof value.name === 'string' ? value.name : '';
  const code = typeof value.code === 'string' ? value.code : '';
  if (!isUploaded(templateId) || !templateKey || !version || !name) return null;
  return {
    templateId,
    templateKey,
    version,
    name,
    code,
    ...(typeof value.createdAt === 'string' ? { createdAt: value.createdAt } : {}),
    ...(typeof value.updatedAt === 'string' ? { updatedAt: value.updatedAt } : {}),
    isCustom: true,
  };
}

async function readLibrary(): Promise<{ templates: StaticTemplate[]; deleted: DeletedTemplate[] } | Exclude<LibraryState, 'ready'>> {
  try {
    const response = await fetch('/template-library/catalog.json', { cache: 'no-cache', redirect: 'error' });
    if (!response.ok) return 'unreachable';
    if (!response.headers.get('content-type')?.includes('application/json')) return 'none';
    const value = await response.json() as { templates?: unknown; deleted?: unknown };
    if (!Array.isArray(value.templates) || !Array.isArray(value.deleted)) return 'unreachable';
    // One that cannot be read or is marked hidden is left out; the others are there.
    const templates = value.templates.flatMap((entry) => {
      try {
        const parsed = uploadedTemplate(entry);
        return parsed.custom?.hidden ? [] : [parsed];
      } catch { return []; }
    });
    return { templates, deleted: value.deleted as DeletedTemplate[] };
  } catch { return 'unreachable'; }
}

async function readLibraryIndex(): Promise<{ templates: TemplateSummary[]; deleted: DeletedTemplate[] } | Exclude<LibraryState, 'ready'>> {
  try {
    const response = await fetch('/template-library/index.json', { cache: 'no-cache', redirect: 'error' });
    if (response.status === 404) {
      // Fallback for an older running host that only serves `/template-library/catalog.json`.
      const full = await readLibrary();
      if (typeof full === 'string') return full;
      for (const tpl of full.templates) primeTemplateCache(tpl);
      return { templates: full.templates.filter(isTemplateReskinReady).map(summaryOfTemplate), deleted: full.deleted };
    }
    if (!response.ok) return 'unreachable';
    if (!response.headers.get('content-type')?.includes('application/json')) return 'none';
    const value = await response.json() as { templates?: unknown; deleted?: unknown };
    if (!Array.isArray(value.templates) || !Array.isArray(value.deleted)) return 'unreachable';
    const templates = value.templates.flatMap((entry) => {
      const parsed = parseIndexEntry(entry);
      return parsed ? [parsed] : [];
    });
    return { templates, deleted: value.deleted as DeletedTemplate[] };
  } catch { return 'unreachable'; }
}

/** Fast gallery loader: fetches lightweight ~97 KB custom index + cached 17 shipped templates; full custom details load on-demand. */
export async function loadReskinTemplateIndex(): Promise<{
  templates: TemplateSummary[];
  shippedTemplates: StaticTemplate[];
  deleted: DeletedTemplate[];
  library: LibraryState;
}> {
  const [shipped, found] = await Promise.all([readShippedCatalog(), readLibraryIndex()]);
  const shippedReady = shipped.templates.filter(isTemplateReskinReady);
  const library = typeof found === 'string' ? { templates: [], deleted: [] } : found;
  return {
    templates: [...library.templates, ...shippedReady.map(summaryOfTemplate)],
    shippedTemplates: shippedReady,
    deleted: library.deleted,
    library: typeof found === 'string' ? found : 'ready',
  };
}

/** The uploaded ones first, newest first. */
export async function loadReskinTemplates(): Promise<{ templates: StaticTemplate[]; deleted: DeletedTemplate[]; library: LibraryState }> {
  const [shipped, found] = await Promise.all([readShippedCatalog(), readLibrary()]), library = typeof found === 'string' ? { templates: [], deleted: [] } : found;
  return { templates: [...library.templates, ...shipped.templates].filter(isTemplateReskinReady), deleted: library.deleted, library: typeof found === 'string' ? found : 'ready' };
}

const versions = new Map<string, Promise<StaticTemplate | null>>();

/** Seeds the per-version cache when a full `StaticTemplate` was just saved, updated, or restored. */
export function primeTemplateCache(template: StaticTemplate): void {
  if (!isUploaded(template.templateId)) return;
  versions.set(`${template.templateId}:${template.version}`, Promise.resolve(template));
}

/** The template a run was begun on. A shipped one is returned in its present version: the caller compares. */
export async function findRunTemplate(templateId: string, version: string): Promise<StaticTemplate | null> {
  if (!isUploaded(templateId)) return (await readShippedCatalog()).templates.find((entry) => entry.templateId === templateId) ?? null;
  const key = `${templateId}:${version}`;
  let found = versions.get(key);
  if (!found) {
    found = (async () => {
      const response = await fetch(`/template-library/versions/${encodeURIComponent(templateId)}/${encodeURIComponent(version)}.json`, { cache: 'no-cache', redirect: 'error' });
      if (response.status === 404) return null;
      if (!response.ok) throw new StaticTemplateError('catalog-unavailable', '模板读取失败，请重新加载。');
      return uploadedTemplate(await response.json());
    })();
    versions.set(key, found);
    // Only what was found stays: the rest is asked for again.
    found.then((template) => { if (!template) versions.delete(key); }, () => versions.delete(key));
  }
  return found;
}

/** Loads the full `StaticTemplate` for any lightweight `TemplateSummary` on demand, reusing the per-version cache. */
export async function loadTemplateDetail(entry: Pick<TemplateSummary, 'templateId' | 'version'>): Promise<StaticTemplate | null> {
  return findRunTemplate(entry.templateId, entry.version);
}

export async function findCurrentTemplate(templateId: string): Promise<StaticTemplate | null> {
  if (!isUploaded(templateId)) return findRunTemplate(templateId, '');
  try {
    const response = await fetch(`/template-library/current/${encodeURIComponent(templateId)}.json`, { cache: 'no-cache', redirect: 'error' });
    const isJson = response.headers.get('content-type')?.includes('application/json');
    if (response.status === 404 && isJson) {
      const payload = await response.json().catch(() => null) as { error?: { code?: string } } | null;
      if (payload?.error?.code === 'TEMPLATE_NOT_FOUND') return null;
    }
    if (response.ok && isJson) {
      const parsed = uploadedTemplate(await response.json());
      primeTemplateCache(parsed);
      return parsed;
    }
  } catch { /* fall through to legacy catalog fallback */ }
  const library = await readLibrary();
  return typeof library === 'string' ? null : library.templates.find((entry) => entry.templateId === templateId) ?? null;
}

async function call(action: string, body: object): Promise<unknown> {
  let response: Response;
  try { response = await fetch(`/api/template-library/${action}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
  catch { throw new TemplateLibraryError('TEMPLATE_LIBRARY_OFFLINE'); }
  const reply = await response.json().catch(() => null) as { result?: unknown; error?: { code?: string; detail?: string } } | null;
  if (response.ok && reply) return reply.result;
  throw new TemplateLibraryError(reply?.error?.code ?? 'TEMPLATE_LIBRARY_FAILED', reply?.error?.detail ?? '');
}

const base64Of = (file: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '');
  reader.onerror = () => reject(new TemplateLibraryError('TEMPLATE_FILE_UNREADABLE'));
  reader.readAsDataURL(file);
});

export type UploadFile = { path: string; file: File };
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** Of everything dropped, what a template is made of: skeletons, atlases, and the pictures the atlases name. */
async function templateFilesOf(files: UploadFile[]): Promise<UploadFile[]> {
  const skeletons = files.filter(({ path }) => /\.skel(?:\.bytes)?$/iu.test(path)), atlases = files.filter(({ path }) => /\.atlas(?:\.txt)?$/iu.test(path));
  const named = new Set((await Promise.all(atlases.map(({ file }) => file.text().catch(() => '')))).flatMap((text) => text.split(/\r?\n/u).map((line) => line.replace(/^﻿/u, '').trim().toLowerCase()).filter((line) => line.endsWith('.png')).map(baseName)));
  const pages = files.filter(({ path }) => named.has(baseName(path).toLowerCase()));
  // Only to say that a JSON skeleton is the wrong kind of export.
  const json = skeletons.length ? [] : files.filter(({ path, file }) => /\.json$/iu.test(path) && file.size < 4 * 1024 * 1024).slice(0, 1);
  return [...skeletons, ...atlases, ...pages, ...json];
}

/** Sends the files to be checked. The template that comes back can be played and shown, and is nobody else's until it is saved. */
export async function inspectTemplateFiles(files: UploadFile[]): Promise<StaticTemplate> {
  const wanted = await templateFilesOf(files);
  if (wanted.reduce((sum, { file }) => sum + file.size, 0) > MAX_UPLOAD_BYTES) throw new TemplateLibraryError('TEMPLATE_TOO_LARGE');
  return uploadedTemplate(await call('drafts', { files: await Promise.all(wanted.map(async ({ path, file }) => ({ path, base64: await base64Of(file) }))) }));
}

export const saveTemplate = async (draft: StaticTemplate, rules: TemplateRules) => {
  const saved = uploadedTemplate(await call('save', { templateId: draft.templateId, ...rules }));
  primeTemplateCache(saved);
  return saved;
};
export const updateTemplate = async (template: StaticTemplate, rules: TemplateRules) => {
  const updated = uploadedTemplate(await call('update', { templateId: template.templateId, expectedUpdatedAt: template.custom!.updatedAt, ...rules }));
  primeTemplateCache(updated);
  return updated;
};
export const deleteTemplate = async (template: StaticTemplate) => { await call('delete', { templateId: template.templateId, expectedUpdatedAt: template.custom!.updatedAt }); };
export const restoreTemplate = async (templateId: string) => {
  const restored = uploadedTemplate(await call('restore', { templateId }));
  primeTemplateCache(restored);
  return restored;
};
export const discardDraft = async (draft: StaticTemplate) => { await call('discard', { templateId: draft.templateId }); };

/** "205张让" → code 205, name 张让; names without a number keep the whole key. */
export const splitKey = (key: string) => { const match = /^(\d+)(.+)$/u.exec(key); return match ? { code: match[1], name: match[2] } : { code: '', name: key }; };
export const templateLabel = (template: StaticTemplate | TemplateSummary): { code: string; name: string } => (
  'isCustom' in template
    ? { code: template.code, name: template.name }
    : (template.custom ? { code: template.custom.code, name: template.custom.name } : splitKey(template.templateKey))
);
export const thumbUrl = (template: Pick<StaticTemplate, 'templateId' | 'version'>) => `/template-assets/${encodeURIComponent(template.templateId)}/${template.version}/thumb.png`;

/** Every part as the atlas has it, straight alpha. */
export async function partPictures(template: StaticTemplate, signal?: AbortSignal): Promise<Map<string, RgbaImage>> {
  const runtime = template.runtimeSets[0], page = decodePng(new Uint8Array(await (await readTemplateAsset(template, runtime.pages[0].relativePath, signal)).arrayBuffer()));
  return new Map(runtime.parts.map((part) => [part.regionName, extractOriginalPart(page, part.region)]));
}

/** Whether the weapon could take a new shape if the parts were what `kinds` says. */
export async function weaponWith(template: StaticTemplate, kinds: CustomTemplateInfo['kinds']): Promise<WeaponTargetResult> {
  return analyzeWeaponTarget({ ...template, custom: { ...template.custom!, kinds } }, (await loadTemplateSpineFiles(template)).skeletonBytes);
}

const ERROR_TEXT: Record<string, (detail: string) => string> = {
  TEMPLATE_SKELETON_MISSING: () => '没找到骨骼文件（.skel 或 .skel.bytes）。在 Spine 里导出「二进制」格式，把导出的三个文件一起放进来。',
  TEMPLATE_SKELETON_JSON: () => '这是 JSON 格式的骨骼。在 Spine 里改成导出「二进制」（.skel），再传一次。',
  TEMPLATE_SKELETON_MANY: (detail) => `有不止一个骨骼文件：${detail}。一次只能上传一套，留下要用的那个。`,
  TEMPLATE_SKELETON_UNREADABLE: () => '骨骼文件读不出来。它要是 Spine 3.8.75 导出的二进制文件，也可能是文件没传完整。',
  TEMPLATE_VERSION_UNSUPPORTED: (detail) => `这是 Spine ${detail} 导出的，目前只支持 3.8.75。在 Spine 里把导出版本选成 3.8.75，再传一次。`,
  TEMPLATE_ATLAS_MISSING: () => '没找到图集文件（.atlas 或 .atlas.txt）。导出骨骼时勾上「打包图集」，把它一起放进来。',
  TEMPLATE_ATLAS_MANY: (detail) => `有不止一个图集文件：${detail}。一次只能上传一套，留下要用的那个。`,
  TEMPLATE_ATLAS_UNREADABLE: () => '图集文件读不出来，确认它是 Spine 3.8 导出的图集。',
  TEMPLATE_PAGES_MANY: (detail) => `图集分成了 ${detail} 张贴图，目前只支持 1 张。打包图集时把最大宽高调大（比如 2048 或 4000），让部件都放进一张图。`,
  TEMPLATE_PAGE_MISSING: (detail) => `没找到贴图 ${detail}。图集要用这个文件名的图，把它一起放进来，别改名。`,
  TEMPLATE_PAGE_UNREADABLE: (detail) => `贴图 ${detail} 读不出来，它要是完好的 PNG 图片。重新导出再试一次。`,
  TEMPLATE_PAGE_TOO_LARGE: (detail) => `贴图有 ${detail}，太大了，换皮时处理不了。最大 4000×4000；打包图集时把最大宽高调小，或者缩小部件再导出。`,
  TEMPLATE_PAGE_SIZE: (detail) => `贴图是 ${detail}，和图集里写的大小不一样。贴图和图集要是同一次导出的。`,
  TEMPLATE_NAME_INVALID: () => '文件名里有不能用的字符。改成普通的文件名，重新导出再传。',
  TEMPLATE_REGION_MISSING: (detail) => `图集里少了骨骼要用的部件：${detail}。骨骼和图集要是同一次导出的。`,
  TEMPLATE_REGION_DUPLICATE: (detail) => `图集里有重名的部件：${detail}。在 Spine 里改名后重新导出。`,
  TEMPLATE_REGION_OVERLAP: (detail) => `图集里有两个部件叠在一起：${detail}。打包图集时把打包方式改成「矩形」（Rectangles），再导出一次。`,
  TEMPLATE_ROTATE_UNSUPPORTED: (detail) => `部件 ${detail} 在图集里的摆放方式还不支持。打包图集时关掉旋转，再导出一次。`,
  TEMPLATE_SKINS_MANY: (detail) => `骨骼里有多个皮肤：${detail}。目前只支持一个皮肤（default）。`,
  TEMPLATE_NO_ANIMATION: () => '骨骼里没有动作。',
  TEMPLATE_NOT_PMA: () => '贴图没有做透明度预乘，换皮后边缘会发白。打包图集时勾上「预乘 Alpha」（Premultiply alpha），再导出一次。',
  TEMPLATE_SELF_CHECK_FAILED: (detail) => `有部件拆下来再放回去会变样：${detail}。重新导出图集再试一次。`,
  TEMPLATE_RUNTIME_FAILED: () => '这套文件播放不了。确认三个文件是同一次从 Spine 3.8.75 导出的。',
  TEMPLATE_TOO_LARGE: () => '文件太大，骨骼、图集和贴图加起来不能超过 32 MB。',
  TEMPLATE_FILE_UNREADABLE: () => '文件读不出来，重新选一次。',
  TEMPLATE_UPLOAD_INVALID: () => '这些文件不能上传，只放骨骼、图集和贴图三个文件再试。',
  TEMPLATE_LABEL_NAME: () => '名字要有 1 到 20 个字，不能带 \\ / : * ? " < > | 这些符号。',
  TEMPLATE_LABEL_CODE: () => '编号只能用字母和数字，最多 12 位，也可以不填。',
  TEMPLATE_LABEL_TAKEN: () => '已经有同名同编号的模板了，换个名字或编号。',
  TEMPLATE_KINDS_NOTHING_TO_DRAW: () => '至少要有一个部件是身体、手脚或头，不然没有东西可以换。',
  TEMPLATE_KINDS_SHARED: (detail) => `${detail} 在贴图里是同一张图，画一个另一个也跟着变，所以要么都重画，要么都保持原样。把它们改成一致再保存。`,
  TEMPLATE_LABELS_INVALID: () => '部位标签只能用英文、数字、空格和 / ( ) -，最多 12 个字符（留空表示自动推断）。',
  TEMPLATE_RIG_PROFILE_INVALID: () => '骨架标定资料格式无效，请点击「自动标定」重新生成后再保存。',
  TEMPLATE_FOLDER_BUSY: () => '模板的文件正被别的程序占用，多半是杀毒软件在扫描。过几秒再点一次，填好的内容都还在。',
  TEMPLATE_CHANGED_BY_OTHER: () => '这套模板刚被别人改过。关掉这个窗口，重新打开后再改。',
  TEMPLATE_DRAFT_GONE: () => '这次上传已经过期或者已经保存过了，重新上传一次。',
  TEMPLATE_NOT_FOUND: () => '这套模板已经不在了，可能刚被别人删掉。',
  TEMPLATE_UNREADABLE: () => '这套模板的文件坏了，读不出来。',
  TEMPLATE_DISK_FULL: () => '工作台那台电脑的磁盘满了，清理后再试。',
  TEMPLATE_LIBRARY_OFFLINE: () => '连不上工作台，确认它还开着。',
  BODY_TOO_LARGE: () => '文件太大，骨骼、图集和贴图加起来不能超过 32 MB。',
  SESSION_REQUIRED: () => '和工作台断开了。双击「CODE\\重新连接工作台.cmd」，在新打开的页面里再试。',
  API_NOT_FOUND: () => '工作台还是旧版本。先停止再启动一次工作台，就能上传模板了。',
  RATE_LIMITED: () => '操作太快了，过一分钟再试。',
};
export function templateErrorText(error: unknown): string {
  if (error instanceof TemplateLibraryError) return ERROR_TEXT[error.code]?.(error.detail) ?? `没有成功（${error.code}），再试一次。`;
  return error instanceof Error && error.message ? error.message : '没有成功，再试一次。';
}
