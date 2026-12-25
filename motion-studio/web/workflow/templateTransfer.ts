import { zipSync, strToU8 } from 'fflate';
import { readSkel, type SkelDoc } from '../../core/skel/codec.ts';
import { buildAutoRigProfile } from '../../core/rig/profile.ts';
import type { RigProfile } from '../../core/rig/types.ts';
import { sanitizeMotionName } from '../../core/motion-spec/schema.ts';
import type { MotionSpec } from '../../core/motion-spec/types.ts';
import type { QaReport } from '../../core/qa/gate.ts';
import { studioApi, type TemplateSummary } from '../api';

export type LoadedTemplate = {
  summary: TemplateSummary;
  skelBytes: Uint8Array;
  atlasText: string;
  pages: Record<string, Blob>;
  doc: SkelDoc;
  rig: RigProfile;
};

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export async function loadTemplateWithRig(summary: TemplateSummary): Promise<LoadedTemplate> {
  const assets = await studioApi.fetchTemplateAssets(summary);
  const doc = readSkel(assets.skelBytes);
  const saved = await studioApi.getRigProfile(summary.id);
  const rig = saved.profile ?? buildAutoRigProfile(doc, summary.id);
  return { summary, ...assets, doc, rig };
}

export async function uploadCustomTemplateFiles(files: FileList): Promise<string> {
  const list = [...files];
  const skelFile = list.find((f) => /\.skel(?:\.bytes)?$/iu.test(f.name));
  const atlasFile = list.find((f) => /\.atlas(?:\.txt)?$/iu.test(f.name));
  const imgFiles = list.filter((f) => /\.(?:png|jpg|jpeg)$/iu.test(f.name));
  if (!skelFile || !atlasFile || !imgFiles.length) {
    throw new Error('请同时选择 .skel/.skel.bytes、.atlas/.atlas.txt 和对应的 .png 贴图文件');
  }
  const id = sanitizeMotionName(skelFile.name.replace(/\.skel(?:\.bytes)?$/iu, ''), `tpl_${Date.now()}`);
  const skelBytes = new Uint8Array(await skelFile.arrayBuffer());
  const atlasText = await atlasFile.text();
  const pages = await Promise.all(
    imgFiles.map(async (f) => ({
      name: f.name,
      base64: bytesToBase64(new Uint8Array(await f.arrayBuffer())),
    })),
  );
  const res = await studioApi.uploadTemplate({
    id,
    name: id,
    skelName: skelFile.name,
    atlasName: atlasFile.name,
    skelBase64: bytesToBase64(skelBytes),
    atlasText,
    pages,
  });
  return res.template.id;
}

export async function exportMotionZip({
  target,
  compiledBytes,
  activeSpec,
  qa,
}: {
  target: LoadedTemplate;
  compiledBytes: Uint8Array;
  activeSpec: MotionSpec;
  qa: QaReport | null;
}): Promise<void> {
  const files: Record<string, Uint8Array> = {};
  files[`export/${target.summary.skelFile}`] = compiledBytes;
  files[`export/${target.summary.atlasFile}`] = strToU8(target.atlasText);
  for (const [pageName, blob] of Object.entries(target.pages)) {
    files[`export/${pageName}`] = new Uint8Array(await blob.arrayBuffer());
  }
  files[`spine-project/${target.summary.skelFile.replace(/\.bytes$/iu, '')}`] = compiledBytes;
  files['motion-spec.json'] = strToU8(JSON.stringify(activeSpec, null, 2));
  if (qa) files['qa-report.json'] = strToU8(JSON.stringify(qa, null, 2));
  files['使用说明.txt'] = strToU8([
    'AI Spine 动作工坊导出包',
    `模板：${target.summary.id}`,
    `新增动作：${activeSpec.name}（原动作全部保留未被覆盖）`,
    `Spine 版本：${target.doc.version} / 30fps`,
    `SA 体检：${qa ? (qa.passed ? `通过（${qa.score}/100）` : `存在错误（${qa.score}/100）`) : '未执行'}`,
    '说明：export/ 目录为 Unity/SA 运行时三件套，请人工复核后再合入工程。',
  ].join('\n'));
  const zipBytes = zipSync(files, { level: 5 });
  const blob = new Blob([zipBytes as BlobPart], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${target.summary.id}_${activeSpec.name}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
