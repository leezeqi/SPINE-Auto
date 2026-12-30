// Guarded server-side VLM (Vision-Language Model) structured JSON analysis host.
// Reuses the DMXAPI / OpenAI / Gemini / Anthropic providers and credentials configured in API Settings
// (`category === 'reasoning_multimodal'`), keeping API keys strictly inside the Node session vault.

import { buildCallableEndpoint } from '../../src/domain/api-settings/providerEndpoint.ts';

function defaultReasoningOperationProfileForProvider(providerProfileId) {
  if (providerProfileId === 'gemini') return 'gemini.generate-content.v1beta';
  if (providerProfileId === 'dmxapi') return 'openai.responses.v1';
  return 'openai.chat-completions.v1';
}

function defaultReasoningAuthStrategy(profileId, providerProfileId) {
  if (profileId === 'gemini.generate-content.v1beta') {
    return providerProfileId === 'dmxapi' ? 'query-key' : 'x-goog-api-key';
  }
  if (profileId === 'anthropic.messages.v1') {
    return providerProfileId === 'dmxapi' ? 'raw-authorization' : 'x-api-key';
  }
  return providerProfileId === 'dmxapi' ? 'raw-authorization' : 'bearer';
}

function reasoningOperationForProfile(profileId, context = {}) {
  const authStrategy = context.authStrategy || defaultReasoningAuthStrategy(profileId, context.providerProfileId);
  const remoteModelId = (context.remoteModelId && String(context.remoteModelId).trim()) || ':model';
  if (profileId === 'openai.responses.v1') {
    return { profileId, path: '/responses', authStrategy };
  }
  if (profileId === 'gemini.generate-content.v1beta') {
    return { profileId, path: `/v1beta/models/${remoteModelId}:generateContent`, authStrategy };
  }
  if (profileId === 'anthropic.messages.v1') {
    return { profileId, path: '/messages', authStrategy };
  }
  return { profileId, path: '/chat/completions', authStrategy };
}

export const VLM_API_CHOICES = '/api/provider/vlm-choices';
export const VLM_API_ANALYZE = '/api/provider/vlm-analyze';
export const VLM_MAX_BODY_BYTES = 24 * 1024 * 1024;
const VLM_TIMEOUT_MS = 90_000;
const MAX_IMAGES = 6;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function extractFirstJsonObject(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return null;
  const stripped = rawText
    .trim()
    .replace(/^```(?:json)?\s*/iu, '')
    .replace(/\s*```$/iu, '')
    .trim();
  try {
    const direct = JSON.parse(stripped);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct;
  } catch { /* fall through to brace scan */ }
  const firstBrace = stripped.indexOf('{');
  const lastBrace = stripped.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const sliced = JSON.parse(stripped.slice(firstBrace, lastBrace + 1));
      if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) return sliced;
    } catch { return null; }
  }
  return null;
}

function buildRigCalibrationPrompt(context) {
  const parts = Array.isArray(context?.parts) ? context.parts.slice(0, 120) : [];
  const partsSummary = JSON.stringify(parts);
  const viewGroups = Array.isArray(context?.viewGroups) ? context.viewGroups.slice(0, 8) : [];
  const hasViewStrip = Boolean(context?.hasViewStrip) && viewGroups.length > 0;
  const hasContactSheets = Boolean(context?.hasContactSheets) || parts.some((p) => typeof p?.tag === 'string');
  return [
    '你是资深 2D Spine 3.8 骨骼与角色分层美术总监。',
    hasContactSheets
      ? [
        '请结合随附的多张视觉图像与骨骼插槽元数据，精准核对并修正模板的骨架原型、人物朝向、多视角关键帧（V1..VN）的真实视角，以及每个存疑/编号乱码切片的真实部位语义与视角归属：',
        '- 图1 (idle-pose)：角色在待机基准帧组装后的完整姿态图，用于判断人物整体原型、朝向以及常驻切片穿戴在身上的真实解剖归属；',
        ...(hasViewStrip
          ? [
            '- 图2 (template-view-groups-strip)：本地动画共现聚类自动提取的多视角候选代表关键帧横排图（上方标有 V1、V2、V3…），请逐格判断每一格的真实机位视角：正面("front")、纯右侧面("side_right")、纯左侧面("side_left")、纯背面("back")；若某一格人物仍是正面、只是多了独立召唤物/神龙/坐骑，请标 dropAsCompanion=true；',
          ]
          : []),
        '- 后续附图 (parts-contact-sheet-*)：拆解后的独立部件编号拼图矩阵，每个格子上方标有唯一编号 P01、P02…，格内是该切片未组装前的真实图像（对应下方列表中的 tag 字段）。',
        '请务必逐一比对编号拼图 P01..PN 的格内形状与整人对应位置（结合 slotName、boneName、parentBoneName 与 idlePos 坐标），重点纠正以下常见乱码与误标：',
        '1. 纯编号或无意义前缀切片（如 00z_*、h_*、znv*、nan*、tf*、aa*、纯数字 1..110）：看图识别其真实部位（头 HEAD、背面头 BK HEAD、侧面头 SIDE HEAD、前发 HAIR、后发 BACK HAIR、头盔 HELMET、兽耳/狐耳 EAR/ORNAMENT、耳饰 L/R EARRING、胡须 BEARD、躯干 TORSO、胸甲 CHEST ARMOR、肩甲 L/R SHLDR、大臂 L/R UP-ARM、小臂 L/R FOREARM、护腕 L/R BRACER、衣袖/垂袖 L/R SLEEVE、手 L/R HAND、腰带 BELT、前下摆 FRONT HEM、内下摆 INNER HEM、后裙摆 BK SKIRT、裙摆 L/R SKIRT、腿甲 L/R LEG ARMOR、腰甲 HIP GUARD、披风 CAPE、羽翼 WING、尾部 TAIL、飘带 RIBBON、大腿 L/R THIGH、小腿 L/R SHIN、脚/靴 L/R FOOT、手持或悬浮武器/法轮/酒杯/扇子/法杖 WEAPON）；',
        '2. 命名与实际图像不符的切片（如写着 xiashen 实际是胸甲 TORSO、写着 jiao 实际是小腿 SHIN、写着 erduo 实际是兽耳 ORNAMENT 而非普通 HAIR、悬浮法轮/兵器实际是 WEAPON 而非 ARMOR）；',
        '3. 准确区分每个非待机部件的真实视角 view（front / side_right / side_left / back / local_variant）以及跨视角同物理结构族 structureFamily（如正面狐耳和背面狐耳共用 "fox_ears"，正面披风和背面披风共用 "cape"，以便新皮肤删减该结构时跨正/侧/背自动联动）。',
      ].join('\n')
      : '请结合提供的角色待机参考图与当前预标定部件列表，核对并修正模板的骨架原型、人物朝向和存疑部件语义。',
    '严格只输出一个合法 JSON 对象（不要输出任何解释文字），字段格式如下：',
    '{',
    '  "archetype": "humanoid" | "mounted_composite" | "quadruped_creature",',
    '  "facing": "right" | "left" | "front",',
    ...(hasViewStrip
      ? [
        '  "viewGroups": [',
        '    { "id": "<V1/V2或对应viewGroupId>", "view": "front" | "side_right" | "side_left" | "back" | "local_variant", "facing": "right" | "left" | "front" | "back", "label": "<简短中文视角名如 正面3/4、右侧面、纯背面>", "dropAsCompanion": false }',
        '  ],',
      ]
      : []),
    '  "partRoles": {',
    '    "<regionName>": {',
    '      "kind": "body" | "head" | "limb" | "ornament" | "weapon" | "mount" | "effect",',
    '      "anatomyRole": "head" | "face_swap" | "front_hair" | "back_hair" | "ornament" | "collar" | "torso" | "chest_armor" | "shoulder_armor" | "cape" | "wing" | "skirt" | "leg_armor" | "ribbon" | "tail" | "l_upper_arm" | "l_forearm" | "l_sleeve" | "l_hand" | "r_upper_arm" | "r_forearm" | "r_sleeve" | "r_hand" | "bracer" | "l_thigh" | "l_shin" | "l_foot" | "r_thigh" | "r_shin" | "r_foot" | "weapon" | "mount" | "effect",',
    '      "label": "<12字符以内大写英文部位标签，如 HEAD, BK HEAD, SIDE HEAD, TORSO, COLLAR, LAPEL, CHEST ARMOR, L SHLDR, BACK HAIR, FRONT HEM, BK SKIRT, INNER HEM, HIP GUARD, CAPE, WING, TAIL, RIBBON, L FOREARM, R SLEEVE, L BRACER, R HAND, L LEG ARMOR, WEAPON>",',
    '      "view": "front" | "side_right" | "side_left" | "back" | "local_variant",',
    '      "structureFamily": "<可选，跨视角同物理结构英文短标识，如 fox_ears / cape / skirt_main>"',
    '    }',
    '  },',
    '  "disabledSoftChainRegions": ["<被误判为柔体飘带但实际是四肢/骷髅/坐骑腿的regionName>"]',
    '}',
    '注意：partRoles 的键名必须填写原切片 regionName（不要把 P01 填进 label）；只需在 partRoles 中填写需要修正或命名原本不透明（乱码/纯数字/视角误标）的部件；骷髅头饰/肩甲绝不能标成 PANTS 或 WEAPON。',
    ...(hasViewStrip ? [`当前候选视角关键帧摘要：${JSON.stringify(viewGroups)}`] : []),
    `当前部件与骨骼摘要：${partsSummary}`,
  ].join('\n');
}

function buildCrossStructureAuditPrompt(context) {
  const meta = JSON.stringify(context ?? {}).slice(0, 4000);
  return [
    '你是资深 2D Spine 换皮跨结构审查员。请对比三视图设定图与同姿势母版图，识别新角色需要独立分层生成的跨结构连续大件清单。',
    '严格只输出一个合法 JSON 对象（不要输出任何额外说明），字段格式如下：',
    '{',
    '  "hasBackHair": boolean,',
    '  "hasCapeOrWings": boolean,',
    '  "ribbonCount": number,',
    '  "lowerGarmentKind": "one_piece_skirt" | "split_pants" | "robe_hem",',
    '  "wideSleeves": boolean,',
    '  "poseConsistent": boolean,',
    '  "notes": "<简短中文核验结论>"',
    '}',
    `模板上下文：${meta}`,
  ].join('\n');
}

function buildSlotTopologyAlignmentPrompt(context) {
  const slots = Array.isArray(context?.slots) ? context.slots.slice(0, 100) : [];
  const attachedImages = Array.isArray(context?.attachedImages)
    ? context.attachedImages.map((img, i) => `图${i + 1}: ${String(img ?? '').slice(0, 80)}`)
    : [];
  const userPrompt = typeof context?.userPrompt === 'string' ? context.userPrompt.slice(0, 400) : '';
  const hasWeaponReference = Boolean(context?.hasWeaponReference);

  return [
    '你是资深 2D Spine 3.8 角色骨骼换皮「拓扑拆分对齐总监」。',
    '请仔细对比随附图像中【新皮肤角色】与【原模板角色】的服装配件结构，对照下方原模板部件槽位清单，判断本次换皮属于「1:1 刚好一致」、「新皮肤多了局部结构需合并扩展」还是「新皮肤少了部分装饰件需留空跳过」（或同时存在多与少）。',
    attachedImages.length ? `【附图顺序】${attachedImages.join('；')}` : '',
    userPrompt ? `【用户换皮要求】${userPrompt}` : '',
    `【是否附带独立武器参考】${hasWeaponReference ? '是（保留武器槽位）' : '否（默认沿用模板原武器，严禁将武器槽位列入 omittedRegions）'}`,
    '',
    '【三类拓扑判定准则】',
    '1. 少了留空跳过（omittedRegions）：',
    '   - 仅允许从 canOmit=true 的非核心装饰/外层槽位中选择！严禁将 canOmit=false 的核心头/躯干/四肢手脚放入 omittedRegions；',
    '   - 无独立武器参考时，武器槽位（WEAPON）必须保留给系统沿用模板原武器，绝不可列入 omittedRegions；',
    '   - 若原模板拥有独立披风(CAPE)、独立肩甲(L/R SHLDR)、独立腰胯甲(HIP GUARD)、独立前挡布(FRONT HEM)、飘带(RIBBON/SASH)、独立头盔/冠羽(HELMET)、耳饰/挂饰(EARRING/ORNAMENT)、胡须(BEARD)、独立水袖片(SLEEVE)或后发片(BACK HAIR)，但新皮肤同姿势图中对应部位并没有该独立结构层（例如只是普通紧身袖、普通裤装或短发已包在 HEAD 内），必须果断将该多余槽位的 regionName 列入 omittedRegions（不要被底下的手臂/大腿像素误导而保留空壳肩甲或前挡布！）；',
    '   - 若原模板是长袖/长裤/长靴，而新皮肤是短袖/短裤/赤足露腿：核心肢体槽位（FOREARM / SHIN / FOOT）绝不能留空，而应在 regionNotes 中注明“改为绘制新皮肤裸露的小臂/小腿与腕饰”。',
    '2. 多了合并扩展（absorptions）：',
    '   - 若新皮肤在同姿势图中比原模板多出了局部刚性或随动配件（例如原模板无肩甲槽但新皮肤有肩甲、原模板无耳饰/发冠槽但新皮肤有大发饰/耳坠、原模板无领巾/护腕刺/腰佩槽但新皮肤有），请按【骨骼运动同动性】将其合并到最合适的一个相邻宿主 regionName（hostRegion）：',
    '     * 头冠/发饰/耳坠/短马尾 -> 并入 HEAD；',
    '     * 随手臂抬起的肩甲/臂章 -> 并入 L UP-ARM 或 R UP-ARM（贴在胸口不随臂动的领巾/披肩 -> 并入 TORSO）；',
    '     * 宽袖口/护腕外刺 -> 并入 L FOREARM 或 R FOREARM；',
    '     * 腰封/玉佩/短下摆（无独立槽时）-> 并入 TORSO 或 SKIRT/FRONT HEM 或 L/R THIGH；',
    '   - 为每个合并项指定 expandTier（"compact" 扩22%、"standard" 扩42%、"generous" 扩65%）、外扩方向 directions（["top","bottom","left","right"] 子集）以及严禁重复画该结构的相邻槽位 excludeRegions；',
    '   - 动画红线：绝不要把跨全身的及踝大披风或跨双腿落地长裙硬塞进单侧手臂或单条大腿刚性骨。',
    '3. 大模板换小部件缩减轮廓（trims）：',
    '   - 若某个不能省略的核心保留槽位（如宽大垂袖 L/R SLEEVE、L/R FOREARM、L/R UP-ARM、SKIRT、FRONT HEM、TORSO）在原模板中面积远大于新皮肤实际造型（例如：原模板有垂到膝盖/大腿的超大广袖、宽裙摆或大兜帽，但新皮肤只是紧身短袖+护臂、窄裤或修身短衣，且多出来的区域其实压在下方飘带或裙摆上导致像素切割分不清），必须将该槽位列入 trims，指明要裁去的画面方向 trimEdges（"top"|"bottom"|"left"|"right"，至多2个非相对方向）与裁减比例 trimRatio（0.20～0.78，如长广袖下垂摆占半个以上高度可填 bottom + 0.55~0.75）；',
    '   - 严禁对 HEAD、HAND、FINGERS、FOOT、WEAPON 填写 trims，也不要裁掉肘/肩/膝等核心骨骼关节端。',
    '4. 刚好一致：若所有部件均 1:1 对应且无大模板换小结构失真，omittedRegions、absorptions 与 trims 均返回空数组 []。',
    '5. 手部形态与双层握持说明（regionNotes）：',
    '   - 所有手部槽位（HAND/FINGERS）已由骨骼确定性算好左右、画面侧（screenSide）与握持角色（handGripRole），严禁将其放入 omittedRegions 或改动左右归属；',
    '   - 请结合 图1（新皮肤同姿势图）中人物手部的真实造型（纤细裸手、长指甲/兽爪、半截露指手套、全包铁甲护手、毛皮/绷带/宽袖口等），为需要重绘的手部槽位在 regionNotes 中写出简明形态与材质要求（保持模板握法、形态改随新皮肤，勿画武器本体）；',
    '   - 若存在 dual_grip_back（掌心后层）与 dual_grip_front（前层手指，标签通常含 FINGERS）配对（handPartnerRegions）：两者必须同时保留以便夹持武器，在 regionNotes 中明确各自仅画后层掌心或前层扣指且材质肤色完全一致、互不重画。',
    '6. 多视角跨帧核查（当附带 template-view-groups-strip 或槽位含 view/structureFamily 时必查）：',
    '   - 请同时对照原模板多视角关键帧（正面/侧面/背面）与新皮肤三视图的背面/侧面视图：若原模板带有狐耳/兽耳、多条兽尾、翅膀、护甲、独立飘浮符纸/腰饰，但新皮肤三视图的正面和背面均无此结构，请将对应 canOmit=true 的多余附肢槽位列入 omittedRegions；',
    '   - 严禁过度省略常规服饰与背面主结构：只要新皮肤仍穿长裙/汉服/长袍/广袖，常规的裙摆（SKIRT/HEM/后摆/前摆）、衣袖（SLEEVE）以及背面主发/背面衣裙（view="back"/"side_*" 的主部件）一律保留重绘，切勿因其在正面待机帧中被遮挡而误删导致缺胳膊、缺裙摆或转身消失！',
    '   - 对保留的背面/侧面关键槽位（如 view="back" 或 view="side_right"/"side_left" 的头、躯干、裙摆），可在 regionNotes 中简明指明该槽位须严格画背面/侧面视角细节（例如“纯背面后脑勺发髻，严禁画正脸”）。',
    '',
    '【输出格式】严格只输出一个合法 JSON 对象（不要输出任何解释文字或代码块以外内容）：',
    '{',
    '  "summary": "<35字以内中文一句话判定结论>",',
    '  "omittedRegions": ["<新皮肤不存在且 canOmit=true 的 regionName>"],',
    '  "absorptions": [',
    '    {',
    '      "feature": "<12字内多出部件中文名，如 左肩兽首肩甲>",',
    '      "hostRegion": "<接收合并的宿主 regionName>",',
    '      "expandTier": "compact" | "standard" | "generous",',
    '      "directions": ["top" | "bottom" | "left" | "right"],',
    '      "excludeRegions": ["<相邻禁重画的 regionName>"]',
    '    }',
    '  ],',
    '  "trims": [',
    '    {',
    '      "regionName": "<需要裁小冗余垂摆/宽边的保留槽位 regionName>",',
    '      "trimEdges": ["top" | "bottom" | "left" | "right"],',
    '      "trimRatio": 0.45,',
    '      "reason": "<20字内原因，如 原模板广袖垂摆远大于新皮肤短袖>"',
    '    }',
    '  ],',
    '  "regionNotes": {',
    '    "<regionName>": "<28字内针对该槽位的特殊绘制要求，如 短袖改为绘制裸露小臂与护腕>"',
    '  }',
    '}',
    `【原模板槽位清单】${JSON.stringify(slots)}`,
  ].filter(Boolean).join('\n');
}

function buildPromptReviewOptimizePrompt(context) {
  const outputKind = typeof context?.outputKind === 'string' ? context.outputKind.slice(0, 64) : '';
  const outputKindLabel = typeof context?.outputKindLabel === 'string' ? context.outputKindLabel.slice(0, 80) : '';
  const title = typeof context?.title === 'string' ? context.title.slice(0, 120) : '';
  const backgroundColor = typeof context?.backgroundColor === 'string' ? context.backgroundColor.slice(0, 16) : '';
  const regions = Array.isArray(context?.regions)
    ? context.regions.filter((r) => typeof r === 'string').slice(0, 60)
    : [];
  const rawAttached = Array.isArray(context?.attachedImages) ? context.attachedImages : [];
  const attachedImages = rawAttached.map((img, i) => `附图${i + 1}: ${String(img?.label ?? '').slice(0, 100)}`);
  const hasPreviousAttempt = Boolean(context?.hasPreviousAttempt);
  const isLocalPoseEdit = (outputKind === 'reskin-pose' || outputKind === 'reskin-pose-master')
    && rawAttached.some((img) => /reskin-pose-image|待局部修改/u.test(String(img?.label ?? '')));
  const userInstruction = typeof context?.userInstruction === 'string' ? context.userInstruction.trim().slice(0, 600) : '';
  const hasExplicitModifyNote = /修改要求[：:]\s*\S+/u.test(userInstruction);
  const originalPrompt = typeof context?.originalPrompt === 'string' ? context.originalPrompt.slice(0, 6000) : '';
  const isFocusedRepaint = (outputKind === 'reskin-sheet-free' || outputKind === 'reskin-sheet')
    && /这次只重画这几个部件/u.test(originalPrompt || userInstruction);

  return [
    '你是资深 2D Spine 骨骼动画角色换皮「视觉审稿与提示词优化总监」。',
    '系统已根据固定工程模板生成了即将发送给生图模型的中文提示词，但规则模板看不见图片里的具体视觉内容。',
    '请你仔细观察随附图片（按下方附图顺序排列），审核当前提示词是否存在因“看不见画面细节”而容易导致生图翻车的隐患。',
    isFocusedRepaint ? [
      '',
      '【部件局部重画审稿铁律（最高优先级，压倒下方常规条款）】',
      '- 当前是用户针对个别选中部件发起的「局部重画/局部修改」请求；用户本次的修改要求以及附带参考图/红框标注对被选中槽位具有最高权威，允许直接裁短、擦除、删减原部件的下摆或外延，不必保留 图1 原有造型或 图2 同姿势原轮廓！',
      '- 严禁要求模型“保留”或“补回”用户明确点名删掉、不要、或用红框/标注框指出要移除的下摆、垂袖、配件；若原提示词已经清晰可执行且无遗漏，直接返回 "status": "pass"。',
    ].join('\n') : '',
    isLocalPoseEdit ? [
      '',
      '【同姿势图局部微调铁律（最高优先级，压倒下方一切常规挑刺规则）】',
      '- 当前请求中的 图2 是用户选定保留的「待局部修改的当前同姿势基线图」，目标是只修局部瑕疵、严防“修好 A 却画崩 B”！',
      hasExplicitModifyNote
        ? '- 用户本次已明确填写「修改要求」：你的 visualGuidance 必须且只能围绕用户点名修改的部位写出精准具象的修补与衔接指令（并简短强调图2其余未点名的面部五官、脸型比例、服饰与手型原样保留）；严禁自作主张顺带修改或挑剔用户未提及的脸型下颌、表情、裙摆或其他无关部位！'
        : '- 用户本次未填写文字修改要求：请仅针对图2中最显眼的 1～2 处客观结构穿帮（如发束悬空断裂、混入旧模板服饰或怪手、五官明显失真）写出最小范围修补指令，其余画对部位要求保持不变。',
    ].join('\n') : '',
    '',
    '【重点视觉核查清单】',
    '1. 非标手持物/武器串扰：',
    '   - 若当前步骤要求角色双手空手（如无独立武器栏的三视图设定图、同姿势图），但参考图中角色手中握有或身旁带有具体器物（如毛笔、折扇、书卷、法杖、刀剑、提灯、乐器、雨伞等），必须点名该器物的具体外观（例如“原图右手握持的黑杆白毫毛笔”）严禁画入人物手中；',
    '   - 若当前步骤包含右侧独立武器栏或为「武器换形」，请点名武器的准确品类、造型特征与材质配色（防止毛笔/拂尘/折扇等被误画成普通刀剑）。',
    '2. 跨结构服饰/发型与槽位防重复（部件版重点）：',
    '   - 若为部件版（reskin-sheet-free / reskin-sheet），对照角色服装款式（如交领长袍、一体长裙、广袖、大披风、多层腰封、及腰长发/飘带）与图1画布上的大写部位标签，若存在容易在相邻槽位（如 TORSO 与 FRONT HEM/SKIRT/BELT、FOREARM 与 SLEEVE/HAND、SHIN/LEG 与长袍下摆/飘带）被重复绘制或截断的具体结构，补充针对该角色衣服颜色与剪裁的槽位边界说明；',
    '   - 若为部件版且包含握持手槽位（HAND / FINGERS），请对照 图1（浅色手指线稿引导）与 图2（空手同姿势图）：必须确保提示词明确“握持姿势、握点与掌/指前后分层以 图1 为准，手部粗细指型与手套/护甲以新皮肤为准，严禁照抄 图2 画成空手摊掌，严禁画武器本体，并严格遵守已标注的画面左右侧”。',
    '3. 左右不对称特征与头部朝向防翻转：',
    '   - 若角色存在明显左右不对称设计（单侧肩甲、衣襟交领方向、单侧马尾/发饰/耳坠、异色瞳、单边腰佩），或同姿势阶段目标角色参考图脸部朝向与图1假人头鼻楔朝向相反，请明确说明按图1朝向自然转绘并保持原有脸颊短圆比例与发根连接不断裂。',
    '4. 皮肤角色固有脸型与面部五官精准锁定（防模板串脸与防拉长马脸，全流程必查）：',
    '   - 仔细观察附图中「角色参考图」、「原始皮肤面部与画风锚点图」或「三视图设定图」里皮肤角色本人的固有脸型与五官细节；注意同姿势阶段的图1底图头部只是标示偏转朝向的无五官雕塑假人头（严禁把假人头球体或十字线画进成图，也严禁顺着假人头轮廓拉长下巴）；',
    '   - 若角色原图本身是饱满短圆脸 Q 版造型，必须忠实保留其短圆饱满脸颊与小巧下巴比例，严禁写出“不把下颌画成幼态圆脸”或任何要求收尖、拉长下颌的指令！若角色具有三白眼、黑眼圈眼袋、粗黑浓眉、极简点鼻/省略鼻、疤痕纹面等个性化特征，则如实点名保留（但在同姿势局部微调且用户未要求改脸时，只写“面部五官与短圆脸型完全保持图2原样”，不重洗脸部）。',
    '   - 若当前为同姿势阶段（reskin-pose / reskin-pose-master），请同时核查图1姿态底图与图2目标角色的服装体积与头身比例落位关系：明确要求全身头身比严格服从图1骨架位置且100%重绘为图2角色唯一完整人物，防止把原模板旧衣/盔甲轮廓或石膏灰块带入成图，也防止强行拉高躯干造成上下叠人。',
    '5. 修改要求具象化与上次结果找茬：',
    '   - 若处于「彻底重抽」且附图中包含末尾「上次生成结果图」，请重点检查上次结果图是否出现以下翻车点：模板旧服饰/盔甲覆盖、双层肩膀/多手多脚、假人头/石膏块残留、头身拉高叠人，以及用户的修改要求；如发现任一项，务必在 visualGuidance 中写出直接、可执行的清除与重绘修正约束；若处于「基于图2局部微调」，严格遵守上方【同姿势图局部微调铁律】，绝不越界改未点名部位。',
    '6. 抠图底色相近边缘保护：',
    `   - 本次画布纯色背景为 ${backgroundColor || '纯色底'}；若角色局部配色与该背景色相接近，可提醒在该部位外缘保持清晰深色闭合勾线防止与背景粘连（严禁修改背景色号）。`,
    '7. 画风笔触防洗白纠偏（仅当待审核原提示词包含【画风与比例锁定】且非局部微调锁脸时启用）：',
    '   - 画风纠偏仅针对外轮廓黑线粗细、衣褶/发簇折角笔触与硬边色块明暗质感；角色脸型圆润或折角长短比例一律以角色原图/锚点图为准，绝不可假借画风之名改变原角色固有短圆 Q 版脸型或拉长下巴！',
    '',
    '【判决准则（宁缺毋滥）】',
    '- 若原提示词已足够准确覆盖图片内容、无上述具体视觉歧义或冲突：必须返回 "status": "pass"，保持原提示词不变，不要为了改而改！',
    '- 仅当看图后确实能补充具象化的防翻车视觉约束时：返回 "status": "optimized"，并在 visualGuidance 中写出 1～4 句直接面向生图模型的精炼中文视觉补充约束。',
    '- 硬性护栏：visualGuidance 只写针对本角色画面的补充约束，不要重复抄写原提示词已有的通用规则；严禁改变 图1..图N 的编号定义；严禁要求画出标签字母或引导线；严禁更改纯色背景色号。',
    '',
    '【输出格式】严格只输出一个合法 JSON 对象（不要输出任何 Markdown 解释文字）：',
    '{',
    '  "status": "pass" | "optimized",',
    '  "summary": "<30字以内一句话审稿结论>",',
    '  "issues": ["<发现的具体视觉风险点1（35字内）>", "<风险点2>"],',
    '  "visualGuidance": "<status 为 optimized 时填写 1~4 句具体中文视觉补充约束；status 为 pass 时填空字符串 \\"\\"> "',
    '}',
    '',
    `【当前请求阶段】${outputKindLabel} (${outputKind}) · ${title}`,
    `【附图顺序】${attachedImages.join('；')}${hasPreviousAttempt ? '（最后一张为上次生成结果图，供对比找茬）' : ''}`,
    regions.length ? `【本张涉及部件槽位】${regions.join(', ')}` : '',
    '【当前待审核原提示词】',
    originalPrompt,
  ].filter(Boolean).join('\n');
}

function normalizePromptReviewResult(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  const rawGuidance = typeof parsed.visualGuidance === 'string' ? parsed.visualGuidance.trim() : '';
  const status = parsed.status === 'optimized' && rawGuidance.length > 0 ? 'optimized' : 'pass';
  const issues = Array.isArray(parsed.issues)
    ? parsed.issues
      .filter((entry) => typeof entry === 'string' && entry.trim())
      .map((entry) => entry.trim().slice(0, 120))
      .slice(0, 5)
    : [];
  const summary = typeof parsed.summary === 'string' && parsed.summary.trim()
    ? parsed.summary.trim().slice(0, 160)
    : (status === 'optimized'
      ? `发现 ${issues.length || 1} 处可强化的视觉细节，已自动补充约束`
      : '原提示词已准确覆盖参考图特征，无需修改');
  return {
    status,
    summary,
    issues: status === 'optimized' ? issues : [],
    visualGuidance: status === 'optimized' ? rawGuidance.slice(0, 1000) : '',
  };
}

const POSE_DEFECT_KINDS = new Set([
  'template_bleed',
  'double_limbs',
  'guide_artifact',
  'facing_mismatch',
  'pose_mismatch',
  'identity_drift',
  'weapon_leak',
  'framing_cut',
]);

function buildPoseResultAuditPrompt(context) {
  const userPrompt = typeof context?.userPrompt === 'string' ? context.userPrompt.trim().slice(0, 800) : '';
  const hasWeaponReference = Boolean(context?.hasWeaponReference);
  const isMultiViewComposite = /【多视角同姿势拼板验收/u.test(userPrompt);
  return [
    '你是资深 2D Spine 骨骼动画角色换皮「同姿势成图验收质检总监」。',
    '请严格对比随附的三张图像，逐项验收刚生成的同姿势图是否合格：',
    isMultiViewComposite
      ? '- 图1：原模板多视角同姿势横排灰阶拼板底图（包含 2–3 个并排视角格子，每个格子展示该视角的动作与假人头朝向，属于正常多视角拼板模式，绝非误画三视图）；'
      : '- 图1：原模板待机图（仅用于辨认原模板自己的旧服饰、盔甲、肩甲、五官、胡须、左右朝向与配色，用于检查图3是否发生了模板覆盖、左右朝向反转或局部串穿）；',
    '- 图2：目标角色设定图或参考图（目标角色应当保留的脸型、五官、发型发色、服饰剪裁与配色真值）；',
    isMultiViewComposite
      ? '- 图3：刚生成的多视角同姿势拼板成图（必须与图1保持完全相同的横排格数、每格对应视角与左右朝向；严禁要求“重抽为单个角色”或“不要拼贴三视图”！）。'
      : '- 图3：刚生成的同姿势成图（本次待验收结果图）。',
    userPrompt ? `【用户补充需求】${userPrompt}` : '',
    `【是否附带独立武器参考】${hasWeaponReference ? '是（本步仍须保持空手，武器在后续步骤生成）' : '否（本步仍须保持空手）'}`,
    '',
    '【八类通用质检项目（适用于所有模板与皮肤）】',
    '1. template_bleed（模板覆盖/串穿）：图3身上是否保留或覆盖了图1原模板的旧服饰、盔甲、肩甲、护腕、腰甲、裤子、靴子、胡须或五官（哪怕只是局部肩甲或下身被模板覆盖，也必须判定 templateBleed=true 且 severity="high"）！',
    isMultiViewComposite
      ? '2. double_limbs（单格内叠肢/解剖畸形）：单个格子内部是否出现上下叠人、四只手/多条腿、断头、发束悬空断裂或明显畸形（注意：图1与图3横排的 2–3 个视角人物是预期拼板，绝不能把不同视角格子判成多人物/拼贴三视图！）。'
      : '2. double_limbs（双层肩膀/叠肢/解剖畸形）：是否出现上下叠人（如新角色躯干从模板脖子里向上长出第二对肩膀）、四只手/多条腿、断头、发束或马尾与头皮悬空断裂、明显多余肢体或畸形肢体（anatomyDefect=true，severity="high"）。',
    '3. guide_artifact（底图假人头/灰块残留）：是否把无五官假人头球体、十字线、鼻楔或成片石膏/胶囊人偶灰块画进图3（anatomyDefect=true，severity="high"）。',
    isMultiViewComposite
      ? '4. facing_mismatch（逐格左右朝向反转 · 必检项）：逐格比对图1与图3的每一个对应格子（特别是中间的侧面格！）：若图1某格的假人头鼻尖与躯干朝向画面右侧（→），而图3对应格被画成朝向画面左侧（←，常见于照抄图2三视图反方向侧面），或背面格违规画了正脸，必须判定 facingMismatch=true、添加 kind="facing_mismatch" 且 severity="high"；fixPrompt 须明确指出是哪一格朝向画反（例如“仅修正第2格侧面朝向：改为朝向画面右侧并复现图1中格前倾姿势，保留第1格正面与第3格背面不变”），严禁写“重抽为单个角色”！'
      : '4. facing_mismatch（左右朝向反转 · 必检项）：先分别明确判断图1原模板与图3成图各自朝向画面左侧还是画面右侧（综合对比头部五官/视线/鼻尖方向、躯干胸口 3/4 朝向及双脚鞋尖朝向）。只要图3的头部、身体或鞋尖与图1左右朝向相反（例如图1朝向画面右侧而图3整体或头部/双脚朝向画面左侧，哪怕只是朝左反转了一半），必须判定 facingMismatch=true、添加 kind="facing_mismatch" 且 severity="high" 的缺陷，并强制 status="fail"、recommendedAction="reroll"！',
    '5. pose_mismatch（站姿手势偏差）：对比双臂姿态、双手相对躯干落位、手势以及双脚站姿与图1的偏差（poseMismatch=true）。若出现重大肢体手势背离（如模板双手在胸腹前收拢/握持，成图却画成双手叉腰或垂放身侧；或大臂/双脚站姿明显走样），必须标为 severity="high"、status="fail"、recommendedAction="reroll"；仅当全身朝向、手臂落位与站姿基本一致，只有轻微手指或小角度偏差时，才标为 severity="medium"、status="warn"、recommendedAction="edit"。',
    '6. identity_drift（目标角色走样）：图3的脸型比例、五官神态、发型发色、核心服饰与配色是否严重偏离图2目标角色（identityDrift=true）。',
    '7. weapon_leak（违规武器）：除用户在补充需求中明确指定外，手里是否违规画出了武器或手持物。',
    '8. framing_cut（构图裁切或杂乱背景）：人物边缘是否被画布裁切，或背景是否不是干净均匀的纯色背景。',
    '',
    '【判定与建议动作规则】',
    '- 只要存在 template_bleed、double_limbs、guide_artifact、facing_mismatch、严重姿态/手势背离（severity="high" 的 pose_mismatch）或任一严重结构错误：status 必须为 "fail"，recommendedAction 必须为 "reroll"（放弃当前图彻底重抽）。',
    '- 若仅存在轻微局部瑕疵（如左右朝向完全正确，仅单处手型小瑕疵、发丝微断或轻微细节偏差，无模板覆盖也无叠人）：status 设为 "warn"，recommendedAction 设为 "edit"（局部微调）。',
    '- 若图3清晰完整、左右朝向与姿势严格对齐图1、外观忠实图2且无任何模板覆盖与畸形：status 设为 "pass"，recommendedAction 设为 "accept"。',
    '',
    '【输出格式】严格只输出一个合法 JSON 对象（不要输出任何 Markdown 解释文字）：',
    '{',
    '  "status": "pass" | "warn" | "fail",',
    '  "templateBleed": boolean,',
    '  "anatomyDefect": boolean,',
    '  "facingMismatch": boolean,',
    '  "poseMismatch": boolean,',
    '  "identityDrift": boolean,',
    '  "recommendedAction": "accept" | "edit" | "reroll",',
    '  "summary": "<35字以内中文总评>",',
    '  "defects": [',
    '    { "kind": "template_bleed" | "double_limbs" | "guide_artifact" | "facing_mismatch" | "pose_mismatch" | "identity_drift" | "weapon_leak" | "framing_cut", "severity": "high" | "medium", "detail": "<40字内具体中文缺陷描述>" }',
    '  ],',
    '  "fixPrompt": "<仅当 status !== \'pass\' 时填写 1~3 句直接可执行中文修正要求；pass 时为空字符串>"',
    '}',
  ].filter(Boolean).join('\n');
}

export function normalizePoseResultAudit(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  const rawDefects = Array.isArray(parsed.defects) ? parsed.defects : [];
  const defects = [];
  for (const item of rawDefects) {
    if (!item || typeof item !== 'object') continue;
    const detail = typeof item.detail === 'string' ? item.detail.trim().slice(0, 160) : '';
    if (!detail) continue;
    const kind = POSE_DEFECT_KINDS.has(item.kind) ? item.kind : 'identity_drift';
    const severity = item.severity === 'high' ? 'high' : 'medium';
    defects.push({ kind, severity, detail });
    if (defects.length >= 6) break;
  }

  const templateBleed = Boolean(parsed.templateBleed) || defects.some((d) => d.kind === 'template_bleed');
  const anatomyDefect = Boolean(parsed.anatomyDefect)
    || defects.some((d) => d.kind === 'double_limbs' || d.kind === 'guide_artifact');
  const facingMismatch = Boolean(parsed.facingMismatch)
    || defects.some((d) => d.kind === 'facing_mismatch')
    || defects.some((d) => (
      d.kind === 'pose_mismatch'
      && /(?:朝向|方向|面部|身体|头部|鞋尖|人物).{0,24}(?:相反|反转|反了|镜像)|(?:朝向?(?:画面)?左|朝左).{0,20}(?:模板|图1|原图).{0,8}(?:朝向?(?:画面)?右|朝右)|(?:模板|图1|原图).{0,8}(?:朝向?(?:画面)?右|朝右).{0,20}(?:朝向?(?:画面)?左|朝左)|(?:朝向?(?:画面)?右|朝右).{0,20}(?:模板|图1|原图).{0,8}(?:朝向?(?:画面)?左|朝左)|(?:模板|图1|原图).{0,8}(?:朝向?(?:画面)?左|朝左).{0,20}(?:朝向?(?:画面)?右|朝右)/u.test(d.detail)
    ));
  const poseMismatch = Boolean(parsed.poseMismatch) || facingMismatch || defects.some((d) => d.kind === 'pose_mismatch');
  const identityDrift = Boolean(parsed.identityDrift) || defects.some((d) => d.kind === 'identity_drift');

  const hasSevereStructure = templateBleed
    || anatomyDefect
    || facingMismatch
    || defects.some((d) => d.severity === 'high' && (
      d.kind === 'template_bleed'
      || d.kind === 'double_limbs'
      || d.kind === 'guide_artifact'
      || d.kind === 'facing_mismatch'
      || d.kind === 'pose_mismatch'
    ));

  let status = parsed.status === 'fail' ? 'fail' : parsed.status === 'warn' ? 'warn' : 'pass';
  if (hasSevereStructure) {
    status = 'fail';
  } else if (status === 'pass' && (poseMismatch || identityDrift || defects.length > 0)) {
    status = defects.some((d) => d.severity === 'high') ? 'fail' : 'warn';
  }

  if (status === 'pass') {
    const summary = typeof parsed.summary === 'string' && parsed.summary.trim()
      ? parsed.summary.trim().slice(0, 160)
      : '同姿势图姿势对齐且人物特征完整，未见模板残留或畸形';
    return {
      status: 'pass',
      templateBleed: false,
      anatomyDefect: false,
      facingMismatch: false,
      poseMismatch: false,
      identityDrift: false,
      recommendedAction: 'accept',
      summary,
      defects: [],
      fixPrompt: '',
    };
  }

  const recommendedAction = (hasSevereStructure || status === 'fail')
    ? 'reroll'
    : (parsed.recommendedAction === 'reroll' ? 'reroll' : 'edit');

  const rawFix = typeof parsed.fixPrompt === 'string' ? parsed.fixPrompt.trim() : '';
  const fallbackFix = defects.map((d) => d.detail).join('；')
    || (facingMismatch
      ? '彻底重抽同姿势图：头部、视线、躯干与双脚鞋尖必须全部朝向画面右侧，严格对齐图1模板/人偶朝向'
      : hasSevereStructure
        ? '彻底清除原模板旧服饰、盔甲与双层肩膀残留，严格按图2目标角色完整重绘单一连贯人物'
        : '根据图1姿势与图2角色外观修正上述偏差部位');
  const fixPrompt = (rawFix || fallbackFix).slice(0, 600);

  const rawSummary = typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 160) : '';
  const summary = rawSummary && !/未见问题|通过/u.test(rawSummary)
    ? rawSummary
    : (facingMismatch
      ? '检测到成图左右朝向与模板相反，建议放弃当前图彻底重抽'
      : hasSevereStructure
        ? '检测到模板残留或肢体/底图结构缺陷，建议放弃当前图彻底重抽'
        : (status === 'fail' ? '同姿势图存在明显偏差，建议重新生成' : '同姿势图基本可用，但存在可修正细节'));

  return {
    status,
    templateBleed,
    anatomyDefect,
    facingMismatch,
    poseMismatch,
    identityDrift,
    recommendedAction,
    summary,
    defects,
    fixPrompt,
  };
}

function buildAuthHeadersAndUrl(baseUrl, providerProfileId, operation, credential) {
  const endpointUrl = new URL(buildCallableEndpoint(baseUrl, operation.path, providerProfileId));
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (operation.authStrategy === 'query-key') {
    endpointUrl.searchParams.set('key', credential);
  } else if (operation.authStrategy === 'x-goog-api-key') {
    headers['x-goog-api-key'] = credential;
  } else if (operation.authStrategy === 'x-api-key') {
    headers['x-api-key'] = credential;
    headers['anthropic-version'] = '2023-06-01';
  } else if (operation.authStrategy === 'raw-authorization' || operation.authStrategy === 'authorization-token') {
    headers.Authorization = credential;
    if (operation.profileId === 'anthropic.messages.v1') headers['anthropic-version'] = '2023-06-01';
  } else {
    headers.Authorization = `Bearer ${credential}`;
  }
  return { url: endpointUrl, headers };
}

function buildMultimodalPayload(profileId, remoteModelId, prompt, images, options = {}) {
  if (profileId === 'openai.responses.v1') {
    return {
      model: remoteModelId,
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: prompt },
            ...images.map((img) => ({
              type: 'input_image',
              image_url: `data:image/png;base64,${img.pngBase64}`,
            })),
          ],
        },
      ],
    };
  }
  if (profileId === 'gemini.generate-content.v1beta') {
    const omitTemperature = /^(?:gemini-3|gemini-4|gemini-helium)/iu.test(String(remoteModelId ?? '').trim());
    const generationConfig = options?.compatFallback
      ? undefined
      : {
          ...(omitTemperature ? {} : { temperature: 0.1 }),
          responseMimeType: 'application/json',
        };
    return {
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            ...images.map((img) => ({
              inlineData: { mimeType: 'image/png', data: img.pngBase64 },
            })),
          ],
        },
      ],
      ...(generationConfig ? { generationConfig } : {}),
    };
  }
  if (profileId === 'anthropic.messages.v1') {
    return {
      model: remoteModelId,
      max_tokens: 4096,
      temperature: 0.1,
      messages: [
        {
          role: 'user',
          content: [
            ...images.map((img) => ({
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: img.pngBase64 },
            })),
            { type: 'text', text: prompt },
          ],
        },
      ],
    };
  }
  return {
    model: remoteModelId,
    ...(options?.compatFallback ? {} : { temperature: 0.1, response_format: { type: 'json_object' } }),
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          ...images.map((img) => ({
            type: 'image_url',
            image_url: { url: `data:image/png;base64,${img.pngBase64}` },
          })),
        ],
      },
    ],
  };
}

function readTextFromVlmResponse(profileId, payload) {
  if (!payload || typeof payload !== 'object') return '';
  if (typeof payload.output_text === 'string' && payload.output_text.trim()) return payload.output_text;
  if (Array.isArray(payload.output)) {
    const messageTexts = [];
    const fallbackTexts = [];
    for (const item of payload.output) {
      const isReasoningItem = item?.type === 'reasoning';
      if (Array.isArray(item?.content)) {
        for (const c of item.content) {
          if (typeof c?.text !== 'string') continue;
          const isReasoningPart = isReasoningItem || c?.type === 'reasoning_text' || c?.type === 'summary_text';
          if (!isReasoningPart && (item?.type === 'message' || c?.type === 'output_text' || c?.type === 'text' || !item?.type)) {
            messageTexts.push(c.text);
          }
          fallbackTexts.push(c.text);
        }
      }
    }
    if (messageTexts.length) return messageTexts.join('\n');
    if (fallbackTexts.length) return fallbackTexts.join('\n');
  }
  if (Array.isArray(payload.choices) && typeof payload.choices[0]?.message?.content === 'string') {
    return payload.choices[0].message.content;
  }
  if (Array.isArray(payload.candidates)) {
    const parts = payload.candidates[0]?.content?.parts;
    if (Array.isArray(parts)) {
      const outputTexts = parts
        .filter((p) => p?.thought !== true && typeof p?.text === 'string')
        .map((p) => p.text);
      if (outputTexts.length) return outputTexts.join('\n');
      return parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('\n');
    }
  }
  if (Array.isArray(payload.content)) {
    return payload.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n');
  }
  return '';
}

export function createVlmAnalysisHost({ sessions, assertPublicProviderEndpoint, fetchImpl, log = () => {} }) {
  function listCandidates(sessionHash) {
    const defaultProviderId = sessions.defaultProviderId(sessionHash);
    const out = [];
    for (const provider of sessions.providerConfigs(sessionHash)) {
      if (!provider.enabled) continue;
      const credentialConfigured = sessions.credentialStatus(sessionHash, provider.providerId).configured;
      for (const model of provider.models) {
        if (model.category !== 'reasoning_multimodal' || !model.enabled || model.requiresProtocolReview) continue;
        const operationProfileId = model.operationProfileId || defaultReasoningOperationProfileForProvider(provider.profileId);
        const authStrategy = model.authStrategy || defaultReasoningAuthStrategy(operationProfileId, provider.profileId);
        out.push({
          id: `${provider.providerId}:${model.localModelId}`,
          label: `${model.displayName || model.remoteModelId} · ${provider.name}`,
          providerId: provider.providerId,
          providerName: provider.name,
          providerProfileId: provider.profileId,
          baseUrl: provider.baseUrl,
          localModelId: model.localModelId,
          remoteModelId: model.remoteModelId,
          operationProfileId,
          authStrategy,
          credentialConfigured,
          activeForTools: Boolean(model.activeForTools),
          defaultProvider: provider.providerId === defaultProviderId,
        });
      }
    }
    return out.sort((a, b) => (
      Number(b.credentialConfigured) - Number(a.credentialConfigured)
      || Number(b.activeForTools) - Number(a.activeForTools)
      || Number(b.defaultProvider) - Number(a.defaultProvider)
      || a.label.localeCompare(b.label, 'zh-CN')
    ));
  }

  return {
    listChoices(sessionHash) {
      const candidates = listCandidates(sessionHash);
      return {
        status: 200,
        body: {
          schemaVersion: 'vlm-model-choices-1',
          ok: true,
          choices: candidates.map(({ baseUrl: _b, defaultProvider: _d, ...choice }) => choice),
        },
      };
    },
    async analyze(sessionHash, body) {
      const task = body?.task;
      if (
        task !== 'template-rig-calibration'
        && task !== 'pose-cross-structure-audit'
        && task !== 'prompt-review-optimize'
        && task !== 'slot-topology-alignment'
        && task !== 'pose-result-audit'
      ) {
        return { status: 400, body: { ok: false, code: 'VLM_TASK_INVALID' } };
      }
      const rawImages = Array.isArray(body?.images) ? body.images : [];
      if (rawImages.length === 0 || rawImages.length > MAX_IMAGES) {
        return { status: 400, body: { ok: false, code: 'VLM_IMAGES_INVALID' } };
      }
      const images = [];
      for (const item of rawImages) {
        const pngBase64 = item?.pngBase64;
        if (typeof pngBase64 !== 'string' || !pngBase64 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(pngBase64)) {
          return { status: 400, body: { ok: false, code: 'VLM_IMAGES_INVALID' } };
        }
        const byteLen = Buffer.byteLength(pngBase64, 'base64');
        if (byteLen <= 0 || byteLen > MAX_IMAGE_BYTES) {
          return { status: 400, body: { ok: false, code: 'VLM_IMAGE_TOO_LARGE' } };
        }
        images.push({ label: typeof item?.label === 'string' ? item.label.slice(0, 80) : 'image', pngBase64 });
      }

      const candidates = listCandidates(sessionHash).filter((c) => c.credentialConfigured);
      if (!candidates.length) {
        return { status: 200, body: { ok: false, code: 'VLM_NOT_CONFIGURED' } };
      }
      let chosen = (typeof body?.modelId === 'string' && candidates.find((c) => c.id === body.modelId || c.remoteModelId === body.modelId))
        || candidates[0];
      const credential = sessions.readCredential(sessionHash, chosen.providerId);
      if (!credential) {
        return { status: 200, body: { ok: false, code: 'VLM_CREDENTIAL_REQUIRED' } };
      }

      const operation = reasoningOperationForProfile(chosen.operationProfileId, {
        providerProfileId: chosen.providerProfileId,
        authStrategy: chosen.authStrategy,
        remoteModelId: chosen.remoteModelId,
      });
      let target;
      try {
        target = buildAuthHeadersAndUrl(chosen.baseUrl, chosen.providerProfileId, operation, credential);
        const checkUrl = new URL(target.url.toString());
        checkUrl.search = '';
        await assertPublicProviderEndpoint(checkUrl);
      } catch {
        return { status: 400, body: { ok: false, code: 'VLM_ENDPOINT_INVALID' } };
      }

      const prompt = task === 'template-rig-calibration'
        ? buildRigCalibrationPrompt(body?.context)
        : task === 'pose-cross-structure-audit'
          ? buildCrossStructureAuditPrompt(body?.context)
          : task === 'slot-topology-alignment'
            ? buildSlotTopologyAlignmentPrompt(body?.context)
            : task === 'pose-result-audit'
              ? buildPoseResultAuditPrompt(body?.context)
              : buildPromptReviewOptimizePrompt(body?.context);
      const upstreamPayload = buildMultimodalPayload(chosen.operationProfileId, chosen.remoteModelId, prompt, images);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), VLM_TIMEOUT_MS);
      try {
        let res = await fetchImpl(target.url.toString(), {
          method: 'POST',
          headers: target.headers,
          body: JSON.stringify(upstreamPayload),
          signal: controller.signal,
          redirect: 'error',
        });
        // Reasoning models (e.g. GPT-5/6, o-series, or proxied models on DMXAPI) may reject `/responses`
        // multimodal `input_image` or reject `temperature: 0.1` / `response_format` on `/chat/completions` with 400/404.
        if (!res.ok && (res.status === 400 || res.status === 404) && chosen.operationProfileId === 'openai.responses.v1') {
          const chatOp = reasoningOperationForProfile('openai.chat-completions.v1', {
            providerProfileId: chosen.providerProfileId,
            authStrategy: chosen.authStrategy,
            remoteModelId: chosen.remoteModelId,
          });
          const chatTarget = buildAuthHeadersAndUrl(chosen.baseUrl, chosen.providerProfileId, chatOp, credential);
          const chatCheckUrl = new URL(chatTarget.url.toString());
          chatCheckUrl.search = '';
          await assertPublicProviderEndpoint(chatCheckUrl);
          const chatPayload = buildMultimodalPayload('openai.chat-completions.v1', chosen.remoteModelId, prompt, images, { compatFallback: true });
          const chatRes = await fetchImpl(chatTarget.url.toString(), {
            method: 'POST',
            headers: chatTarget.headers,
            body: JSON.stringify(chatPayload),
            signal: controller.signal,
            redirect: 'error',
          });
          if (chatRes.ok) {
            res = chatRes;
            chosen = { ...chosen, operationProfileId: 'openai.chat-completions.v1' };
          }
        } else if (!res.ok && res.status === 400 && (chosen.operationProfileId === 'openai.chat-completions.v1' || chosen.operationProfileId === 'gemini.generate-content.v1beta')) {
          const fallbackPayload = buildMultimodalPayload(chosen.operationProfileId, chosen.remoteModelId, prompt, images, { compatFallback: true });
          res = await fetchImpl(target.url.toString(), {
            method: 'POST',
            headers: target.headers,
            body: JSON.stringify(fallbackPayload),
            signal: controller.signal,
            redirect: 'error',
          });
        }
        if (!res.ok) {
          log({ event: 'vlm-upstream-http-error', status: res.status, modelId: chosen.remoteModelId });
          return { status: 200, body: { ok: false, code: 'VLM_UPSTREAM_HTTP_ERROR', httpStatus: res.status } };
        }
        const jsonBody = await res.json();
        const text = readTextFromVlmResponse(chosen.operationProfileId, jsonBody);
        const parsed = extractFirstJsonObject(text);
        if (!parsed) {
          return { status: 200, body: { ok: false, code: 'VLM_RESPONSE_NOT_JSON' } };
        }
        const normalizedData = task === 'prompt-review-optimize'
          ? normalizePromptReviewResult(parsed)
          : task === 'pose-result-audit'
            ? normalizePoseResultAudit(parsed)
            : parsed;
        if (!normalizedData) {
          return { status: 200, body: { ok: false, code: 'VLM_RESPONSE_NOT_JSON' } };
        }
        return {
          status: 200,
          body: {
            ok: true,
            modelId: chosen.remoteModelId,
            modelLabel: chosen.label,
            data: normalizedData,
          },
        };
      } catch (error) {
        log({ event: 'vlm-request-failed', code: String(error?.name ?? error?.code ?? 'error').slice(0, 80) });
        return {
          status: 200,
          body: { ok: false, code: error?.name === 'AbortError' ? 'VLM_TIMEOUT' : 'VLM_NETWORK_FAILED' },
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
