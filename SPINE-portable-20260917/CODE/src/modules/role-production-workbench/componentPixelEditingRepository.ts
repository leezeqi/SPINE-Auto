import { sameSource } from '../component-editor/cutSession.ts';
import type { SourceKey } from '../image-processing/workSource.ts';
import { savePixelCandidateWithCutRepository } from '../workflow-pixels/browser.ts';
import { projectDb, type ReadyImageRecord } from './projectDb.ts';
import { ProjectRepositoryError } from './projectRepository.ts';
import { loadSourcePixels } from './sourceResolver.ts';

export type SaveEditedComponentVersionInput = {
  projectId: string;
  image: ReadyImageRecord;
  sourceKey: Extract<SourceKey, { kind: 'working-version' }>;
  editRevision: number;
  expectedRevision: number;
  operationId: string;
};

/** Save pixels from the selected component's own canvas as another version of
 * the same project part. The original full-image source/mask is never reapplied. */
export async function saveEditedComponentVersion(input: SaveEditedComponentVersionInput): Promise<Awaited<ReturnType<typeof savePixelCandidateWithCutRepository>>> {
  input = structuredClone(input);
  const invalid = (message: string): never => { throw new ProjectRepositoryError('invalid-input', message); };
  const { projectId, sourceKey } = input;
  if (input.image.kind !== 'component-output' || input.image.projectId !== projectId
    || sourceKey.kind !== 'working-version' || sourceKey.imageId !== input.image.imageId) invalid('组件编辑必须使用所选组件自身的工作版本。');
  const { image, component } = await projectDb.transaction('r', projectDb.images, projectDb.components, async () => {
    const image = await projectDb.images.get(input.image.imageId);
    if (!image || image.projectId !== projectId || image.kind !== 'component-output' || image.lifecycle !== 'active'
      || image.workingStatus !== 'ready' || image.pixelHash !== input.image.pixelHash || !sameSource(image.source, input.image.source)) return invalid('所选组件不存在、已回收或像素身份已变化。');
    const components = (await projectDb.components.where('imageId').equals(image.imageId).toArray()).filter(row => row.projectId === projectId);
    if (components.length !== 1 || !components[0].binding || components[0].binding.projectId !== projectId
      || components[0].binding.projectPartId !== components[0].projectPartId) return invalid('所选组件缺少唯一、有效的项目部件绑定。');
    return { image, component: components[0] };
  });
  if (sourceKey.width !== image.width || sourceKey.height !== image.height) invalid('组件工作版本尺寸必须保持所选组件的完整画布。');
  // Validates the immutable version, document, owner, dimensions and RGBA hash.
  const source = await loadSourcePixels(projectId, sourceKey);
  const { width, height } = source.sourceKey;
  return savePixelCandidateWithCutRepository({
    projectId,
    image,
    candidate: { id: `component-edit:${input.operationId}`, sourceKey: { ...sourceKey }, kind: 'position-rect',
      rect: { x: 0, y: 0, width, height }, mask: { width, height, data: new Uint8Array(width * height).fill(255) }, pixelCount: width * height },
    adoption: { draftId: `component-edit:${input.operationId}`, editRevision: input.editRevision, binding: structuredClone(component.binding) },
    options: { expectedRevision: input.expectedRevision, operationId: input.operationId },
  });
}
