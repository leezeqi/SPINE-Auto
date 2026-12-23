export const TEMPLATE_PROFILE_GROUPS = Object.freeze({
  base: ['217双刀兵', '222短刀兵', '506魔神张角', '6014蔡文姬', '6018董卓', '6019甄姬'],
  weapon: ['216火攻兵1', '6013孙尚香', '6020貂蝉', '6025关羽', '6028吕布'],
  demon: ['500魔神张飞', '501魔神诸葛亮', '505魔神马超'],
  main: ['主角1', '主角2'],
} as const);

export const TEMPLATE_PROFILE_DECISIONS = Object.freeze({
  '6028吕布': { daizi_m: 'mount-body-harness in character lane; not a complete mount workflow' },
  '6025关羽': { weapon: 'complete guandao owner; no split-composite without additional template evidence', priority: 'ordinary-template' },
  '217双刀兵': {
    weapon: 'one complete paired-curved-blades source object; slot uses do not duplicate the pixel owner',
    referenceFrame: 'attack@0 matches the source-authored reference pose and keeps both weapon handles visibly connected to the hands',
  },
  '501魔神诸葛亮': { staticRunes: ['di1', 'di3'] },
  '主角1': { psd: 'absent-valid' },
} as const);

export const TEMPLATE_REFERENCE_FRAME_OVERRIDES = Object.freeze({
  '217双刀兵': {
    animation: 'attack',
    timeMicros: 0,
    sourceAnimation: 'attack',
    sourceTimeMicros: 0,
    reasonCode: 'SOURCE_REFERENCE_POSE_MATCH',
    alphaPixelCount: 86_330,
    rgbaSha256: 'sha256-8b212e83cec3e72fb83ed552bf58325c92563b5015800bec902dc438848ffcc6',
    colorSha256: 'sha256-ed55bcaaa2c339aae8b306015385098edba91a78d7631981997ea2b855455827',
  },
} as const);

export const TEMPLATE_COMPONENT_OVERRIDES = Object.freeze({
  '501魔神诸葛亮': {
    di1: { lane: 'effect', effectMode: 'static', requirement: 'optional', label: 'ground-rune-di1' },
    di3: { lane: 'effect', effectMode: 'static', requirement: 'optional', label: 'ground-rune-di3' },
  },
} as const);
