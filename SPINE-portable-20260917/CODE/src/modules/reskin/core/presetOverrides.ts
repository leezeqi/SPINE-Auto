// Hand-made lane rules, checked by looking at every part image (2026-12-01).
// Mounts (horses) and effects are kept as shipped; only character and weapon parts are redrawn.
import type { ReskinLane } from './contracts.ts';

type LaneRule = { test: (regionName: string) => boolean; lane: ReskinLane };
const names = (...list: string[]) => (regionName: string) => list.includes(regionName);

const RULES: Record<string, LaneRule[]> = {
  '205张让': [
    { test: (name) => name.startsWith('niao/'), lane: 'effect' }, // crane summoned by skills
    { test: names('jian', 'jian1', 'jian2'), lane: 'effect' }, // sword glow
    { test: names('fuchen1'), lane: 'weapon' }, // fly whisk
  ],
  '6028吕布': [
    // Red Hare: body, hooved legs, flame mane/tail and face armour are 00bu*, except the rider's head 00bu_01.
    { test: (name) => name.startsWith('00bu') && name !== '00bu_01', lane: 'mount' },
    { test: (name) => name.startsWith('00ma_'), lane: 'mount' }, // harness and saddle armour
    { test: names('daizi_m'), lane: 'mount' },
  ],
  '505魔神马超': [
    // Every *_m part is the horse (including youdabi_m / youshou_m, which are its front legs), plus mashi* tassels.
    { test: (name) => name.endsWith('_m') || name.startsWith('mashi'), lane: 'mount' },
  ],
  '主角1': [{ test: (name) => name.startsWith('ctm_'), lane: 'mount' }],
  '主角2': [{ test: (name) => name.startsWith('ctm_'), lane: 'mount' }],
};

export function overrideLane(templateId: string, regionName: string): ReskinLane | null {
  return RULES[templateId]?.find((rule) => rule.test(regionName))?.lane ?? null;
}

/** Folder-style effect sequences shared by several templates (eff/…, tx/…). */
export function prefixLane(regionName: string): ReskinLane | null {
  return regionName.startsWith('eff/') || regionName.startsWith('tx/') ? 'effect' : null;
}
