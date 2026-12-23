import { stableTaggedId } from '../contracts/canonical.ts';

export const LAYERED_TEMPLATE_KEYS = [
  '216火攻兵1',
  '217双刀兵',
  '222短刀兵',
  '500魔神张飞',
  '501魔神诸葛亮',
  '505魔神马超',
  '506魔神张角',
  '6013孙尚香',
  '6014蔡文姬',
  '6018董卓',
  '6019甄姬',
  '6020貂蝉',
  '6025关羽',
  '6028吕布',
  '主角2',
] as const;

export const TEMPLATE_EXCLUSIONS = [] as const;

export const TEMPLATE_EVIDENCE_ONLY = [
  { templateKey: '主角1', status: 'evidence-only-no-psd', reason: 'PSD 缺失是合法证据状态；分层索引不可用，但正式生产 Profile 使用 export/atlas/source 编译。' },
] as const;

export type LayeredTemplateKey = typeof LAYERED_TEMPLATE_KEYS[number];

export async function createDefaultUngroupedGroup(templateKey: string) {
  return {
    semanticGroupId: await stableTaggedId('semantic-group', templateKey, 'ungrouped'),
    label: '未分组',
    order: 0,
  };
}

export async function createLayeredTemplateCatalog() {
  return Promise.all(LAYERED_TEMPLATE_KEYS.map(async (templateKey) => ({
    templateKey,
    launchable: true as const,
    semanticGroups: [await createDefaultUngroupedGroup(templateKey)],
  })));
}
