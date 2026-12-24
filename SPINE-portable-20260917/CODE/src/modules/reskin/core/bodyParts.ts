// Heads, hands and the like among the parts: from a hand-made list for the shipped templates, from the uploader for the others.
import type { StaticTemplate } from '../../template-index/staticTemplateContracts.ts';

/** A shipped template by its id, or any template itself: an uploaded one brings the kinds its uploader gave the parts. */
export type TemplateRules = string | Pick<StaticTemplate, 'templateId' | 'custom'>;
export const templateIdOf = (rules: TemplateRules): string => (typeof rules === 'string' ? rules : rules.templateId);
const kindsOf = (rules: TemplateRules) => (typeof rules === 'string' ? undefined : rules.custom?.kinds);

// Which parts may grow wider after the pose image: clothes, armour, hair and limbs, but never the face
// (with its beard), hands or feet. Hand-made list, checked by looking at every part image (2026-12-02).
const KEPT: Record<string, string[]> = {
  '205张让': ['tou', 'yshou', 'yshou11', 'zshou', 'zshou1', 'zshou2', 'youjiao', 'zuojiao'],
  '216火攻兵1': ['daiji', 'youshou', 'zuoshou', 'youjiao', 'zuojiao'],
  // Its youjiao and zuojiao are the lower legs; the shoes are jiao1 and jiao2.
  '217双刀兵': ['head', 'youshou', 'zuoshou', 'jiao1', 'jiao2'],
  '222短刀兵': ['00bu_01', 'shou1', 'shou11', 'youshou', 'zuoshou', 'zuoshou_c', 'zuozhi1_c', '00z_39', '00z_41'],
  '500魔神张飞': ['sc1_lian1', 'sc2_tou', 'youjiao', 'youjiao3', 'zuojiao'],
  // Its z_jiao1 and z_jiao2 are trouser legs.
  '501魔神诸葛亮': ['z_lian', 'sho', 'yousho', 'yousho1', 'youjiao', 'zuojiao'],
  '505魔神马超': ['daiji', 'huzi1', 'huzi2', 'youshou', 'zuoshou', 'zuozhi1_c', 'youjiao'],
  '506魔神张角': ['bu_0', 'sho1', 'z_youshou1', 'z_youshou2', 'z_zuoshou', 'youjiao', 'zuojiao'],
  // Its xiabizhedang is a pointing hand.
  '6013孙尚香': ['lian', 'shouzhang', 'shouzhangaa', 'xiabizhedang', 'youshou', 'zuoshou_a', 'youjiao', 'zuojiao'],
  '6014蔡文姬': ['tou', 'youshou_a', 'zuoshou_a', 'jiao', 'jiao1', 'jiao2'],
  // Its dz_youjiao and dz_zuojiao are trouser legs.
  '6018董卓': ['c_toutou', 'dz_huzi', 'bm_shou9', 'dz_youshou', 'dz_youshouzi', 'dz_zuoshou', 'yshou11', 'z_zuoshou', 'youjiao', 'youjiao1', 'zuojiao', 'zuojiao1'],
  '6019甄姬': ['00bu_0', '00z_24', '00z_44', 'zuosho1', 'zuosho2', 'jiao', 'youjiao', 'zuojiao'],
  '6020貂蝉': ['daiji', 'tou_b', 'tou_c', 'shou1', 'shouzhang', 'youshou', 'youshou_a', 'zuoshou', 'b_zuoshou', 'zuozhi', 'youjiao', 'zuojiao', 'b_youjiao', 'b_zuojiao'],
  '6025关羽': ['00bu_0', 'biao1', 'huzi1', 'huzi2', 'huzi3', 'shou1', 'youshou', 'youshou1', 'zuoshou', '00z_39', '00z_41'],
  '6028吕布': ['00bu_01', 'youshou', 'youshou_c', 'zuoshou', '00z_39', '00z_41'],
  '主角1': ['tou', 'b_tou', 'cemian', 'biao1', 'biao2', 'biao3', 'z_shou', 'z_shou_01', 'b_jiao_01', 'b_jiao_02', 'z_jiao_01', 'z_jiao_02'],
  '主角2': ['tou', 'b_tou', 'cemian', 'biao1', 'biao2', 'biao3', 'biao4', 'z_shou', 'z_shou11', 'z_shou_01', 'z_shou_011', 'b_jiao_01', 'b_jiao_02', 'z_jiao_01', 'z_jiao_02'],
};
/** The heads among the parts above: hair and face drawn as one picture (several when the template shows its head from several sides). */
const HEADS: Record<string, string[]> = {
  '205张让': ['tou'], '216火攻兵1': ['daiji'], '217双刀兵': ['head'], '222短刀兵': ['00bu_01'], '500魔神张飞': ['sc1_lian1', 'sc2_tou'], '501魔神诸葛亮': ['z_lian'],
  '505魔神马超': ['daiji'], '506魔神张角': ['bu_0'], '6013孙尚香': ['lian'], '6014蔡文姬': ['tou'], '6018董卓': ['c_toutou', 'dz_huzi'], '6019甄姬': ['00bu_0'],
  '6020貂蝉': ['daiji', 'tou_b', 'tou_c'], '6025关羽': ['00bu_0'], '6028吕布': ['00bu_01'], '主角1': ['tou', 'b_tou', 'cemian'], '主角2': ['tou', 'b_tou', 'cemian'],
};
/** Earrings and hair pendants: they hang next to the face, so what grows there is hair or a collar, never theirs. */
const ORNAMENTS: Record<string, string[]> = {
  '205张让': ['fa2', 'fa21'], '6013孙尚香': ['erdai'], '6019甄姬': ['00z_17', '00z_6'], '6020貂蝉': ['sansha1', 'sansha5', 'toufa1', 'toufa2', 'toufa4'],
};
const HEAD_NAME = /(?:^|[_/\d])(?:tou|lian|head|cemian)\d*(?:$|_)/u;
/** Head, face, beard, hand, finger, foot and shoe in the pinyin these templates are named with. */
const KEPT_NAME = /(?:^|[_/\d])(?:tou|lian|head|cemian)\d*(?:$|_)|shou|(?:^|[_/])(?:you|zuo|y|z)?sho\d*$|zhi\d|jiao|xie|huzi|biao\d/u;
/** Forearm and wrist name patterns across shipped and custom templates (high-mobility extremities that should not claim outside ribbons/banners). */
const FOREARM_WRIST_NAME = /xiaobi|qianbi|xiabi|shouwan|forearm|lower[_-]?arm|wrist|(?:^|[_/])(?:you|zuo|y|z)wan(?=$|[_/\d])/iu;
/** Core anatomical torso/upper-arm/leg patterns (never auto-marked absent in free mode; excludes armor plates like tuijia/xiongjia). */
const CORE_BODY_NAME = /shenti|xiashen|qugan|(?:^|[_/])(?:[a-z]+_)?shen\d*$|torso|(?<![a-z])body(?=$|[_/\d])|dabi|shangbi|(?:^|[_/])(?:you|zuo|y|z)bi(?:$|[_/\d])|(?:^|[_/])bi\d*$|up[_-]?arm|upper[_-]?arm|(?:da|xiao|you|zuo|y|z)?tui(?!jia)|thigh|shin|calf|(?:^|[_/])(?:l_|r_|left_|right_)?leg\d*(?:$|_)|jiao/iu;
const EXTREMITY_LABEL = /\b(?:HEAD|HAND|FINGERS|FNGR|PALM|FOOT|BOOT|SHOE|FOREARM|F-ARM|WRIST|BRACER|BRCR)\b/iu;
const CORE_ANATOMY_LABEL = /\b(?:TORSO|CHEST|BODY|UP-ARM|FOREARM|F-ARM|ARM|THIGH|SHIN|LEG|HAND|FINGERS|FNGR|PALM|FOOT|BOOT|SHOE|HEAD)\b/iu;
const NON_CORE_LABEL = /\b(?:SHLDR|SHOULDER|ARMOR|CHEST ARMOR|CH-ARM|LEG ARMOR|LG-ARM|HIP GUARD|HIP-GD|CAPE|WING|TAIL|RIBBON|EARRING|EAR|HAIR|ORNAMENT|ORNMNT|SKIRT|SKRT|BK-SKRT|INNER HEM|IN-HEM|HEM|FR-HEM|BELT|BRACER|BRCR|LAPEL|COLLAR)\b/iu;

const reviewedLabelOf = (rules: TemplateRules, regionName: string): string | undefined => (
  typeof rules === 'string'
    ? undefined
    : (rules.custom?.labels?.[regionName] ?? rules.custom?.rigProfile?.partRoles?.[regionName]?.label)
);
const rigRoleOf = (rules: TemplateRules, regionName: string) => (
  typeof rules === 'string' ? undefined : rules.custom?.rigProfile?.partRoles?.[regionName]
);
const baseNameOf = (regionName: string): string => regionName.split('/').at(-1) ?? regionName;

export function isOrnament(rules: TemplateRules, regionName: string): boolean {
  const role = rigRoleOf(rules, regionName);
  if (role) return role.kind === 'ornament';
  const kinds = kindsOf(rules);
  return kinds ? kinds[regionName] === 'ornament' : ORNAMENTS[templateIdOf(rules)]?.includes(regionName) ?? false;
}

/** The parts that take the new character's own outline on the parts sheet. */
export function isHead(rules: TemplateRules, regionName: string): boolean {
  const role = rigRoleOf(rules, regionName);
  if (role) return role.kind === 'head';
  const kinds = kindsOf(rules), templateId = templateIdOf(rules);
  return kinds ? kinds[regionName] === 'head' : HEADS[templateId]?.includes(regionName) ?? (!KEPT[templateId] && HEAD_NAME.test(regionName));
}

/** Facing direction of the template's idle head; null for front/back/unknown orientations. */
export function templateFacing(rules: TemplateRules): 'right' | 'left' | null {
  if (typeof rules !== 'string' && rules.custom) {
    const profileFacing = rules.custom.rigProfile?.facing;
    if (profileFacing) return profileFacing === 'front' ? null : profileFacing;
    return rules.custom.faces === 'other' ? null : rules.custom.faces;
  }
  return KEPT[templateIdOf(rules)] ? 'right' : null;
}

/** For a template that is not on the list, the part's name decides. */
export function canWiden(rules: TemplateRules, regionName: string): boolean {
  const role = rigRoleOf(rules, regionName);
  if (role) return !role.isUnused && role.kind === 'body';
  const kinds = kindsOf(rules);
  if (kinds) return kinds[regionName] === 'body';
  if (isOrnament(rules, regionName)) return false;
  const kept = KEPT[templateIdOf(rules)];
  return kept ? !kept.includes(regionName) : !KEPT_NAME.test(regionName);
}

/** Hands, feet, shoes, fingers, beards and expressions stay locked in template-silhouette mode (`canWiden`), and use wrist/ankle alignment in free-shape mode. */
export function isJointAnchor(rules: TemplateRules, regionName: string): boolean {
  if (isHead(rules, regionName)) return false;
  const role = rigRoleOf(rules, regionName);
  if (role) return !role.isUnused && role.kind === 'limb';
  const kinds = kindsOf(rules);
  if (kinds) {
    const kind = kinds[regionName];
    return kind === 'limb' || (kind !== 'ornament' && kind !== 'body' && KEPT_NAME.test(regionName));
  }
  const kept = KEPT[templateIdOf(rules)];
  return kept ? kept.includes(regionName) : KEPT_NAME.test(regionName);
}

/** Parts whose outer silhouette opens up in free-shape mode: body, clothes, hair, armor, ornaments, hands and feet (heads use their own head logic; linked meshes fall back in runner.ts). */
export function isFreeShapeCandidate(rules: TemplateRules, regionName: string): boolean {
  if (isHead(rules, regionName)) return false;
  const role = rigRoleOf(rules, regionName);
  if (role) return !role.isUnused && (role.kind === 'body' || role.kind === 'ornament' || role.kind === 'limb');
  const kinds = kindsOf(rules);
  if (kinds) return kinds[regionName] === 'body' || kinds[regionName] === 'ornament' || kinds[regionName] === 'limb';
  return isOrnament(rules, regionName) || canWiden(rules, regionName) || isJointAnchor(rules, regionName);
}

/**
 * High-mobility extremities (head, hands, feet, forearms/wrists) that must NOT claim outside-silhouette
 * ribbons/banners/sashes during free-mode `shareOut`, so flowing cloth attaches to torso/hem/belt/skirt/armor/leg slots instead.
 */
export function isExtremityForOutsideGrowth(rules: TemplateRules, regionName: string): boolean {
  if (isHead(rules, regionName) || isJointAnchor(rules, regionName)) return true;
  const role = rigRoleOf(rules, regionName);
  if (role) {
    return ['l_forearm', 'r_forearm', 'l_hand', 'r_hand', 'l_foot', 'r_foot', 'head', 'face_swap', 'bracer'].includes(role.anatomyRole);
  }
  const label = reviewedLabelOf(rules, regionName);
  if (label && EXTREMITY_LABEL.test(label)) return true;
  return FOREARM_WRIST_NAME.test(baseNameOf(regionName));
}

/**
 * Essential character anatomy (head, hands, feet, torso, arms, legs) that should never be auto-flagged
 * as absent in free-mode pose extraction even if partially shifted or narrowed.
 */
export function isCoreAnatomy(rules: TemplateRules, regionName: string): boolean {
  const role = rigRoleOf(rules, regionName);
  if (role) return !role.isUnused && role.isCoreAnatomy;
  if (isExtremityForOutsideGrowth(rules, regionName)) return true;
  if (isOrnament(rules, regionName)) return false;
  const label = reviewedLabelOf(rules, regionName);
  if (label) {
    if (NON_CORE_LABEL.test(label)) return false;
    if (CORE_ANATOMY_LABEL.test(label)) return true;
  }
  return CORE_BODY_NAME.test(baseNameOf(regionName));
}
