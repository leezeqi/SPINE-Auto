// Short uppercase ASCII anatomical labels for free-shape parts sheets, rendered with a tiny pure-TS 5×7
// bitmap font so Node smoke tests and browsers produce identical sheets with zero font/DOM dependencies.
import type { StaticTemplate, TemplatePartKind } from '../../template-index/staticTemplateContracts.ts';
import { isHead, templateFacing, templateIdOf, type TemplateRules } from './bodyParts.ts';
import type { ClothChainInfo } from './clothChains.ts';
import type { RgbaImage, SheetSlot } from './contracts.ts';
import { parseHexColor } from './image.ts';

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
    jianjia1: 'HIP GUARD',
    jianjia2: 'R SHOULDER',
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
    z_jiao1: 'L LEG',
    z_jiao2: 'R LEG',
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
    '00z_51': 'L SHIN',
    '00z_52': 'R SHIN',
    '00z_53': 'R SHIN',
    '00z_54': 'L SKIRT',
    '00z_55': 'R SKIRT',
    '00z_56': 'BACK HAIR',
    '00z_581': 'ORNAMENT 1',
    '00z_59': 'ORNAMENT 2',
  },
  '6013孙尚香': {
    bu1: 'SKIRT',
    xiabizhedang: 'HAND',
  },
  '6018董卓': {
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
    '00z_23': 'R SLEEVE',
    '00z_24': 'R HAND',
    '00z_25': 'R SLEEVE',
    '00z_26': 'R UP-ARM',
    '00z_28': 'R SLEEVE',
    '00z_29': 'R SLEEVE',
    '00z_30': 'TORSO',
    '00z_31': 'TORSO',
    '00z_34': 'R SHIN',
    '00z_35': 'R THIGH',
    '00z_36': 'L THIGH',
    '00z_37': 'L SHIN',
    '00z_44': 'L HAND',
    '00z_45': 'L SLEEVE',
    '00z_46': 'L UP-ARM',
    '00z_48': 'CAPE',
    '00z_49': 'L RIBBON',
    '00z_50': 'BACK HAIR',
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
    aa1: 'L EARRING',
    aa2: 'R EARRING',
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

/** Common preset labels offered during upload review (users may also type any custom ASCII label). */
export const SLOT_LABEL_PRESETS = [
  'HEAD', 'HAIR', 'FACE', 'EARRING', 'BEARD',
  'TORSO', 'COLLAR', 'LAPEL', 'ARMOR', 'CHEST ARMOR', 'SHLDR', 'CAPE', 'WING', 'TAIL', 'BELT',
  'FRONT HEM', 'BK SKIRT', 'INNER HEM', 'SKIRT', 'PANTS', 'RIBBON', 'LEG ARMOR',
  'L UP-ARM', 'R UP-ARM', 'L FOREARM', 'R FOREARM', 'L BRACER', 'R BRACER', 'BRACER',
  'L HAND', 'R HAND', 'L SLEEVE', 'R SLEEVE',
  'L THIGH', 'R THIGH', 'L SHIN', 'R SHIN', 'L LEG', 'R LEG', 'L FOOT', 'R FOOT',
  'HIP GUARD', 'WEAPON',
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
  if (/xiabai|xiaba|yibai|daba|qunbai|qunzi|qunhou|qunzhi|qun|tunbu|^tun\d*$|^kua\d*$|houyi|youyi|zuoyi|dianbu|youbu|zuobu|skirt|hem/u.test(stripped)) return withSwitch(`${side}SKIRT`);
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
  const reviewed = typeof rules !== 'string' ? rules.custom?.labels?.[regionName] : undefined;
  if (reviewed) {
    const clean = sanitizeLabel(reviewed);
    if (clean) return clean;
  }
  const rigLabel = typeof rules !== 'string' ? rules.custom?.rigProfile?.partRoles?.[regionName]?.label : undefined;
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
    if (/^(?:b|back|hou)_|_b$/u.test(lower)) return 'ALT HEAD';
    if (/^(?:c|alt)_|_c$/u.test(lower)) return 'ALT HEAD 2';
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
    .replace(/\bFOREARM\b/gu, 'F-ARM')
    .replace(/\bFINGERS\b/gu, 'FNGR')
    .replace(/\bORNAMENT\b/gu, 'ORNMNT')
    .replace(/\bEARRING\b/gu, 'EAR');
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
  const maxCore = Math.max(1, 12 - shortPrefix.length - 1);
  return `${shortPrefix} ${compactLabelWords(cleanBase).slice(0, maxCore).trimEnd()}`;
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
  const maxBase = Math.max(1, 12 - cleanSuffix.length - 1);
  return `${compactLabelWords(compactBase).slice(0, maxBase).trimEnd()} ${cleanSuffix}`;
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
      const stem = rawLabel.replace(SIDE_PREFIX_RE, '').trim() || rawLabel;
      const isAnatomicalPairedLimb = /\b(?:HAND|FINGERS|FNGR|FOREARM|F-ARM|UP-ARM|THIGH|SHIN|FOOT|BOOT)\b/u.test(stem);
      const sideBuckets = new Map<string, string[]>();
      if (spanX >= 0.16) {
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
          const sideLabel = labelWithPrefix(stem, prefix);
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
): Map<string, string> {
  const labels = new Map<string, string>();
  const characterRegions: string[] = [];
  const reviewedLabels = template.custom?.labels;
  const templateId = templateIdOf(template);
  // Fall back to pre-calibrated `rigProfile.partRoles[*].idleHint` when runtime `hints` were not passed (e.g. Composer prompt preview).
  let effectiveHints = hints;
  if ((!effectiveHints || effectiveHints.size === 0) && template.custom?.rigProfile?.partRoles) {
    const derived = new Map<string, AnatomicalHint>();
    for (const part of parts) {
      if (part.lane !== 'character' && part.lane !== 'weapon') continue;
      const h = template.custom.rigProfile.partRoles[part.regionName]?.idleHint;
      if (h?.active) derived.set(part.regionName, { nx: h.nx, ny: h.ny });
    }
    if (derived.size > 0) effectiveHints = derived;
  }

  const effectiveHintOf = (regionName: string) => hints?.get(regionName) ?? effectiveHints?.get(regionName);
  for (const part of parts) {
    if (part.lane !== 'character' && part.lane !== 'weapon') continue;
    let label = slotLabelOf(template, part.regionName, part.lane === 'weapon' ? 'weapon' : 'character', effectiveHintOf(part.regionName));
    if (part.lane === 'character' && clothChains?.has(part.regionName) && !reviewedLabels?.[part.regionName]) {
      const base = part.regionName.split('/').at(-1) ?? part.regionName;
      const isGenericArmor = GENERIC_ARMOR_LABEL.test(label);
      const isOpaqueCloth = !EXPLICIT_CLOTH_LABEL.test(label)
        && !guessByName(base.toLowerCase())
        && !guessFromPartSlotNames(template, part.regionName)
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
    disambiguateDuplicateLabels(labels, characterRegions, effectiveHints ?? new Map(), reviewedLabels, templateFacing(template));
  }
  return labels;
}

/** Translates an uppercase anatomical slot label (e.g. `L SASH/HEM`, `FRONT HEM`, `HEAD`) into concise Chinese for UI comparison and tooltips. */
export function chineseSlotLabelOf(label: string): string {
  const clean = cleanLabelRaw(label);
  if (!clean) return '部件';
  let rest = clean;
  let prefix = '';
  if (rest.startsWith('BK ')) {
    prefix += '背面';
    rest = rest.slice(3).trim();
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
    'HEAD/TOP': '头部/上端',
    HAIR: '头发',
    'BACK HAIR': '后发',
    'BK-HAIR': '后发',
    'BK-HR': '后发',
    'HAIR VEIL': '发纱',
    VEIL: '发纱',
    HELMET: '头盔/冠',
    FACE: '面部',
    EARRING: '耳饰',
    EAR: '耳饰',
    BEARD: '胡须',
    COLLAR: '领口',
    LAPEL: '衣襟',
    OVERLAY: '外搭衣片',
    OVRLY: '外搭衣片',
    TORSO: '躯干',
    ARMOR: '护甲',
    'CHEST ARMOR': '胸甲',
    'CH-ARM': '胸甲',
    'LEG ARMOR': '腿甲',
    'LG-ARM': '腿甲',
    BRACER: '护腕',
    BRCR: '护腕',
    'ARM/ARMOR': '手臂/护甲',
    SHLDR: '肩部',
    SHOULDER: '肩部',
    'ARM/SHLDR': '手臂/肩部',
    CAPE: '披风',
    WING: '羽翼',
    BELT: '腰带',
    WAIST: '腰胯',
    'WAIST/HEM': '腰部/下摆',
    'HIP GUARD': '腰甲/胯饰',
    'HIP-GD': '腰甲/胯饰',
    'HIP/HEM': '胯部/下摆',
    'FRONT HEM': '前下摆',
    'FR-HEM': '前下摆',
    'INNER HEM': '内下摆',
    'IN-HEM': '内下摆',
    'BK SKIRT': '后裙摆',
    'BK-SKRT': '后裙摆',
    'SASH/HEM': '飘带/下摆',
    'LEG/HEM': '腿部/下摆',
    SKIRT: '裙摆',
    SKRT: '裙摆',
    'SKIRT/LEG': '裙摆/腿部',
    PANTS: '裤装',
    RIBBON: '飘带',
    SASH: '绶带/飘带',
    TAIL: '尾部',
    ORNAMENT: '配饰',
    ORNMNT: '配饰',
    TOP: '上端饰件',
    NECK: '颈部',
    'UP-ARM': '大臂',
    FOREARM: '小臂',
    'F-ARM': '小臂',
    SLEEVE: '衣袖',
    HAND: '手部',
    FINGERS: '手指',
    FNGR: '手指',
    PALM: '手掌',
    THIGH: '大腿',
    SHIN: '小腿',
    LEG: '腿部',
    FOOT: '脚/鞋',
    BOOT: '靴/鞋',
    SADDLE: '马鞍',
    MANE: '鬃毛',
    REINS: '缰绳',
    'F-LEG': '前腿',
    'H-LEG': '后腿',
    HOOF: '蹄',
    'HORSE HEAD': '马头',
    'H-HEAD': '马头',
    BODY: '躯身',
    WEAPON: '武器',
    PART: '部件',
  };
  const core = coreMap[rest] ?? rest;
  return `${prefix}${core}${suffix}`;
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
