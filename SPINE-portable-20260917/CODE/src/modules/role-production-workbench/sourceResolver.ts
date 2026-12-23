import { sameSource } from '../component-editor/cutSession.ts';
import { sha256Bytes } from '../contracts/canonical.ts';
import type { SourceKey, WorkingVersionSourceKey } from '../image-processing/workSource.ts';
import { decodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts';
import type { PixelSource } from '../workflow-pixels/contracts.ts';
import { projectDb } from './projectDb.ts';
import { ProjectRepositoryError } from './projectRepository.ts';
import type { CutoutWorkingVersion } from './cutoutWorkspaceRepository.ts';

export function workingVersionSource(version: CutoutWorkingVersion): WorkingVersionSourceKey {
  return { kind: 'working-version', imageId: version.sourceImageId, documentId: version.documentId,
    workingVersionId: version.workingVersionId, pixelHash: version.pixelHash, width: version.width, height: version.height };
}
function invalid(message: string): never { throw new ProjectRepositoryError('storage-failure', message); }

/** Metadata-only resolution is also used inside callers' atomic write transactions. */
export async function resolveStoredSource(projectId: string, source: SourceKey) {
  source = { ...source };
  if (!source || !Number.isSafeInteger(source.width) || !Number.isSafeInteger(source.height)
    || source.width < 1 || source.height < 1 || source.width * source.height > 16_000_000
    || !/^sha256-[a-f0-9]{64}$/.test(source.pixelHash)) invalid('工作源身份或尺寸无效。');
  const image = await projectDb.images.get(source.imageId);
  if (!image || image.projectId !== projectId || image.workingStatus !== 'ready') invalid('完整工作源不存在或不属于当前项目。');
  if (image.source.kind === 'working-version' || image.source.imageId !== image.imageId || image.source.pixelHash !== image.pixelHash
    || image.source.width !== image.width || image.source.height !== image.height) invalid('根图的完整工作像素身份损坏。');
  let blobId = image.blobId;
  let role: 'working' | 'cutout-rgba' = 'working';
  if (source.kind === 'working-version') {
    const version = await projectDb.cutoutWorkingVersions.get(source.workingVersionId);
    const document = await projectDb.cutoutDocuments.get(source.documentId);
    if (!version || !document || version.projectId !== projectId || document.projectId !== projectId
      || version.documentId !== document.documentId || version.sourceImageId !== image.imageId
      || document.sourceImageId !== image.imageId || !sameSource(version.sourceKey, image.source)
      || !sameSource(document.sourceKey, image.source) || !sameSource(workingVersionSource(version), source)) invalid('不可变工作版本与根图身份不匹配。');
    blobId = version.rgbaBlobId; role = 'cutout-rgba';
  } else if ((source.kind !== undefined && source.kind !== 'image') || !sameSource(image.source, source)) invalid('原图工作像素身份不匹配。');
  const blob = await projectDb.imageBlobs.get(blobId);
  if (!blob || blob.imageId !== image.imageId || blob.role !== role || !(blob.blob instanceof Blob)
    || blob.byteLength !== blob.blob.size || !blob.byteLength) invalid('完整工作源像素文件缺失或损坏。');
  return { image, blob, sourceKey: { ...source } };
}

/** Never falls back to the original image for a missing or damaged working version. */
export async function loadSourcePixels(projectId: string, source: SourceKey): Promise<PixelSource> {
  source = { ...source };
  const resolved = await resolveStoredSource(projectId, source);
  let decoded: ReturnType<typeof decodeBrowserRgbaPng>;
  try { decoded = decodeBrowserRgbaPng(new Uint8Array(await resolved.blob.blob.arrayBuffer())); }
  catch { invalid('完整工作源不是有效 RGBA PNG。'); }
  if (decoded.width !== source.width || decoded.height !== source.height
    || await sha256Bytes(new Uint8Array(decoded.rgba)) !== source.pixelHash) invalid('完整工作源像素与冻结身份不一致。');
  return { sourceKey: { ...source }, rgba: decoded.rgba };
}
