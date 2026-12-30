// Short uppercase ASCII anatomical labels for free-shape parts sheets, rendered with a tiny pure-TS 5×7
// bitmap font so Node smoke tests and browsers produce identical sheets with zero font/DOM dependencies.
import type { StaticTemplate, TemplatePartKind } from '../../template-index/staticTemplateContracts.ts';
import { refString, type SkelDoc } from '../skel/codec.ts';
import { resolveLinkedMeshParent } from '../skel/evaluator.ts';
import { evaluateAnimationPose, meshWorldPoints, setupWorldTransforms } from '../skel/pose.ts';
import { isHead, templateFacing, templateIdOf, type TemplateRules } from './bodyParts.ts';
import type { ClothChainInfo } from './clothChains.ts';
import type { RgbaImage, SheetSlot } from './contracts.ts';
import { parseHexColor } from './image.ts';
import { attachmentPath } from './weaponSkeleton.ts';

/** Vertical strip reserved strictly ABOVE each slot for its text label (at plan 1× scale). */
export const LABEL_BAND_PX = 26;
/** Pure background gap kept between the bottom of the label ink and `slot.y`. */
export const LABEL_GAP_PX = 6;

/** Minimal 5×7 bitmap font (5 columns per row, MSB = left pixel). */
const FONT_5X7: Record<string, string[]> = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
};

/** Known misnamed or opaque-indexed parts on shipped templates (verified against `.skel` slot topology & part pictures). */
const TEMPLATE_LABEL_OVERRIDES: Record<string, Record<string, string>> = {
  '205张让': {
    fa2: 'EARRING 1',
    fa21: 'EARRING 2',
  },
  '217双刀兵': {
    head: 'HEAD',
    wuqi: 'WEAPON',
    xiashen: 'TORSO',
    xiabai: 'FRONT HEM',
    yaodai: 'BELT',
    zuotui: 'L THIGH',
    youtui: 'R THIGH',
    zuojiao: 'L SHIN',
    youjiao: 'R SHIN',
    jiao1: 'L FOOT',
    jiao2: 'R FOOT',
    zuodabi: 'L UP-ARM',
    youdabi: 'R UP-ARM',
    zuoxiaobi: 'L FOREARM',
    youxiaobi: 'R FOREARM',
    zuoshou: 'L HAND',
    youshou: 'R HAND',
    jianjia1: 'R SHLDR 1',
    jianjia2: 'R SHLDR 2',
    jianjia3: 'L SHOULDER',
    jia1: 'ARMOR 1',
    jia2: 'ARMOR 2',
  },
  '222短刀兵': {
    '00bu_01': 'HEAD',
    '00c_34': 'L UP-ARM',
    '00z_121': 'R FOREARM',
    '00z_14': 'R UP-ARM',
    '00z_171': 'L FOREARM',
    '00z_291': 'HIP GUARD',
    '00z_31': 'FRONT HEM',
    '00z_34': 'L SKIRT',
    '00z_35': 'R SKIRT',
    '00z_38': 'R SHIN',
    '00z_39': 'R FOOT',
    '00z_40': 'L SHIN',
    '00z_41': 'L FOOT',
    '00z_43': 'TORSO',
    '00z_7': 'WEAPON',
  },
  '500魔神张飞': {
    sc1_dangbu: 'FRONT HEM',
  },
  '501魔神诸葛亮': {
    z_jiao1: 'R LEG',
    z_jiao2: 'L LEG',
    z_zuiopiao1: 'L RIBBON',
  },
  '506魔神张角': {
    bu_0: 'HEAD',
    '00z_4': 'WEAPON',
    '00z_6': 'ORNAMENT',
    '00z_7': 'RIBBON',
    '00z_10': 'L SKIRT',
    '00z_12': 'R SKIRT',
    '00z_26': 'BELT',
    '00z_27': 'R SKIRT',
    '00z_28': 'L SKIRT',
    '00z_32': 'FRONT HEM',
    '00z_34': 'L UP-ARM',
    '00z_36': 'L SLEEVE',
    '00z_38': 'L SLEEVE',
    '00z_40': 'TORSO',
    '00z_42': 'R UP-ARM',
    '00z_44': 'R SLEEVE',
    '00z_46': 'R SLEEVE',
    '00z_48': 'R SKIRT',
    '00z_49': 'L SKIRT',
    '00z_50': 'L SHIN',
    '00z_51': 'L THIGH',
    '00z_52': 'R SHIN',
    '00z_53': 'R THIGH',
    '00z_54': 'L SKIRT',
    '00z_55': 'R SKIRT',
    '00z_56': 'BACK HAIR',
    '00z_581': 'ORNAMENT 1',
    '00z_59': 'ORNAMENT 2',
  },
  '6013孙尚香': {
    bu1: 'R UP-ARM',
    xiabizhedang: 'L FINGERS',
  },
  '6018董卓': {
    a_xiuzidi: 'BK SKIRT',
    dz_huzi: 'HEAD',
    dz_youjiao: 'R LEG',
    dz_zuojiao: 'L LEG',
    dz_mao: 'HELMET',
    dz_mao11: 'ALT HELMET',
  },
  '6019甄姬': {
    '00bu_0': 'HEAD',
    '00z_6': 'R EARRING',
    '00z_9': 'HAIR',
    '00z_10': 'HAIR',
    '00z_13': 'BACK HAIR',
    '00z_14': 'HAIR',
    '00z_17': 'L EARRING',
    '00z_23': 'FRONT HEM',
    '00z_24': 'R HAND',
    '00z_25': 'R SLEEVE',
    '00z_26': 'R UP-ARM',
    '00z_28': 'BK SKIRT',
    '00z_29': 'R SKIRT',
    '00z_30': 'BELT',
    '00z_31': 'TORSO',
    '00z_34': 'R SHIN',
    '00z_35': 'R THIGH',
    '00z_36': 'L THIGH',
    '00z_37': 'L SHIN',
    '00z_44': 'L HAND',
    '00z_45': 'L SLEEVE',
    '00z_46': 'L UP-ARM',
    '00z_48': 'INNER HEM',
    '00z_49': 'L SKIRT',
    '00z_50': 'BACK HAIR',
  },
  '6020貂蝉': {
    youxiu3: 'R RIBBON',
    b_youxiu3: 'BK R RIBBON',
    c_youxiu3: 'ALT R RIBBON',
  },
  '6025关羽': {
    '00bu_0': 'HEAD',
    '00c_34': 'L UP-ARM',
    '00z_10': 'R SHLDR',
    '00z_11': 'CAPE',
    '00z_121': 'R FOREARM',
    '00z_14': 'R UP-ARM',
    '00z_171': 'L FOREARM',
    '00z_29': 'HIP GUARD',
    '00z_31': 'FRONT HEM',
    '00z_32': 'L SKIRT',
    '00z_33': 'R SKIRT',
    '00z_34': 'SKIRT',
    '00z_35': 'R SKIRT',
    '00z_38': 'R SHIN',
    '00z_39': 'R FOOT',
    '00z_40': 'L SHIN',
    '00z_41': 'L FOOT',
    '00z_43': 'TORSO',
    '00z_45': 'CAPE',
    tuoshi1: 'HELMET 1',
    tuoshi2: 'HELMET 2',
  },
  '6028吕布': {
    '00bu_01': 'HEAD',
    '00c_34': 'L UP-ARM',
    '00z_10': 'R SHLDR',
    '00z_11': 'CAPE',
    '00z_121': 'R FOREARM',
    '00z_14': 'R UP-ARM',
    '00z_17': 'L FOREARM',
    '00z_171': 'L FOREARM',
    '00z_25': 'L SHLDR',
    '00z_291': 'HIP GUARD',
    '00z_31': 'FRONT HEM',
    '00z_34': 'L SKIRT',
    '00z_35': 'R SKIRT',
    '00z_361': 'CAPE',
    '00z_38': 'R SHIN',
    '00z_39': 'R FOOT',
    '00z_40': 'L SHIN',
    '00z_41': 'L FOOT',
    '00z_43': 'TORSO',
    '00z_45': 'CAPE',
  },
  '主角1': {
    tf1: 'HAIR 1',
    tf2: 'HAIR 2',
    tf3: 'HAIR 3',
  },
  '主角2': {
    aa1: 'ORNAMENT 1',
    aa2: 'ORNAMENT 2',
    qianshi: 'ORNAMENT',
    qianshi1: 'ALT ORNAMENT',
    tf1: 'HAIR 1',
    tf2: 'HAIR 2',
    tf3: 'HAIR 3',
    tf4: 'HAIR 4',
    tf5: 'HAIR 5',
    tf6: 'HAIR 6',
    tf7: 'HAIR 7',
    tf8: 'HAIR 8',
    tf9: 'HAIR 9',
    tf10: 'HAIR 10',
    tf11: 'HAIR 11',
  },
};

export function templateLabelOverrideOf(templateId: string, regionName: string): string | undefined {
  return TEMPLATE_LABEL_OVERRIDES[templateId]?.[regionName];
}

export type AnatomicalHint = {
  /** Normalized vertical center inside the character (0 = head top, 1 = feet bottom). */
  ny: number;
  /** Normalized horizontal offset from character center (-0.5 = left, +0.5 = right). */
  nx: number;
};

/** Common preset labels offered during upload review and per-run slot label correction (users may also type custom labels). */
export const SLOT_LABEL_PRESETS = [
  'HEAD', 'BACK HAIR', 'HAIR', 'HELMET', 'FACE', 'EARRING', 'L EARRING', 'R EARRING', 'BEARD',
  'TORSO', 'COLLAR', 'LAPEL', 'ARMOR', 'CHEST ARMOR', 'SHLDR', 'L SHLDR', 'R SHLDR', 'CAPE', 'WING', 'TAIL', 'BELT',
  'WAIST', 'FRONT HEM', 'BK SKIRT', 'INNER HEM', 'SKIRT', 'L SKIRT', 'R SKIRT', 'PANTS',
  'RIBBON', 'L RIBBON', 'R RIBBON', 'LEG ARMOR',
  'L UP-ARM', 'R UP-ARM', 'L FOREARM', 'R FOREARM', 'L BRACER', 'R BRACER', 'BRACER',
  'L HAND', 'R HAND', 'L FINGERS', 'R FINGERS', 'L SLEEVE', 'R SLEEVE',
  'L THIGH', 'R THIGH', 'L SHIN', 'R SHIN', 'L LEG', 'R LEG', 'L FOOT', 'R FOOT',
  'HIP GUARD', 'ORNAMENT', 'WEAPON',
] as const;

export type PartAuditIssue = {
  regionName: string;
  currentLabel: string;
  suggestedLabel: string;
  suggestedKind?: TemplatePartKind;
  reason: string;
  severity: 'warn' | 'info';
};

function cleanLabelRaw(text: string): string {
  return text.toUpperCase().replace(/[^A-Z0-9 /()-]/gu, '').replace(/\s+/gu, ' ').trim();
}

export function sanitizeSlotLabel(text: string): string {
  return cleanLabelRaw(text).slice(0, 12);
}

const sanitizeLabel = sanitizeSlotLabel;

function sidePrefix(lower: string): string {
  const clean = lower.replace(/^(?:00[a-z]?|11z|sc\d+|dz\d*|nb\d+|zhen|bm|a|b|bk|back|bei|c|alt|s|z_z|z|ce)_+/u, '');
  const youRe = /(?:^|[_/\d-])(?:you|right)(?=[_a-z0-9]|$)|(?:you|yuoyi|right)(?:dabi|shangbi|xiaobi|qianbi|xiabi|shou|sho|zhi|wan|huwan|bi|bijia|gebo|datui|xiaotui|xiaoyui|tui|ku|jiao|xie|jian|jia|pijia|xiu|xiuzi|yixiu|yi|qun|xiabai|yibai|piaodai|dai|bu|fa|erfa|erhuan|bing|zheng)/u;
  const zuoRe = /(?:^|[_/\d-])(?:zuo|zou|left)(?=[_a-z0-9]|$)|(?:zuo|zou|left)(?:dabi|shangbi|xiaobi|qianbi|xiabi|shou|sho|shuo|zhi|wan|huwan|bi|bijia|gebo|datui|xiaotui|xia0tui|tui|ku|jiao|xie|jian|jia|pijia|xiu|xiuzi|yixiu|yi|qun|xiabai|xiaba|yibai|daba|piaodai|dai|bu|fa|erfa|erhuan|bing|zheng)/u;
  for (const s of [clean, lower]) {
    const mYou = youRe.exec(s);
    const mZuo = zuoRe.exec(s);
    if (mYou && (!mZuo || mYou.index <= mZuo.index)) return 'R ';
    if (mZuo && (!mYou || mZuo.index < mYou.index)) return 'L ';
  }
  if (/^y(?:shou|sho|zhi|wan|huwan|shangbi|jiao|qun|tui|bi|dabi|xiaobi|datui|xiaotui|xiu|jian|bing)/u.test(clean)) return 'R ';
  if (/^z(?:shou|sho|zhi|wan|huwan|shangbi|jiao|qun|tui|bi|dabi|xiaobi|datui|xiaotui|xiu|jian|bing)/u.test(clean)) return 'L ';
  if (/(?:_r|(?:db|xb|dt|xt|shou|erhuan|toulh|xiuzi|zhua)y)\d*$/u.test(clean)) return 'R ';
  if (/(?:_l|(?:db|xb|dt|xt|shou|erhuan|toulh|xiuzi|zhua)z)\d*$/u.test(clean)) return 'L ';
  return '';
}

function trailingNum(lower: string): string {
  const m = /(\d+)$/u.exec(lower);
  return m ? ` ${Number(m[1])}` : '';
}

function guessByName(lower: string): string | null {
  const switchPrefix = /^(?:b|bk|back|bei)_/u.test(lower)
    ? 'BK '
    : /^(?:c|alt)_/u.test(lower)
      ? 'ALT '
      : '';
  const stripped = lower
    .replace(/^(?:b|bk|c|back|bei|alt)_+/u, '')
    .replace(/^(?:00[a-z]?|11z|sc\d+|dz\d*|nb\d+|zhen|bm|a|s|z_z|z|ce)_+/u, '')
    .replace(/^xq(?=(?:lian|shenti|shangbi|xiaobi|you|zuo))/u, '')
    .replace(/_+[abzc]$/u, '');
  const side = sidePrefix(stripped) || sidePrefix(lower);
  const num = trailingNum(stripped);
  const withSwitch = (core: string): string => (switchPrefix && !core.startsWith('BK ') && !core.startsWith('ALT ') ? `${switchPrefix}${core}` : core);
  if (/kulou|skull|gujia|baigu|yaozhui|yaoshi|zhuizi|qianshi|kuabao/u.test(stripped)) return withSwitch(`ORNAMENT${num}`);
  if (/toukui|helmet|maozi|guan\d*$|toushi|tuoshi|tou_long|longtou|^chi\d*$/u.test(stripped)) return withSwitch('HELMET');
  if (/maomao|maoling|houmao|^mao\d*$|lingzi|yijing|qianjing|weijin|houjing|toujing|collar/u.test(stripped)) return withSwitch('COLLAR');
  if (/sanjiaoku|neiku|briefs/u.test(stripped)) return withSwitch('WAIST');
  if (/huwan|shoubijia|bijia|zhuwan|bracer|armguard/u.test(stripped)) return withSwitch(`${side}BRACER`);
  if (/xiaobi|qianbi|xiabi|xiaozuobi|xiaoyoubi|(?:zuo|zou|you)wan\d*$|shoubi|(?:^|[_])xb[zy]?\d*$|forearm/u.test(stripped)) return withSwitch(`${side}FOREARM`);
  if (/dabi|shangbi|dazuobi|dayoubi|zoushangbi|gebo|(?:^|[_])(?:zuo|zou|you)bi\d*$|^bi\d*$|(?:^|[_])db[zy]?\d*$|uparm|upperarm/u.test(stripped)) return withSwitch(`${side}UP-ARM`);
  if (/(?:shouzhang|shoukuijia|zuoshuo|zoushou|bushou|(?<!qun)(?:zuo|zou|you)?zhi\d*$|shou\d*|sho\d*|hand)/u.test(stripped) && (!/jian|jia/u.test(stripped) || /shoukuijia/u.test(stripped))) return withSwitch(`${side}HAND`);
  if (/(?:^|[_/\d-])(?:left|right|zuo|zou|you|l|r|qian|hou|bk|fr|z|y)?jian(?:jia\d*|bang\d*|mao\d*|qian\d*|\d*)$|hujian|shoulder|pauldron/u.test(stripped)) return withSwitch(`${side}SHLDR${num}`);
  if (/wuqi|wuqibing|wq\d*$|(?<![a-z])jian(?![a-z])|jiandao|dao(?![a-z])|qiang|gong|fu(?![a-z])|(?:^|[_/])zhang\d*(?:$|_)|(?:^|[_/])shan(?:zi)?\d*(?:$|_)|fuchen|fazhang|dizi|jiubei|tieqiu|tielian|sanbing|weapon|sword|blade|spear|bow|fan|staff/u.test(stripped) && !/jianjia|yaodai|yaidai|jia\d/u.test(stripped)) return 'WEAPON';
  if (/tuijia|hujia/u.test(stripped)) return withSwitch(`${side}LEG ARMOR`);
  if (/datui|liaodatui|(?:^|[_])dt[zy]?\d*$|thigh/u.test(stripped)) return withSwitch(`${side}THIGH`);
  if (/xiaotui|xia0tui|xiaoyui|(?:^|[_])(?:zuo|you)ku\d*$|(?:^|[_])xt[zy]?\d*$|shin|calf/u.test(stripped)) return withSwitch(`${side}SHIN`);
  if (/(?:^|[_/])(?:zuo|zou|you|z|y|l|r)?tui\d*$|leg/u.test(stripped) && !/tuijia/u.test(stripped)) return withSwitch(`${side}LEG`);
  if (/xie|boot|shoe/u.test(stripped)) return withSwitch(`${side}BOOT`);
  if (/(?<!sanjiao)jiao|zoujiao|hqti|hxti|qqianti|foot/u.test(stripped)) return withSwitch(`${side}FOOT`);
  if (/yaojia|xiajia|houjia|youpijia|zuopijia|pijia|dangjia/u.test(stripped)) return withSwitch(`${side}HIP GUARD`);
  if (/^(?:dang|dangbu|qiandang|qdang|qiandanag|zhongdangbu|dudoubu|xiabai_zhong)\d*$/u.test(stripped)) return withSwitch('FRONT HEM');
  if (/xiabai|xiaba|yibai|daba|qunbai|qunzi|qunhou|qunzhi|qun|tunbu|^tun\d*$|^kua\d*$|houyi|(?:youyi|zuoyi)(?!xiu)|dianbu|youbu|zuobu|skirt|hem/u.test(stripped)) return withSwitch(`${side}SKIRT`);
  if (/yaodai|yaidai|yaofeng|yaobu|pidai|^yao\d*$|belt/u.test(stripped)) return withSwitch('BELT');
  if (/chibang|wing/u.test(stripped)) return withSwitch(`${side}WING`);
  if (/pifeng|doupeng|cape|cloak|pibai/u.test(stripped)) return withSwitch('CAPE');
  if (/houfa|fahou|tuofa|fawei|bianzi|mawei/u.test(stripped)) return withSwitch(`BACK HAIR${num}`);
  if (/sansha\d*$/u.test(stripped)) return withSwitch(`HAIR VEIL${num}`);
  if (/toufa|binfa|toufadi|fasheng|toulh|erfa|yumao|liuhai|tf\d+|fa\d*|hair/u.test(stripped)) return withSwitch(`HAIR${num}`);
  if (/erdai|erhuan|touerhuan|erzhui|ershi|earring/u.test(stripped)) return withSwitch(`${side}EARRING`);
  if (/huzi|beard/u.test(stripped)) return withSwitch('BEARD');
  if (/xiuzi|yixiu|xiu|sleeve/u.test(stripped)) return withSwitch(`${side}SLEEVE`);
  if (/xiongjia|xiojia/u.test(stripped)) return withSwitch('CHEST ARMOR');
  if (/shenti|shengti|shangsheng|shangshen|xiashen|shangyi|gaiyi|houyifu|shenzi|(?:^|[_])st\d*$|qugan|xiong|(?<![a-z])shen(?!g(?!ti))|yifu|torso|chest|body|robe|coat/u.test(stripped)) return withSwitch('TORSO');
  if (/(?:^|[_/])(?:kuzi|kuz|kuy|pants)\d*$/u.test(stripped)) return withSwitch('PANTS');
  if (/weiba|tail/u.test(stripped)) return withSwitch('TAIL');
  if (/piaodai|zhopiaodai|zuiopiao|zuopiao|youpiao|shidai|yidai|houdai|qiandai|toudai|daizi|diaosheng|(?<![a-z])sheng\d*$|^dai\d*$|ribbon|sash/u.test(stripped)) return withSwitch(`${side}RIBBON`);
  if (/jia\d*|armor|armour/u.test(stripped)) return withSwitch(`${side}ARMOR${num}`);
  if (/^(?:biao|lian)\d*$/u.test(stripped)) return withSwitch(`FACE${num}`);
  return null;
}

function guessFromPartSlotNames(rules: TemplateRules, regionName: string): string | null {
  if (typeof rules === 'string') return null;
  const runtimeSets = (rules as Partial<StaticTemplate>).runtimeSets;
  const part = runtimeSets?.[0]?.parts?.find((p) => p.regionName === regionName);
  if (!part?.attachmentUses?.length) return null;
  for (const use of part.attachmentUses) {
    if (!use.slotName) continue;
    const slotBase = (use.slotName.split('/').at(-1) ?? use.slotName).toLowerCase();
    const guessed = guessByName(slotBase);
    if (guessed) return guessed;
  }
  return null;
}

function guessByPosition(hint: AnatomicalHint): string {
  const horiz = hint.nx < -0.14 ? 'L ' : hint.nx > 0.14 ? 'R ' : '';
  if (hint.ny < 0.28) return `${horiz}HEAD/TOP`;
  if (hint.ny < 0.56) return horiz ? `${horiz}ARM/SHLDR` : 'TORSO';
  if (hint.ny < 0.72) return horiz ? `${horiz}HIP/HEM` : 'WAIST/HEM';
  if (hint.ny < 0.9) return horiz ? `${horiz}LEG` : 'SKIRT/LEG';
  return `${horiz}FOOT`;
}

/** Crisp short uppercase label naming a part slot for free-shape generation sheets. */
export function slotLabelOf(rules: TemplateRules, regionName: string, lane: 'character' | 'weapon' = 'character', hint?: AnatomicalHint): string {
  const rigRole = typeof rules !== 'string' ? rules.custom?.rigProfile?.partRoles?.[regionName] : undefined;
  const reviewed = typeof rules !== 'string' ? rules.custom?.labels?.[regionName] : undefined;
  if (reviewed) {
    const clean = sanitizeLabel(reviewed);
    if (clean) {
      if (clean === 'ALT HEAD' && rigRole?.view) {
        if (rigRole.view === 'side_right' || rigRole.view === 'side_left') return 'SIDE HEAD';
        if (rigRole.view === 'back') return 'BK HEAD';
      }
      return clean;
    }
  }
  const rigLabel = rigRole?.label;
  if (rigLabel) {
    const clean = sanitizeLabel(rigLabel);
    if (clean) return clean;
  }
  const templateId = templateIdOf(rules);
  const override = TEMPLATE_LABEL_OVERRIDES[templateId]?.[regionName];
  if (override) return sanitizeLabel(override);
  if (lane === 'weapon') return 'WEAPON';
  const base = regionName.split('/').at(-1) ?? regionName;
  const lower = base.toLowerCase();
  if (isHead(rules, regionName)) {
    if (/^(?:b|bk|back|bei|hou|00b)_|_b$/u.test(lower)) return 'BK HEAD';
    if (/^(?:c|ce|side|s|00c)_|_c$/u.test(lower)) return 'SIDE HEAD';
    if (/^alt_/u.test(lower)) return 'ALT HEAD';
    return 'HEAD';
  }
  const named = guessByName(lower) ?? guessFromPartSlotNames(rules, regionName);
  if (named) return sanitizeLabel(named);
  if (hint) return sanitizeLabel(guessByPosition(hint));
  return sanitizeLabel(base) || 'PART';
}

/**
 * Cross-checks part names and kinds against each part's actual vertical/horizontal position in the idle pose.
 * Returns actionable warnings for likely misnamed parts and info prompts for opaque names or L/R flips.
 */
export function auditTemplateParts(
  template: Pick<StaticTemplate, 'templateId' | 'custom' | 'runtimeSets'>,
  kinds: Record<string, TemplatePartKind>,
  hints: ReadonlyMap<string, AnatomicalHint>,
  currentLabels?: Readonly<Record<string, string>>,
): PartAuditIssue[] {
  const issues: PartAuditIssue[] = [];
  const templateId = templateIdOf(template);
  for (const { regionName } of template.runtimeSets[0].parts) {
    const kind = kinds[regionName];
    if (!kind || kind === 'mount' || kind === 'effect' || kind === 'weapon') continue;
    const hint = hints.get(regionName);
    if (!hint) continue;
    const explicitRaw = currentLabels?.[regionName];
    const explicit = explicitRaw ? sanitizeSlotLabel(explicitRaw) : '';
    const base = regionName.split('/').at(-1) ?? regionName;
    const lower = base.toLowerCase();
    const override = TEMPLATE_LABEL_OVERRIDES[templateId]?.[regionName];
    const rigLabel = template.custom?.rigProfile?.partRoles?.[regionName]?.label;
    const named = kind === 'head' ? 'HEAD' : (guessByName(lower) ?? guessFromPartSlotNames(template, regionName));
    const currentLabel = explicit || sanitizeSlotLabel(rigLabel ?? override ?? named ?? guessByPosition(hint));
    const side = sidePrefix(lower);
    const horiz = hint.nx < -0.14 ? 'L ' : hint.nx > 0.14 ? 'R ' : '';
    const sideOrHoriz = side || horiz;

    if (kind === 'head' && hint.ny > 0.48) {
      if (!explicit || explicit === 'HEAD') {
        issues.push({ regionName, currentLabel, suggestedLabel: sanitizeSlotLabel(guessByPosition(hint)), reason: '标为「头」，但待机位置偏低（不在头部区域）', severity: 'warn' });
      }
      continue;
    }
    if (/xiashen/u.test(lower) && hint.ny < 0.56) {
      if (!explicit) {
        issues.push({ regionName, currentLabel, suggestedLabel: 'TORSO', reason: '命名含 xiashen（下身），但实际位于胸腹区，请核对为 TORSO', severity: 'warn' });
      }
      continue;
    }
    if (/jiao|xie|foot|boot|shoe/u.test(lower) && hint.ny < 0.85) {
      if (/\b(?:FOOT|BOOT)\b/u.test(currentLabel)) {
        const suggestedLabel = sanitizeSlotLabel(hint.ny >= 0.66 ? `${sideOrHoriz}SHIN` : `${sideOrHoriz}LEG`);
        issues.push({
          regionName, currentLabel, suggestedLabel,
          suggestedKind: kind === 'limb' ? 'body' : undefined,
          reason: kind === 'limb' ? '命名像脚/鞋，但待机位置偏高（更像小腿/裤腿），建议改标签并归入「身体」' : '命名像脚/鞋，但待机位置偏高（更像小腿/裤腿）',
          severity: 'warn',
        });
      }
      continue;
    }
    if (/xiabai|qunbai|qun|skirt|hem/u.test(lower) && hint.ny < 0.56) {
      if (/\b(?:SKIRT|HEM)\b/u.test(currentLabel)) {
        issues.push({ regionName, currentLabel, suggestedLabel: 'TORSO', reason: '命名像下摆/裙摆，但待机位置偏高（在胸腹区）', severity: 'warn' });
      }
      continue;
    }
    if (!/xiashen/u.test(lower) && /shenti|qugan|xiong|shen|yifu|torso|chest|body|robe|coat/u.test(lower) && hint.ny > 0.7) {
      if (currentLabel === 'TORSO') {
        issues.push({ regionName, currentLabel, suggestedLabel: sanitizeSlotLabel(Math.abs(hint.nx) > 0.14 ? `${horiz}LEG` : 'SKIRT'), reason: '命名像躯干/上衣，但待机位置偏低（在腿脚区）', severity: 'warn' });
      }
      continue;
    }
    if (/jianjia|shoulder|pauldron/u.test(lower) && hint.ny > 0.58) {
      if (/SHLDR/u.test(currentLabel)) {
        issues.push({ regionName, currentLabel, suggestedLabel: 'HIP GUARD', reason: '命名像肩甲，但待机位置偏低（更像腰甲/胯甲）', severity: 'warn' });
      }
      continue;
    }
    if (!named && !override && !explicit) {
      const suggested = sanitizeSlotLabel(rigLabel ?? guessByPosition(hint));
      issues.push({ regionName, currentLabel, suggestedLabel: suggested, reason: '命名看不出部位，已按骨骼拓扑与待机位置预填，请核对', severity: 'info' });
      continue;
    }
    if (!explicit && ((/^L /u.test(currentLabel) && hint.nx > 0.2) || (/^R /u.test(currentLabel) && hint.nx < -0.2))) {
      const flipped = currentLabel.startsWith('L ') ? currentLabel.replace(/^L /u, 'R ') : currentLabel.replace(/^R /u, 'L ');
      issues.push({ regionName, currentLabel, suggestedLabel: sanitizeSlotLabel(flipped), reason: '画面位置与命名左右可能相反（若按人物自身左右命名可忽略）', severity: 'info' });
    }
  }
  return issues;
}

const GENERIC_ARMOR_LABEL = /^(?:ARMOR(?:\s+\d+)?|HIP GUARD|PART)$/u;
const EXPLICIT_CLOTH_LABEL = /\b(?:SKIRT|HEM|CAPE|RIBBON|SASH|SLEEVE|PANTS)\b/u;

const SIDE_PREFIX_RE = /^(?:L|R|CTR)\s+/u;

function compactLabelWords(text: string): string {
  return text
    .replace(/\bCHEST ARMOR\b/gu, 'CH-ARM')
    .replace(/\bLEG ARMOR\b/gu, 'LG-ARM')
    .replace(/\bBRACER\b/gu, 'BRCR')
    .replace(/\bBK SKIRT\b/gu, 'BK-SKRT')
    .replace(/\bINNER HEM\b/gu, 'IN-HEM')
    .replace(/\bHORSE HEAD\b/gu, 'H-HEAD')
    .replace(/\bHIP GUARD\b/gu, 'HIP-GD')
    .replace(/\bFRONT HEM\b/gu, 'FR-HEM')
    .replace(/\bBACK HAIR\b/gu, 'BK-HR')
    .replace(/\bHAIR VEIL\b/gu, 'VEIL')
    .replace(/\bHEAD\/TOP\b/gu, 'HEAD')
    .replace(/\bSASH\/HEM\b/gu, 'SASH')
    .replace(/\bWAIST\/HEM\b/gu, 'WAIST')
    .replace(/\bSKIRT\/LEG\b/gu, 'SKRT')
    .replace(/\bSKIRT\b/gu, 'SKRT')
    .replace(/\bHIP\/HEM\b/gu, 'HIP-GD')
    .replace(/\bLEG\/HEM\b/gu, 'LEG')
    .replace(/\bARM\/ARMOR\b/gu, 'ARMOR')
    .replace(/\bARM\/SHLDR\b/gu, 'SHLDR')
    .replace(/\bSHOULDER\b/gu, 'SHLDR')
    .replace(/\bUP-ARM\b/gu, 'U-ARM')
    .replace(/\bFOREARM\b/gu, 'F-ARM')
    .replace(/\bFINGERS\b/gu, 'FNGR')
    .replace(/\bORNAMENT\b/gu, 'ORNMNT')
    .replace(/\bEARRING\b/gu, 'EAR');
}

function compactLabelWordsTight(text: string): string {
  return compactLabelWords(text)
    .replace(/\bBK-SKRT\b/gu, 'B-SKR')
    .replace(/\bCH-ARM\b/gu, 'CHA')
    .replace(/\bLG-ARM\b/gu, 'LGA')
    .replace(/\bFR-HEM\b/gu, 'FHM')
    .replace(/\bIN-HEM\b/gu, 'IHM')
    .replace(/\bBK-HR\b/gu, 'BHR')
    .replace(/\bHIP-GD\b/gu, 'HIP')
    .replace(/\bORNMNT\b/gu, 'ORN')
    .replace(/\bSLEEVE\b/gu, 'SLV')
    .replace(/\bARMOR\b/gu, 'AMR')
    .replace(/\bU-ARM\b/gu, 'UA')
    .replace(/\bF-ARM\b/gu, 'FA')
    .replace(/\bSHLDR\b/gu, 'SHL')
    .replace(/\bTHIGH\b/gu, 'THG')
    .replace(/\bRIBBON\b/gu, 'RBN')
    .replace(/\bSKRT\b/gu, 'SKR')
    .replace(/\bHELMET\b/gu, 'HLM')
    .replace(/\bCOLLAR\b/gu, 'CLR')
    .replace(/\bFNGR\b/gu, 'FNG')
    .replace(/\bBRCR\b/gu, 'BRC')
    .replace(/\bHAND\b/gu, 'HND')
    .replace(/\bFOOT\b/gu, 'FT')
    .replace(/\bSHIN\b/gu, 'SHN')
    .replace(/\bHEAD\b/gu, 'HD')
    .replace(/\bWAIST\b/gu, 'WST')
    .replace(/\bTORSO\b/gu, 'TRS')
    .replace(/\bPANTS\b/gu, 'PNT')
    .replace(/\bBEARD\b/gu, 'BRD')
    .replace(/\bLAPEL\b/gu, 'LPL')
    .replace(/\bCAPE\b/gu, 'CPE')
    .replace(/\bWING\b/gu, 'WNG')
    .replace(/\bBELT\b/gu, 'BLT')
    .replace(/\bHAIR\b/gu, 'HR')
    .replace(/\bFACE\b/gu, 'FC')
    .replace(/\bNECK\b/gu, 'NCK')
    .replace(/\bTAIL\b/gu, 'TL')
    .replace(/\bBOOT\b/gu, 'BT');
}

export function labelWithPrefix(base: string, prefix: string): string {
  const cleanPrefix = cleanLabelRaw(prefix);
  const cleanBase = cleanLabelRaw(base);
  if (!cleanPrefix) return cleanBase.length <= 12 ? cleanBase : compactLabelWords(cleanBase).slice(0, 12);
  const direct = `${cleanPrefix} ${cleanBase}`;
  if (direct.length <= 12) return direct;
  const shortPrefix = cleanPrefix === 'CTR' ? 'C' : cleanPrefix;
  const compact = `${shortPrefix} ${cleanBase}`;
  if (compact.length <= 12) return compact;
  const wordCompact = `${shortPrefix} ${compactLabelWords(cleanBase)}`;
  if (wordCompact.length <= 12) return wordCompact;
  const tightCompact = `${shortPrefix} ${compactLabelWordsTight(cleanBase)}`;
  if (tightCompact.length <= 12) return tightCompact;
  const maxCore = Math.max(1, 12 - shortPrefix.length - 1);
  return `${shortPrefix} ${compactLabelWordsTight(cleanBase).slice(0, maxCore).trimEnd()}`;
}

function labelWithSuffix(base: string, suffix: string): string {
  const cleanBase = cleanLabelRaw(base);
  const cleanSuffix = cleanLabelRaw(suffix);
  if (!cleanSuffix) return cleanBase.length <= 12 ? cleanBase : compactLabelWords(cleanBase).slice(0, 12);
  const direct = `${cleanBase} ${cleanSuffix}`;
  if (direct.length <= 12) return direct;
  const compactBase = cleanBase.replace(/^CTR\s+/u, 'C ');
  const compact = `${compactBase} ${cleanSuffix}`;
  if (compact.length <= 12) return compact;
  const wordCompact = `${compactLabelWords(compactBase)} ${cleanSuffix}`;
  if (wordCompact.length <= 12) return wordCompact;
  if (/^ALT\s+/u.test(compactBase) && /^\d+$/u.test(cleanSuffix)) {
    const altCore = compactBase.replace(/^ALT\s+/u, '').trim();
    const altSfx = `A${cleanSuffix}`;
    const altDirect = `${altCore} ${altSfx}`;
    if (altDirect.length <= 12) return altDirect;
    const altWord = `${compactLabelWords(altCore)} ${altSfx}`;
    if (altWord.length <= 12) return altWord;
    const altTight = `${compactLabelWordsTight(altCore)} ${altSfx}`;
    if (altTight.length <= 12) return altTight;
  }
  const tightCompact = `${compactLabelWordsTight(compactBase)} ${cleanSuffix}`;
  if (tightCompact.length <= 12) return tightCompact;
  const maxBase = Math.max(1, 12 - cleanSuffix.length - 1);
  return `${compactLabelWordsTight(compactBase).slice(0, maxBase).trimEnd()} ${cleanSuffix}`;
}

function uniqueCandidate(base: string, preferred: string, used: Set<string>): string {
  const clean = sanitizeLabel(preferred);
  if (clean && !used.has(clean)) {
    used.add(clean);
    return clean;
  }
  for (let i = 1; i <= 99; i += 1) {
    const next = labelWithSuffix(base, String(i));
    if (next && !used.has(next)) {
      used.add(next);
      return next;
    }
  }
  return clean || sanitizeLabel(base) || 'PART';
}

/**
 * Universal spatial disambiguation for duplicate character slot labels when pose `hints` are available:
 * - Preserves unique labels and explicit user-reviewed `custom.labels` untouched.
 * - Splits duplicate active slots across left/right (`maxNx - minNx >= 0.16`, stripping contradictory raw L/R prefixes),
 *   then across vertical position (`UP` / `LOW`), then compact numeric indices.
 * - Distinguishes non-idle alternate swap views (no pose hint) with compact `ALT` / `A1`..`An` suffixes, always `<= 12` ASCII chars.
 */
function disambiguateDuplicateLabels(
  labels: Map<string, string>,
  characterRegions: string[],
  hints: ReadonlyMap<string, AnatomicalHint>,
  reviewedLabels?: Readonly<Record<string, string>>,
  facing: 'right' | 'left' | null = null,
  hasCalibratedRig = false,
): void {
  const groups = new Map<string, string[]>();
  for (const regionName of characterRegions) {
    const label = labels.get(regionName);
    if (!label) continue;
    const list = groups.get(label);
    if (list) list.push(regionName);
    else groups.set(label, [regionName]);
  }
  const used = new Set<string>();
  for (const [label, regions] of groups) {
    if (regions.length < 2) {
      used.add(label);
      continue;
    }
    for (const regionName of regions) {
      // Only lock `reviewedLabels` when it is unique across the template; colliding identical labels must still be disambiguated!
      if (reviewedLabels?.[regionName] && regions.filter((r) => reviewedLabels[r] === reviewedLabels[regionName]).length === 1) {
        used.add(label);
      }
    }
  }

  const hasPoseHints = hints.size > 0;
  for (const [rawLabel, allRegions] of groups) {
    if (allRegions.length < 2) continue;
    const regions = allRegions.filter((regionName) => !(
      reviewedLabels?.[regionName]
      && allRegions.filter((r) => reviewedLabels[r] === reviewedLabels[regionName]).length === 1
    ));
    if (!regions.length) continue;
    if (regions.length === 1 && !used.has(rawLabel)) {
      used.add(rawLabel);
      continue;
    }

    if (!hasPoseHints) {
      regions.slice().sort().forEach((r, idx) => {
        labels.set(r, uniqueCandidate(rawLabel, labelWithSuffix(rawLabel, String(idx + 1)), used));
      });
      continue;
    }

    const active = regions.filter((regionName) => hints.has(regionName)).sort();
    const alts = regions.filter((regionName) => !hints.has(regionName)).sort();

    // 1. Disambiguate active idle slots by screen-space geometry.
    if (active.length === 1) {
      const regionName = active[0];
      labels.set(regionName, uniqueCandidate(rawLabel, rawLabel, used));
    } else if (active.length >= 2) {
      const xs = active.map((r) => hints.get(r)!.nx);
      const minNx = Math.min(...xs), maxNx = Math.max(...xs);
      const spanX = maxNx - minNx;
      const midX = (minNx + maxNx) / 2;
      const viewMatch = /^(BK|ALT)\s+/u.exec(rawLabel);
      const viewPrefix = viewMatch ? viewMatch[1] : '';
      const afterView = viewMatch ? rawLabel.slice(viewMatch[0].length).trim() : rawLabel;
      const stem = afterView.replace(SIDE_PREFIX_RE, '').trim() || afterView;
      const hasExplicitSide = /^(?:L|R)\s+/u.test(afterView);
      const isAnatomicalPairedLimb = /\b(?:HAND|FINGERS|FNGR|FOREARM|F-ARM|UP-ARM|U-ARM|THIGH|SHIN|FOOT|BOOT)\b/u.test(stem);
      const isSidedPairedPart = isAnatomicalPairedLimb || /\b(?:SLEEVE|SHLDR|SHOULDER|BRACER|BRCR|EARRING|EAR|LEG|ARMOR)\b/u.test(stem);
      const sideBuckets = new Map<string, string[]>();
      if (spanX >= 0.16 && !(isSidedPairedPart && hasExplicitSide && hasCalibratedRig)) {
        for (const r of active) {
          const nx = hints.get(r)!.nx;
          let prefix: string;
          if (isAnatomicalPairedLimb && facing === 'right') {
            if (active.length === 2) {
              prefix = nx <= midX ? 'R' : 'L';
            } else {
              prefix = nx < midX - 0.08 ? 'R' : nx > midX + 0.08 ? 'L' : 'CTR';
            }
          } else if (active.length === 2) {
            prefix = nx <= midX ? 'L' : 'R';
          } else {
            prefix = nx < midX - 0.08 ? 'L' : nx > midX + 0.08 ? 'R' : 'CTR';
          }
          const combinedPrefix = viewPrefix ? `${viewPrefix} ${prefix === 'CTR' ? 'C' : prefix}` : prefix;
          const sideLabel = labelWithPrefix(stem, combinedPrefix);
          const bucket = sideBuckets.get(sideLabel);
          if (bucket) bucket.push(r);
          else sideBuckets.set(sideLabel, [r]);
        }
      } else {
        sideBuckets.set(rawLabel, active.slice());
      }

      for (const [bucketLabel, bucket] of sideBuckets) {
        if (bucket.length === 1) {
          labels.set(bucket[0], uniqueCandidate(bucketLabel, bucketLabel, used));
          continue;
        }
        const sorted = bucket.slice().sort((a, b) => {
          const ha = hints.get(a)!, hb = hints.get(b)!;
          return (ha.ny - hb.ny) || (ha.nx - hb.nx) || (a < b ? -1 : a > b ? 1 : 0);
        });
        const minNy = hints.get(sorted[0])!.ny;
        const maxNy = hints.get(sorted[sorted.length - 1])!.ny;
        if (sorted.length === 2 && maxNy - minNy >= 0.08) {
          labels.set(sorted[0], uniqueCandidate(bucketLabel, labelWithSuffix(bucketLabel, 'UP'), used));
          labels.set(sorted[1], uniqueCandidate(bucketLabel, labelWithSuffix(bucketLabel, 'LOW'), used));
        } else {
          sorted.forEach((r, idx) => {
            labels.set(r, uniqueCandidate(bucketLabel, labelWithSuffix(bucketLabel, String(idx + 1)), used));
          });
        }
      }
    }

    // 2. Disambiguate non-idle alternate swap views (no active pose hint).
    const alreadyAlt = /^ALT\s+/u.test(rawLabel);
    if (alts.length === 1) {
      const preferred = alreadyAlt && !used.has(rawLabel)
        ? rawLabel
        : alreadyAlt
          ? labelWithSuffix(rawLabel, '1')
          : rawLabel.length + 4 <= 12
            ? `${rawLabel} ALT`
            : labelWithSuffix(rawLabel, 'A1');
      labels.set(alts[0], uniqueCandidate(rawLabel, preferred, used));
    } else if (alts.length >= 2) {
      alts.forEach((r, idx) => {
        const n = idx + 1;
        const preferred = alreadyAlt
          ? labelWithSuffix(rawLabel, String(n))
          : rawLabel.length + 5 + String(n).length <= 12
            ? `${rawLabel} ALT ${n}`
            : labelWithSuffix(rawLabel, `A${n}`);
        labels.set(r, uniqueCandidate(rawLabel, preferred, used));
      });
    }
  }
}

function replaceHandWithFingers(label: string): string {
  const m = /^(.*)\bHAND\b(.*)$/u.exec(label.trim());
  if (!m) return label;
  const prefix = m[1].trim();
  const suffix = m[2].trim();
  const nextBase = suffix ? `FINGERS ${suffix}` : 'FINGERS';
  return sanitizeSlotLabel(labelWithPrefix(nextBase, prefix));
}

/** Builds labels for every redrawn part of a template, promoting generic armor/opaque cloth-chain slots to side-aware cloth labels and disambiguating duplicate character labels spatially when pose hints are present. */
export function buildSlotLabels(
  template: StaticTemplate,
  parts: Array<{ regionName: string; lane: string }>,
  hints?: ReadonlyMap<string, AnatomicalHint>,
  clothChains?: ReadonlyMap<string, ClothChainInfo>,
  handTopology?: ReadonlyMap<string, { role: string }>,
  labelOverrides?: Readonly<Record<string, string>> | null,
): Map<string, string> {
  const labels = new Map<string, string>();
  const characterRegions: string[] = [];
  const mergedOverrides = (() => {
    if (!labelOverrides || !Object.keys(labelOverrides).length) return template.custom?.labels;
    const out: Record<string, string> = { ...(template.custom?.labels ?? {}) };
    for (const [k, v] of Object.entries(labelOverrides)) {
      const clean = sanitizeLabel(v);
      if (clean) out[k] = clean;
    }
    return out;
  })();
  const effectiveTemplate: StaticTemplate = mergedOverrides && mergedOverrides !== template.custom?.labels
    ? {
        ...template,
        custom: template.custom
          ? { ...template.custom, labels: mergedOverrides }
          : ({ labels: mergedOverrides } as StaticTemplate['custom']),
      }
    : template;
  const reviewedLabels = mergedOverrides;
  const templateId = templateIdOf(effectiveTemplate);
  // Fall back to pre-calibrated `rigProfile.partRoles[*].idleHint` when runtime `hints` were not passed (e.g. Composer prompt preview).
  let effectiveHints = hints;
  if ((!effectiveHints || effectiveHints.size === 0) && effectiveTemplate.custom?.rigProfile?.partRoles) {
    const derived = new Map<string, AnatomicalHint>();
    for (const part of parts) {
      if (part.lane !== 'character' && part.lane !== 'weapon') continue;
      const h = effectiveTemplate.custom.rigProfile.partRoles[part.regionName]?.idleHint;
      if (h?.active) derived.set(part.regionName, { nx: h.nx, ny: h.ny });
    }
    if (derived.size > 0) effectiveHints = derived;
  }

  const effectiveHintOf = (regionName: string) => hints?.get(regionName) ?? effectiveHints?.get(regionName);
  for (const part of parts) {
    if (part.lane !== 'character' && part.lane !== 'weapon') continue;
    let label = slotLabelOf(effectiveTemplate, part.regionName, part.lane === 'weapon' ? 'weapon' : 'character', effectiveHintOf(part.regionName));
    if (part.lane === 'character' && clothChains?.has(part.regionName) && !reviewedLabels?.[part.regionName]) {
      const base = part.regionName.split('/').at(-1) ?? part.regionName;
      const isGenericArmor = GENERIC_ARMOR_LABEL.test(label);
      const isOpaqueCloth = !EXPLICIT_CLOTH_LABEL.test(label)
        && !guessByName(base.toLowerCase())
        && !guessFromPartSlotNames(effectiveTemplate, part.regionName)
        && !TEMPLATE_LABEL_OVERRIDES[templateId]?.[part.regionName];
      if (isGenericArmor || isOpaqueCloth) {
        const chain = clothChains.get(part.regionName)!;
        label = chain.side === 'left' ? 'L SASH/HEM' : chain.side === 'right' ? 'R SASH/HEM' : 'SASH/HEM';
      }
    }
    if (
      part.lane === 'character'
      && handTopology?.get(part.regionName)?.role === 'dual_grip_front'
      && !reviewedLabels?.[part.regionName]
      && /\bHAND\b/u.test(label)
    ) {
      label = replaceHandWithFingers(label);
    }
    labels.set(part.regionName, label);
    if (part.lane === 'character') characterRegions.push(part.regionName);
  }

  if (characterRegions.length > 1) {
    disambiguateDuplicateLabels(
      labels,
      characterRegions,
      effectiveHints ?? new Map(),
      reviewedLabels,
      templateFacing(effectiveTemplate),
      Boolean(effectiveTemplate.custom?.rigProfile),
    );
  }
  return labels;
}

/** Returns true when `label` is a raw slice-ID or unmapped placeholder (`PH 35`, `PH FA4`, `KL12`, `YIDAI3`, `PART`, `COMPANION`, `EFFECT`) rather than an anatomical slot label. */
export function isGenericFallbackSlotLabel(label: string | null | undefined, regionName?: string): boolean {
  const clean = cleanLabelRaw(label ?? '');
  if (!clean) return true;
  if (clean === 'PART' || clean === 'COMPANION' || clean === 'EFFECT' || clean === 'MOUNT') return true;
  if (/^(?:PH|KL)\s*(?:FA)?\s*\d+$/u.test(clean)) return true;
  if (/^YIDAI\s*\d*$/u.test(clean)) return true;
  if (/^\d+[A-Z]+\d*$/u.test(clean)) return true;
  if (regionName) {
    const rawRegion = sanitizeLabel(regionName);
    if (rawRegion && clean === rawRegion) return true;
  }
  return false;
}

export interface BuildPhantomSubtreeSlotLabelsInput {
  doc: SkelDoc;
  template?: StaticTemplate | null;
  phantomRegions: readonly string[];
  phantomRootBone?: number | string;
  referenceAnimation?: string | null;
  referenceTimeSeconds?: number;
  labelOverrides?: ReadonlyMap<string, string> | Readonly<Record<string, string>> | null;
}

function readLabelOverrideEntry(
  overrides: BuildPhantomSubtreeSlotLabelsInput['labelOverrides'],
  regionName: string,
): string | undefined {
  if (!overrides) return undefined;
  if ('get' in overrides && typeof overrides.get === 'function') {
    return overrides.get(regionName);
  }
  return (overrides as Readonly<Record<string, string>>)[regionName];
}

function isBoneDescendantOrSelf(doc: SkelDoc, boneIdx: number, ancestorIdx: number): boolean {
  for (let cur = boneIdx, guard = 0; cur >= 0 && cur < doc.bones.length && guard <= doc.bones.length; cur = doc.bones[cur].parent, guard += 1) {
    if (cur === ancestorIdx) return true;
  }
  return false;
}

function boneDepthBelow(doc: SkelDoc, boneIdx: number, ancestorIdx: number): number {
  let depth = 0;
  for (let cur = boneIdx; cur >= 0 && cur < doc.bones.length && depth <= doc.bones.length; cur = doc.bones[cur].parent) {
    if (cur === ancestorIdx) return depth;
    depth += 1;
  }
  return depth;
}

const PHANTOM_LEXICAL_STRIP_RE = /(?:^|[_/\d-])(?:fa\d*|houfa|hair|piaodai|yidai|dai\d*|ribbon|sash|yixiu|xiu\d*|cape|pifeng)(?:$|[_/\d-])/iu;

/**
 * Infers crisp `<= 12`-char uppercase ASCII anatomical labels (`PH HEAD`, `PH TORSO`, `PH L HAND`, `PH R EAR`,
 * `PH HAIR 1`, `PH BK-HR 1`, `PH RIBBON 1`, `PH ALT HAND`, etc.) for every region of a `phantom_avatar` subtree
 * by combining lexical stem matching with Spine skeleton bone-chain kinematics & draw-order layering.
 */
export function buildPhantomSubtreeSlotLabels(input: BuildPhantomSubtreeSlotLabelsInput): Map<string, string> {
  const { doc, template, phantomRegions } = input;
  const out = new Map<string, string>();
  if (!phantomRegions.length) return out;

  const targetSet = new Set(phantomRegions);
  const refAnim = input.referenceAnimation
    ?? (doc.animations.some((a) => a.name === 'idle') ? 'idle' : doc.animations[0]?.name ?? '');
  const refTime = input.referenceTimeSeconds ?? 0;
  const hasAnim = Boolean(refAnim && doc.animations.some((a) => a.name === refAnim));
  const evalPose = hasAnim ? evaluateAnimationPose(doc, refAnim, refTime) : null;
  const worldBones = evalPose ? evalPose.bones : setupWorldTransforms(doc);

  const activeBySlot = new Map<number, string>();
  if (evalPose) {
    for (const s of evalPose.activeSlots) activeBySlot.set(s.slot, s.attachment);
  } else {
    doc.slots.forEach((sl, sIdx) => {
      const attName = refString(doc, sl.attachment);
      if (attName) activeBySlot.set(sIdx, attName);
    });
  }

  const partSizeByName = new Map<string, { w: number; h: number }>();
  for (const p of template?.runtimeSets?.[0]?.parts ?? []) {
    partSizeByName.set(p.regionName, { w: p.region.originalWidth, h: p.region.originalHeight });
  }

  type PhantomRegionTopo = {
    regionName: string;
    slots: number[];
    primarySlot: number;
    primaryBone: number;
    isRefActive: boolean;
    origW: number;
    origH: number;
    area: number;
    wx: number;
    wy: number;
    hasWorldPos: boolean;
  };

  const topoByRegion = new Map<string, PhantomRegionTopo>();
  for (const rName of phantomRegions) {
    const sz = partSizeByName.get(rName);
    const slots: number[] = [];
    let activeSlot = -1;
    let fallbackW = sz?.w ?? 0;
    let fallbackH = sz?.h ?? 0;
    let sx = 0;
    let sy = 0;
    let sc = 0;

    for (let skinIdx = 0; skinIdx < doc.skins.length; skinIdx += 1) {
      const skin = doc.skins[skinIdx];
      for (const gr of skin.slots) {
        const wanted = activeBySlot.get(gr.slot);
        for (const en of gr.entries) {
          if (en.attachment.type !== 'region' && en.attachment.type !== 'mesh' && en.attachment.type !== 'linkedmesh') continue;
          const reg = attachmentPath(doc, en.key, en.attachment);
          if (reg !== rName) continue;
          if (!slots.includes(gr.slot)) slots.push(gr.slot);
          const keyName = refString(doc, en.attachment.name) ?? refString(doc, en.key);
          const isSlotActive = Boolean(wanted && (keyName === wanted || reg === wanted));
          if (isSlotActive && activeSlot < 0) activeSlot = gr.slot;

          const sl = doc.slots[gr.slot];
          let att = en.attachment;
          if (att.type === 'linkedmesh') {
            const parentMesh = resolveLinkedMeshParent(doc, gr.slot, skinIdx, att);
            if (parentMesh) att = parentMesh.mesh;
          }
          if (att.type === 'mesh') {
            const pts = meshWorldPoints(att, sl?.bone ?? 0, worldBones, null);
            for (const [px, py] of pts) {
              sx += px;
              sy += py;
              sc += 1;
            }
          } else if (att.type === 'region') {
            if (!fallbackW && att.width > 0) fallbackW = att.width;
            if (!fallbackH && att.height > 0) fallbackH = att.height;
            const wb = worldBones[sl?.bone ?? 0];
            if (wb) {
              sx += wb.a * att.x + wb.b * att.y + wb.worldX;
              sy += wb.c * att.x + wb.d * att.y + wb.worldY;
              sc += 1;
            }
          }
        }
      }
    }

    slots.sort((a, b) => a - b);
    const primarySlot = activeSlot >= 0 ? activeSlot : (slots[0] ?? 0);
    const primaryBone = doc.slots[primarySlot]?.bone ?? 0;
    const wbFallback = worldBones[primaryBone];
    const origW = fallbackW || 96;
    const origH = fallbackH || 96;
    topoByRegion.set(rName, {
      regionName: rName,
      slots,
      primarySlot,
      primaryBone,
      isRefActive: activeSlot >= 0,
      origW,
      origH,
      area: origW * origH,
      wx: sc > 0 ? sx / sc : (wbFallback?.worldX ?? 0),
      wy: sc > 0 ? sy / sc : (wbFallback?.worldY ?? 0),
      hasWorldPos: sc > 0 || Boolean(wbFallback),
    });
  }

  // Resolve phantom subtree root bone
  let rootBoneIdx = 0;
  if (typeof input.phantomRootBone === 'number' && input.phantomRootBone >= 0 && input.phantomRootBone < doc.bones.length) {
    rootBoneIdx = input.phantomRootBone;
  } else if (typeof input.phantomRootBone === 'string' && input.phantomRootBone) {
    const found = doc.bones.findIndex((b) => b.name === input.phantomRootBone);
    if (found >= 0) rootBoneIdx = found;
  }
  if (rootBoneIdx <= 0) {
    const bonesUsed = [...topoByRegion.values()].map((t) => t.primaryBone).filter((b) => b > 0);
    if (bonesUsed.length > 0) {
      let lca = bonesUsed[0];
      for (const b of bonesUsed.slice(1)) {
        while (lca > 0 && !isBoneDescendantOrSelf(doc, b, lca)) {
          lca = doc.bones[lca]?.parent ?? 0;
        }
      }
      if (lca > 0) rootBoneIdx = lca;
    }
  }

  // 1. Identify Torso core attachment (largest non-strip attachment near the root of the phantom subtree)
  let torsoTopo: PhantomRegionTopo | null = null;
  for (const t of topoByRegion.values()) {
    if (!t.isRefActive || PHANTOM_LEXICAL_STRIP_RE.test(t.regionName)) continue;
    const depth = boneDepthBelow(doc, t.primaryBone, rootBoneIdx);
    if (depth <= 2 && (!torsoTopo || t.area > torsoTopo.area)) {
      torsoTopo = t;
    }
  }
  const torsoBone = torsoTopo?.primaryBone ?? rootBoneIdx;
  const torsoX = torsoTopo?.wx ?? (worldBones[torsoBone]?.worldX ?? 0);
  const torsoY = torsoTopo?.wy ?? (worldBones[torsoBone]?.worldY ?? 0);

  // 2. Identify Head hub bone & primary Head attachment
  const directActiveByBone = new Map<number, PhantomRegionTopo[]>();
  for (const t of topoByRegion.values()) {
    if (!t.isRefActive) continue;
    const list = directActiveByBone.get(t.primaryBone);
    if (list) list.push(t);
    else directActiveByBone.set(t.primaryBone, [t]);
  }
  let headBone = -1;
  let headTopo: PhantomRegionTopo | null = null;
  let bestHeadScore = -1;
  for (const [bIdx, directList] of directActiveByBone) {
    if (bIdx === torsoBone) continue;
    const nonStripDirect = directList.filter((t) => !PHANTOM_LEXICAL_STRIP_RE.test(t.regionName));
    if (!nonStripDirect.length) continue;
    const mainAtt = nonStripDirect.slice().sort((a, b) => b.area - a.area)[0];
    const bName = doc.bones[bIdx]?.name ?? '';
    const explicitHeadName = /(?:^|_)(?:kl_3|kl_tou|tou|head|lian|face)(?:$|_)/iu.test(mainAtt.regionName)
      || /(?:tou|head|lian|face)/iu.test(bName);
    if (!explicitHeadName && mainAtt.wy <= torsoY + 20) continue;
    if (!explicitHeadName && Math.abs(mainAtt.wx - torsoX) > 110) continue;
    let descendantCount = 0;
    for (const other of topoByRegion.values()) {
      if (other.regionName !== mainAtt.regionName && isBoneDescendantOrSelf(doc, other.primaryBone, bIdx)) {
        descendantCount += 1;
      }
    }
    const score = (explicitHeadName ? 1000 : 0) + descendantCount * 25 + Math.max(0, mainAtt.wy - torsoY) * 0.5;
    if (score > bestHeadScore) {
      bestHeadScore = score;
      headBone = bIdx;
      headTopo = mainAtt;
    }
  }

  // 3. Identify lateral multi-bone arm chains (`UP-ARM -> F-ARM -> HAND`) branching off torso/chest
  const facing = template ? templateFacing(template) : 'right';
  const sideFromDx = (dx: number): 'L' | 'R' => {
    if (facing === 'left') return dx < 0 ? 'L' : 'R';
    return dx >= 0 ? 'L' : 'R';
  };

  const baseRoleByRegion = new Map<string, string>();
  if (torsoTopo) baseRoleByRegion.set(torsoTopo.regionName, 'PH TORSO');
  if (headTopo) baseRoleByRegion.set(headTopo.regionName, 'PH HEAD');

  const handSlotSides = new Map<number, 'L' | 'R'>();
  const childBonesOf = new Map<number, number[]>();
  doc.bones.forEach((b, idx) => {
    if (idx <= 0 || b.parent < 0) return;
    const list = childBonesOf.get(b.parent);
    if (list) list.push(idx);
    else childBonesOf.set(b.parent, [idx]);
  });

  const isHeadLineageBone = (bIdx: number) =>
    headBone >= 0 && (isBoneDescendantOrSelf(doc, bIdx, headBone) || isBoneDescendantOrSelf(doc, headBone, bIdx));

  // Candidate shoulder roots: direct children of `torsoBone` or of a chest child of `torsoBone` (not on head lineage)
  const chestCandidates = [torsoBone, ...(childBonesOf.get(torsoBone) ?? []).filter((b) => isBoneDescendantOrSelf(doc, headBone >= 0 ? headBone : -1, b))];
  const visitedArmBones = new Set<number>();
  for (const hub of chestCandidates) {
    for (const startBone of childBonesOf.get(hub) ?? []) {
      if (visitedArmBones.has(startBone) || isHeadLineageBone(startBone)) continue;
      // Walk linear/primary attachment-bearing chain of length 2..3
      const chain: Array<{ bone: number; topo: PhantomRegionTopo }> = [];
      let curBone: number | undefined = startBone;
      while (curBone !== undefined && chain.length < 4 && !isHeadLineageBone(curBone)) {
        const direct = (directActiveByBone.get(curBone) ?? [])
          .filter((t) => !baseRoleByRegion.has(t.regionName) && !PHANTOM_LEXICAL_STRIP_RE.test(t.regionName))
          .sort((a, b) => b.area - a.area)[0];
        if (direct) chain.push({ bone: curBone, topo: direct });
        const nextChildren: number[] = (childBonesOf.get(curBone) ?? []).filter((c: number) => !isHeadLineageBone(c));
        if (nextChildren.length !== 1) break;
        curBone = nextChildren[0];
      }
      if (chain.length < 2) continue;
      const firstDx = Math.abs(chain[0].topo.wx - torsoX);
      const lastTopo = chain[chain.length - 1].topo;
      const lastDx = Math.abs(lastTopo.wx - torsoX);
      if (lastDx < 45 || lastDx <= firstDx) continue;
      for (const item of chain) visitedArmBones.add(item.bone);
      const side = sideFromDx(lastTopo.wx - torsoX);
      if (chain.length >= 3) {
        baseRoleByRegion.set(chain[0].topo.regionName, `PH ${side} UP-ARM`);
        for (let i = 1; i < chain.length - 1; i += 1) {
          baseRoleByRegion.set(chain[i].topo.regionName, `PH ${side} F-ARM`);
        }
        baseRoleByRegion.set(lastTopo.regionName, `PH ${side} HAND`);
      } else {
        baseRoleByRegion.set(chain[0].topo.regionName, `PH ${side} UP-ARM`);
        baseRoleByRegion.set(lastTopo.regionName, `PH ${side} HAND`);
      }
      for (const sl of lastTopo.slots) handSlotSides.set(sl, side);
    }
  }

  // Switch-frame attachments mounted on hand slots (e.g. `kl_81` mounted on both L & R hand slots!)
  for (const t of topoByRegion.values()) {
    if (baseRoleByRegion.has(t.regionName) || t.isRefActive) continue;
    const sides = new Set<'L' | 'R'>();
    for (const sl of t.slots) {
      const s = handSlotSides.get(sl);
      if (s) sides.add(s);
    }
    if (sides.size >= 2) {
      baseRoleByRegion.set(t.regionName, 'PH ALT HAND');
    } else if (sides.size === 1) {
      const side = [...sides][0];
      baseRoleByRegion.set(t.regionName, `PH ${side} HAND A1`);
    }
  }

  const headSlotDrawIdx = headTopo?.primarySlot ?? -1;
  const headWx = headTopo?.wx ?? torsoX;
  const headWy = headTopo?.wy ?? (torsoY + 100);

  // 4. Lexical & head-subtree classification for all remaining phantom regions
  for (const rName of phantomRegions) {
    if (!targetSet.has(rName)) continue;
    const explicit = readLabelOverrideEntry(input.labelOverrides, rName) ?? template?.custom?.labels?.[rName];
    if (explicit) {
      const cleanExp = sanitizeLabel(explicit);
      if (cleanExp) {
        out.set(rName, cleanExp);
        continue;
      }
    }
    if (baseRoleByRegion.has(rName)) continue;

    const t = topoByRegion.get(rName)!;
    const lowerBase = (rName.split('/').at(-1) ?? rName).toLowerCase();
    const strippedPhantomPrefix = lowerBase.replace(/^(?:kl|ph)_+/u, '');
    const lexGuessed = (!/^\d+$/u.test(strippedPhantomPrefix) ? guessByName(strippedPhantomPrefix) : null)
      ?? guessByName(lowerBase);

    if (lexGuessed) {
      // Strip raw slice trailing digits (`HAIR 10` -> `HAIR`, `R SLEEVE 22` -> `R SLEEVE`) so sequential numbering stays clean & <= 12 chars
      let core = lexGuessed.replace(/\s+\d+$/u, '').trim();
      if (core === 'BACK HAIR' || (core === 'HAIR' && headSlotDrawIdx >= 0 && t.primarySlot < headSlotDrawIdx)) {
        core = 'BK-HR';
      }
      baseRoleByRegion.set(rName, labelWithPrefix(core, 'PH'));
      continue;
    }

    if (headBone >= 0 && isBoneDescendantOrSelf(doc, t.primaryBone, headBone)) {
      const maxDim = Math.max(t.origW, t.origH);
      if (maxDim <= 56 && t.wy < headWy - 8 && Math.abs(t.wx - headWx) >= 6) {
        const earSide = sideFromDx(t.wx - headWx);
        baseRoleByRegion.set(rName, `PH ${earSide} EAR`);
      } else if (headSlotDrawIdx >= 0 && t.primarySlot > headSlotDrawIdx) {
        baseRoleByRegion.set(rName, 'PH HAIR');
      } else {
        baseRoleByRegion.set(rName, 'PH BK-HR');
      }
      continue;
    }

    if (!t.isRefActive) {
      baseRoleByRegion.set(rName, 'PH ALT PART');
    } else if (t.wy >= torsoY + 35) {
      const side = Math.abs(t.wx - torsoX) >= 24 ? `${sideFromDx(t.wx - torsoX)} ` : '';
      baseRoleByRegion.set(rName, labelWithPrefix(`${side}SHLDR`, 'PH'));
    } else if (t.wy <= torsoY - 60) {
      baseRoleByRegion.set(rName, 'PH SKIRT');
    } else {
      baseRoleByRegion.set(rName, 'PH ARMOR');
    }
  }

  // 5. Disambiguate colliding base roles deterministically within <= 12 ASCII chars
  const used = new Set<string>(out.values());
  const groups = new Map<string, string[]>();
  for (const rName of phantomRegions) {
    if (out.has(rName)) continue;
    const base = sanitizeLabel(baseRoleByRegion.get(rName) ?? 'PH PART') || 'PH PART';
    const list = groups.get(base);
    if (list) list.push(rName);
    else groups.set(base, [rName]);
  }

  const naturalCompare = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
  for (const [base, members] of groups) {
    const sorted = members.slice().sort(naturalCompare);
    if (sorted.length === 1 && !used.has(base)) {
      used.add(base);
      out.set(sorted[0], base);
      continue;
    }
    sorted.forEach((rName, idx) => {
      out.set(rName, uniqueCandidate(base, labelWithSuffix(base, String(idx + 1)), used));
    });
  }

  return out;
}

export interface CompanionSlotLabelTarget {
  assetId: string;
  kind: 'phantom_avatar' | 'mount' | 'pet_bird' | 'floating_construct' | 'pure_creature';
  activeRegions: readonly string[];
  subtreeRootBone?: number;
  activation?: {
    referenceFrame?: {
      sampleTime?: {
        animation: string;
        effectiveTimeSeconds?: number;
        sourceTimeSeconds?: number;
      };
    };
  };
}

function guessNonPhantomCompanionCore(doc: SkelDoc, regionName: string, kind: CompanionSlotLabelTarget['kind']): string {
  const lower = (regionName.split('/').at(-1) ?? regionName).toLowerCase();
  let slotHint = '';
  for (const skin of doc.skins) {
    for (const gr of skin.slots) {
      for (const en of gr.entries) {
        const att = en.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        if (attachmentPath(doc, en.key, att) === regionName) {
          slotHint = (doc.slots[gr.slot]?.name ?? '').toLowerCase();
          break;
        }
      }
      if (slotHint) break;
    }
    if (slotHint) break;
  }
  const combined = `${lower}_${slotHint}`;
  const prefix = kind === 'mount' ? 'MNT ' : kind === 'pet_bird' ? 'PET ' : '';
  if (/toujia|mianjia|mask|armor/u.test(combined)) return labelWithPrefix('ARMOR', prefix.trim());
  if (/tou|head|jizui|erduo|toushi/u.test(combined)) return kind === 'mount' ? 'H-HEAD' : labelWithPrefix('HEAD', prefix.trim());
  if (/chibang|chi[yz1-9_-]|wing/u.test(combined)) return labelWithPrefix('WING', prefix.trim());
  if (/weilin|weiba|anwei|wei|tail/u.test(combined)) return labelWithPrefix('TAIL', prefix.trim());
  if (/anbu|maan|_an\d*$/u.test(combined)) return 'SADDLE';
  if (/jiangsheng|sheng\d*_m/u.test(combined)) return 'REINS';
  if (/mao/u.test(combined)) return 'MANE';
  if (/daizi|piaodai|sui_m|mashi/u.test(combined)) return labelWithPrefix('ORNMNT', prefix.trim());
  if (/xiongjia/u.test(combined)) return labelWithPrefix('CH-ARM', prefix.trim());
  if (/ti\d*$|zhua/u.test(combined) && !/shenti/u.test(combined)) return kind === 'pet_bird' ? 'PET FOOT' : 'HOOF';
  if (/datui|xiaotui|dt[yz]|xt[yz]|tui|jiao|shou_m|dabi_m/u.test(combined)) return labelWithPrefix('LEG', prefix.trim());
  if (/shenti|xiong|bozi|_st\d*|bu_m/u.test(combined)) return labelWithPrefix('BODY', prefix.trim());
  return labelWithPrefix('PART', prefix.trim());
}

/** Builds human- and AI-readable `<= 12`-char uppercase ASCII labels across all active companion / phantom entities on `(template, doc)`. */
export function buildCompanionSlotLabels(
  template: StaticTemplate,
  doc: SkelDoc,
  companions: readonly CompanionSlotLabelTarget[],
  labelOverrides?: Readonly<Record<string, string>> | null,
): Map<string, string> {
  const out = new Map<string, string>();
  const naturalCompare = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

  for (const comp of companions) {
    if (!comp.activeRegions.length) continue;
    const refSample = comp.activation?.referenceFrame?.sampleTime;
    const refAnim = refSample?.animation;
    const refTime = refSample?.effectiveTimeSeconds ?? refSample?.sourceTimeSeconds ?? 0;

    if (comp.kind === 'phantom_avatar') {
      const phLabels = buildPhantomSubtreeSlotLabels({
        doc,
        template,
        phantomRegions: comp.activeRegions,
        phantomRootBone: comp.subtreeRootBone,
        referenceAnimation: refAnim,
        referenceTimeSeconds: refTime,
        labelOverrides,
      });
      for (const [k, v] of phLabels) out.set(k, v);
      continue;
    }

    const used = new Set<string>(out.values());
    const groups = new Map<string, string[]>();
    for (const rName of comp.activeRegions) {
      const explicit = labelOverrides?.[rName] ?? template.custom?.labels?.[rName];
      if (explicit) {
        const cleanExp = sanitizeLabel(explicit);
        if (cleanExp) {
          out.set(rName, cleanExp);
          used.add(cleanExp);
          continue;
        }
      }
      const core = sanitizeLabel(guessNonPhantomCompanionCore(doc, rName, comp.kind)) || 'PART';
      const list = groups.get(core);
      if (list) list.push(rName);
      else groups.set(core, [rName]);
    }
    for (const [base, members] of groups) {
      const sorted = members.slice().sort(naturalCompare);
      if (sorted.length === 1 && !used.has(base)) {
        used.add(base);
        out.set(sorted[0], base);
        continue;
      }
      sorted.forEach((rName, idx) => {
        out.set(rName, uniqueCandidate(base, labelWithSuffix(base, String(idx + 1)), used));
      });
    }
  }

  return out;
}

/** Translates an uppercase anatomical slot label (e.g. `L SASH/HEM`, `PH L HAND`, `HEAD`) into concise Chinese for UI comparison and tooltips. */
export function chineseSlotLabelOf(label: string): string {
  const clean = cleanLabelRaw(label);
  if (!clean) return '部件';
  let rest = clean;
  let entityPrefix = '';
  if (/^PH(?:\s+|$)/u.test(rest)) {
    entityPrefix = '法相';
    rest = rest.slice(2).trim();
  } else if (/^MNT(?:\s+|$)/u.test(rest)) {
    entityPrefix = '坐骑';
    rest = rest.slice(3).trim();
  } else if (/^PET(?:\s+|$)/u.test(rest)) {
    entityPrefix = '灵禽';
    rest = rest.slice(3).trim();
  }

  // Gracefully translate historical / raw slice-ID fallbacks (`PH 35`, `PH FA4`, `KL12`, `KL FA6`, `YIDAI3`)
  if (entityPrefix === '法相') {
    if (!rest) return '法相部件';
    if (/^\d+$/u.test(rest)) return `法相部件 ${rest}`;
    const faMatch = /^FA\s*(\d+)$/u.exec(rest);
    if (faMatch) return `法相头发 ${faMatch[1]}`;
  }
  const rawKlFa = /^KL\s*FA\s*(\d+)$/u.exec(rest);
  if (rawKlFa) return `法相头发 ${rawKlFa[1]}`;
  const rawKl = /^KL\s*(\d+)$/u.exec(rest);
  if (rawKl) return `法相部件 ${rawKl[1]}`;
  const rawYidai = /^YIDAI\s*(\d*)$/u.exec(rest);
  if (rawYidai) return `${entityPrefix}飘带${rawYidai[1] ? ` ${rawYidai[1]}` : ''}`;

  let prefix = '';
  if (rest.startsWith('BK ')) {
    prefix += '背面';
    rest = rest.slice(3).trim();
  } else if (rest.startsWith('SIDE ')) {
    prefix += '侧面';
    rest = rest.slice(5).trim();
  } else if (rest.startsWith('ALT ')) {
    prefix += '备用';
    rest = rest.slice(4).trim();
  }
  if (rest.startsWith('L ')) {
    prefix += '左';
    rest = rest.slice(2).trim();
  } else if (rest.startsWith('R ')) {
    prefix += '右';
    rest = rest.slice(2).trim();
  } else if (rest.startsWith('CTR ') || rest.startsWith('C ')) {
    prefix += '中';
    rest = rest.replace(/^(?:CTR|C)\s+/u, '').trim();
  }
  if (rest.startsWith('BK ') && !prefix.includes('背面')) {
    prefix += '背面';
    rest = rest.slice(3).trim();
  } else if (rest.startsWith('SIDE ') && !prefix.includes('侧面')) {
    prefix += '侧面';
    rest = rest.slice(5).trim();
  } else if (rest.startsWith('ALT ') && !prefix.includes('备用')) {
    prefix += '备用';
    rest = rest.slice(4).trim();
  }

  let suffix = '';
  const tailMatch = /\s+(ALT(?:\s+\d+)?|A\d+|UP|LOW|\d+(?:\s+\d+)*)$/u.exec(rest);
  if (tailMatch) {
    const token = tailMatch[1];
    rest = rest.slice(0, tailMatch.index).trim();
    if (token === 'UP') suffix = '（上）';
    else if (token === 'LOW') suffix = '（下）';
    else if (token.startsWith('ALT') || token.startsWith('A')) {
      const n = /\d+/u.exec(token)?.[0];
      suffix = n ? `（备用${n}）` : '（备用）';
    } else {
      suffix = ` ${token.replace(/\s+/gu, '-')}`;
    }
  }

  const coreMap: Record<string, string> = {
    HEAD: '头部',
    HD: '头部',
    'HEAD/TOP': '头部/上端',
    HAIR: '头发',
    HR: '头发',
    'BACK HAIR': '后发',
    'BK-HAIR': '后发',
    'BK-HR': '后发',
    BHR: '后发',
    'HAIR VEIL': '发纱',
    VEIL: '发纱',
    HELMET: '头盔/冠',
    HLM: '头盔/冠',
    FACE: '面部',
    FC: '面部',
    EARRING: '耳饰',
    EAR: '耳饰',
    BEARD: '胡须',
    BRD: '胡须',
    COLLAR: '领口',
    CLR: '领口',
    LAPEL: '衣襟',
    LPL: '衣襟',
    OVERLAY: '外搭衣片',
    OVRLY: '外搭衣片',
    TORSO: '躯干',
    TRS: '躯干',
    ARMOR: '护甲',
    AMR: '护甲',
    'CHEST ARMOR': '胸甲',
    'CH-ARM': '胸甲',
    CHA: '胸甲',
    'LEG ARMOR': '腿甲',
    'LG-ARM': '腿甲',
    LGA: '腿甲',
    BRACER: '护腕',
    BRCR: '护腕',
    BRC: '护腕',
    'ARM/ARMOR': '手臂/护甲',
    SHLDR: '肩部',
    SHL: '肩部',
    SHOULDER: '肩部',
    'ARM/SHLDR': '手臂/肩部',
    CAPE: '披风',
    CPE: '披风',
    WING: '羽翼',
    WNG: '羽翼',
    BELT: '腰带',
    BLT: '腰带',
    WAIST: '腰胯',
    WST: '腰胯',
    'WAIST/HEM': '腰部/下摆',
    'HIP GUARD': '腰甲/胯饰',
    'HIP-GD': '腰甲/胯饰',
    HIP: '腰甲/胯饰',
    'HIP/HEM': '胯部/下摆',
    'FRONT HEM': '前下摆',
    'FR-HEM': '前下摆',
    FHM: '前下摆',
    'INNER HEM': '内下摆',
    'IN-HEM': '内下摆',
    IHM: '内下摆',
    'BK SKIRT': '后裙摆',
    'BK-SKRT': '后裙摆',
    'B-SKR': '后裙摆',
    'SASH/HEM': '飘带/下摆',
    'LEG/HEM': '腿部/下摆',
    SKIRT: '裙摆',
    SKRT: '裙摆',
    SKR: '裙摆',
    'SKIRT/LEG': '裙摆/腿部',
    PANTS: '裤装',
    PNT: '裤装',
    RIBBON: '飘带',
    RBN: '飘带',
    SASH: '绶带/飘带',
    TAIL: '尾部',
    TL: '尾部',
    ORNAMENT: '配饰',
    ORNMNT: '配饰',
    ORN: '配饰',
    TOP: '上端饰件',
    NECK: '颈部',
    NCK: '颈部',
    'UP-ARM': '大臂',
    'U-ARM': '大臂',
    UA: '大臂',
    FOREARM: '小臂',
    'F-ARM': '小臂',
    FA: '小臂',
    SLEEVE: '衣袖',
    SLV: '衣袖',
    HAND: '手部',
    HND: '手部',
    FINGERS: '手指',
    FNGR: '手指',
    FNG: '手指',
    PALM: '手掌',
    THIGH: '大腿',
    THG: '大腿',
    SHIN: '小腿',
    SHN: '小腿',
    LEG: '腿部',
    FOOT: '脚/鞋',
    FT: '脚/鞋',
    BOOT: '靴/鞋',
    BT: '靴/鞋',
    SADDLE: '马鞍',
    MANE: '鬃毛',
    REINS: '缰绳',
    'F-LEG': '前腿',
    'H-LEG': '后腿',
    HOOF: '蹄',
    'HORSE HEAD': '马头',
    'H-HEAD': '马头',
    BODY: '躯身',
    CLOAK: '斗篷',
    CROWN: '头冠',
    MASK: '面具',
    SCARF: '围巾',
    HEM: '下摆',
    GLOVE: '手套',
    SHIELD: '盾牌',
    BOW: '弓',
    SPEAR: '长枪',
    SWORD: '刀剑',
    STAFF: '法杖',
    FAN: '扇子',
    EFFECT: '特效',
    MOUNT: '坐骑',
    COMPANION: '副主体部件',
    SHADOW: '阴影',
    UNUSED: '未启用',
    WEAPON: '武器',
    PART: '部件',
  };
  const core = coreMap[rest] ?? rest;
  return `${entityPrefix}${prefix}${core}${suffix}`;
}

/** Resolves a user-entered Chinese or English part label (e.g. `披风`, `法相左手`, `右衣领`, `CAPE`, `PH L HAND`) into a valid <=12-char uppercase ASCII slot label. */
export function resolveSlotLabelInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const directAscii = sanitizeSlotLabel(trimmed);
  if (directAscii && !/[\u4e00-\u9fff]/u.test(trimmed)) return directAscii;

  let rest = trimmed.replace(/[（）()·\s]+/gu, '');
  let entityPrefix = '';
  if (/^(?:魔神法相|守护法相|法相|魔神|魂体)/u.test(rest)) {
    entityPrefix = 'PH';
    rest = rest.replace(/^(?:魔神法相|守护法相|法相|魔神|魂体)/u, '');
    if (!rest) return 'PH PART';
  } else if (/^坐骑(?=.)/u.test(rest)) {
    entityPrefix = 'MNT';
    rest = rest.slice(2);
  } else if (/^(?:灵禽|灵兽)(?=.)/u.test(rest)) {
    entityPrefix = 'PET';
    rest = rest.slice(2);
  }

  let prefix = '';
  if (/^(?:背面|后侧|背部)/u.test(rest) && !/^后(?:发|裙摆)/u.test(rest)) {
    prefix += 'BK ';
    rest = rest.replace(/^(?:背面|后侧|背部)/u, '');
  } else if (/^(?:侧面|侧脸|侧向)/u.test(rest)) {
    prefix += 'SIDE ';
    rest = rest.replace(/^(?:侧面|侧脸|侧向)/u, '');
  } else if (/^(?:备用|替换|切换)/u.test(rest)) {
    prefix += 'ALT ';
    rest = rest.replace(/^(?:备用|替换|切换)/u, '');
  }
  if (/^左/u.test(rest)) {
    prefix += 'L ';
    rest = rest.slice(1);
  } else if (/^右/u.test(rest)) {
    prefix += 'R ';
    rest = rest.slice(1);
  } else if (/^中/u.test(rest) && rest.length > 1) {
    prefix += 'C ';
    rest = rest.slice(1);
  }
  let suffix = '';
  const numMatch = /(\d+)$/u.exec(rest);
  if (numMatch) {
    suffix = ` ${numMatch[1]}`;
    rest = rest.slice(0, numMatch.index);
  } else if (/上$/u.test(rest) && rest.length > 1) {
    suffix = ' UP';
    rest = rest.slice(0, -1);
  } else if (/下$/u.test(rest) && rest.length > 1 && !/下摆$/u.test(rest)) {
    suffix = ' LOW';
    rest = rest.slice(0, -1);
  }

  const zhToAscii: Array<[RegExp, string]> = [
    [/^(?:头部|头|脑袋|脸头)$/u, 'HEAD'],
    [/^(?:马头)$/u, 'H-HEAD'],
    [/^(?:后发|长后发|马尾|发辫)$/u, 'BACK HAIR'],
    [/^(?:发纱|头纱)$/u, 'HAIR VEIL'],
    [/^(?:头发|前发|刘海|发束|发型)$/u, 'HAIR'],
    [/^(?:头盔|头冠|发冠|帽子|冠冕|冠)$/u, 'HELMET'],
    [/^(?:面部|脸部|脸|表情|五官)$/u, 'FACE'],
    [/^(?:耳饰|耳环|耳坠)$/u, 'EARRING'],
    [/^(?:胡须|胡子)$/u, 'BEARD'],
    [/^(?:领口|衣领|毛领|围巾)$/u, 'COLLAR'],
    [/^(?:衣襟|前襟)$/u, 'LAPEL'],
    [/^(?:胸甲|护胸)$/u, 'CHEST ARMOR'],
    [/^(?:腿甲|护腿)$/u, 'LEG ARMOR'],
    [/^(?:腰甲|胯甲|胯饰|腰甲胯饰)$/u, 'HIP GUARD'],
    [/^(?:护甲|铠甲|甲片|甲)$/u, 'ARMOR'],
    [/^(?:肩部|肩甲|护肩|肩膀)$/u, 'SHLDR'],
    [/^(?:披风|斗篷|披肩)$/u, 'CAPE'],
    [/^(?:羽翼|翅膀|翼)$/u, 'WING'],
    [/^(?:尾部|尾巴)$/u, 'TAIL'],
    [/^(?:腰带|腰封|皮带)$/u, 'BELT'],
    [/^(?:腰胯|腰部)$/u, 'WAIST'],
    [/^(?:前下摆|前摆|裆布|前挡)$/u, 'FRONT HEM'],
    [/^(?:内下摆|内摆)$/u, 'INNER HEM'],
    [/^(?:后裙摆|后摆)$/u, 'BK SKIRT'],
    [/^(?:裙摆|衣摆|下摆|裙子|裙)$/u, 'SKIRT'],
    [/^(?:裤装|裤子|裤腿)$/u, 'PANTS'],
    [/^(?:飘带|绶带|衣带|丝带|发带)$/u, 'RIBBON'],
    [/^(?:躯干|上身|身体|躯身|衣服|主衣身|胸腹)$/u, 'TORSO'],
    [/^(?:大臂|上臂)$/u, 'UP-ARM'],
    [/^(?:小臂|前臂)$/u, 'FOREARM'],
    [/^(?:护腕|腕甲)$/u, 'BRACER'],
    [/^(?:衣袖|袖子|广袖|垂袖)$/u, 'SLEEVE'],
    [/^(?:手指)$/u, 'FINGERS'],
    [/^(?:手部|手掌|手|手套)$/u, 'HAND'],
    [/^(?:大腿)$/u, 'THIGH'],
    [/^(?:小腿)$/u, 'SHIN'],
    [/^(?:腿部|腿)$/u, 'LEG'],
    [/^(?:马鞍|鞍具)$/u, 'SADDLE'],
    [/^(?:鬃毛|马鬃)$/u, 'MANE'],
    [/^(?:缰绳)$/u, 'REINS'],
    [/^(?:蹄|马蹄)$/u, 'HOOF'],
    [/^(?:靴子|靴)$/u, 'BOOT'],
    [/^(?:脚鞋|脚|鞋子|鞋|爪)$/u, 'FOOT'],
    [/^(?:配饰|挂饰|饰品|挂件)$/u, 'ORNAMENT'],
    [/^(?:武器|兵器|法器)$/u, 'WEAPON'],
    [/^(?:部件)$/u, 'PART'],
  ];
  for (const [re, code] of zhToAscii) {
    if (re.test(rest)) {
      const withSide = prefix ? labelWithPrefix(code, prefix.trim()) : code;
      const withEntity = entityPrefix ? labelWithPrefix(withSide, entityPrefix) : withSide;
      return sanitizeSlotLabel(suffix ? labelWithSuffix(withEntity, suffix.trim()) : withEntity);
    }
  }
  return directAscii;
}

/** Draws `label` centered strictly inside `[slot.x, slot.y - labelBand, slot.width, labelBand - LABEL_GAP_PX]`. */
export function drawSlotLabel(sheet: RgbaImage, slot: SheetSlot, label: string, backgroundHex: string, labelBand = LABEL_BAND_PX): void {
  const clean = sanitizeLabel(label);
  if (!clean || labelBand < 10) return;
  const bg = parseHexColor(backgroundHex);
  const luma = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2];
  // High-contrast dark ink on bright backgrounds, light ink on dark backgrounds.
  const ink: [number, number, number, number] = luma >= 120 ? [20, 24, 30, 255] : [245, 247, 250, 255];
  const pill: [number, number, number, number] = luma >= 120 ? [255, 255, 255, 224] : [18, 22, 28, 224];
  const maxWidth = Math.max(20, slot.width + 24);
  const maxHeight = labelBand - LABEL_GAP_PX - 2;
  const scale = maxHeight >= 16 && clean.length * 12 <= maxWidth ? 2 : 1;
  const stepX = 6 * scale;
  const textH = 7 * scale;
  // Never clip off left/right canvas edges or encroach on `slot.y`.
  const maxChars = Math.max(1, Math.floor((Math.min(sheet.width - 8, maxWidth) + scale) / stepX));
  const shown = clean.length > maxChars ? clean.slice(0, maxChars) : clean;
  const actualW = shown.length * stepX - scale;
  const left = Math.max(4, Math.min(sheet.width - actualW - 4, Math.round(slot.x + (slot.width - actualW) / 2)));
  const top = Math.max(2, slot.y - LABEL_GAP_PX - textH - 1);
  // Subtle rounded pill behind the bitmap letters makes them effortless for image models and humans to read.
  const px0 = Math.max(0, left - 3), px1 = Math.min(sheet.width - 1, left + actualW + 2);
  const py0 = Math.max(0, top - 2), py1 = Math.min(slot.y - LABEL_GAP_PX + 1, top + textH + 1);
  if (py1 < slot.y - 2) {
    const srcA = pill[3] / 255;
    for (let y = py0; y <= py1; y += 1) for (let x = px0; x <= px1; x += 1) {
      const idx = (y * sheet.width + x) * 4;
      const dstA = sheet.rgba[idx + 3] / 255;
      const outA = srcA + dstA * (1 - srcA);
      if (outA <= 0) continue;
      for (let c = 0; c < 3; c += 1) {
        sheet.rgba[idx + c] = Math.round((pill[c] * srcA + sheet.rgba[idx + c] * dstA * (1 - srcA)) / outA);
      }
      sheet.rgba[idx + 3] = Math.round(outA * 255);
    }
  }
  for (let i = 0; i < shown.length; i += 1) {
    const glyph = FONT_5X7[shown[i]] ?? FONT_5X7[' '];
    const gx = left + i * stepX;
    for (let row = 0; row < 7; row += 1) for (let col = 0; col < 5; col += 1) {
      if (glyph[row][col] !== '1') continue;
      for (let sy = 0; sy < scale; sy += 1) for (let sx = 0; sx < scale; sx += 1) {
        const x = gx + col * scale + sx, y = top + row * scale + sy;
        if (x < 0 || y < 0 || x >= sheet.width || y >= slot.y - 2) continue;
        sheet.rgba.set(ink, (y * sheet.width + x) * 4);
      }
    }
  }
}
