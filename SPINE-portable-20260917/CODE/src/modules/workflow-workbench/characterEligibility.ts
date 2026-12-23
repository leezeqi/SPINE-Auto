import type { ImageRecord, ReadyImageRecord } from '../role-production-workbench/projectDb';

export function canGenerateCharacterSplit(image: ImageRecord): image is ReadyImageRecord {
  return image.kind === 'character' && !!image.generationId && image.workingStatus === 'ready' && image.lifecycle === 'active';
}

export function characterSplitUnavailableReason(image: ImageRecord): string {
  if (image.lifecycle !== 'active') return '恢复此图后可继续操作。';
  if (image.workingStatus !== 'ready') return '此图的工作 PNG 尚不可读。';
  if (!image.generationId) return '导入角色可编辑或像素拆分；生成拆分图需选择本工作流的角色生成结果。';
  return '';
}
