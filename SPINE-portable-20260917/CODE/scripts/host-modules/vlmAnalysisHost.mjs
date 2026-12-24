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
const VLM_TIMEOUT_MS = 60_000;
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
  const hasContactSheets = Boolean(context?.hasContactSheets) || parts.some((p) => typeof p?.tag === 'string');
  return [
    '你是资深 2D Spine 3.8 骨骼与角色分层美术总监。',
    hasContactSheets
      ? [
        '请结合随附的多张视觉图像与骨骼插槽元数据，精准核对并修正模板的骨架原型、人物朝向以及每个存疑/编号乱码切片的真实部位语义：',
        '- 图1 (idle-pose)：角色在待机基准帧组装后的完整姿态图，用于判断人物整体原型、朝向以及各切片穿戴在身上的真实解剖归属；',
        '- 图2及后续附图 (parts-contact-sheet-*)：拆解后的独立部件编号拼图矩阵，每个格子上方标有唯一编号 P01、P02…，格内是该切片未组装前的真实图像（对应下方列表中的 tag 字段）。',
        '请务必逐一比对编号拼图 P01..PN 的格内形状与图1整人对应位置（结合 slotName、boneName、parentBoneName 与 idlePos 坐标），重点纠正以下常见乱码与误标：',
        '1. 纯编号或无意义前缀切片（如 00z_*、h_*、znv*、nan*、tf*、aa*）：看图识别其真实部位（头 HEAD、前发 HAIR、后发 BACK HAIR、头盔 HELMET、领口 COLLAR、耳饰 L/R EARRING、胡须 BEARD、躯干 TORSO、肩甲 L/R SHLDR、大臂 L/R UP-ARM、小臂 L/R FOREARM、衣袖 L/R SLEEVE、手 L/R HAND、腰带 BELT、前下摆 FRONT HEM、裙摆 L/R SKIRT、腰甲 HIP GUARD、披风 CAPE、飘带 RIBBON、大腿 L/R THIGH、小腿 L/R SHIN、脚/靴 L/R FOOT、手持武器/酒杯/扇子/法杖/双刃 WEAPON）；',
        '2. 命名与实际图像不符的切片（如写着 xiashen 实际是胸甲 TORSO、写着 jiao 实际是小腿 SHIN、写着 fa 实际是耳坠 EARRING、写着 jian 实际是肩甲 SHLDR 而非刀剑 WEAPON）；',
        '3. 区分画面左右（L / R）与非待机替换帧（activeInIdle=false 时可用 ALT 前缀，如 ALT R HAND）。',
      ].join('\n')
      : '请结合提供的角色待机参考图与当前预标定部件列表，核对并修正模板的骨架原型、人物朝向和存疑部件语义。',
    '严格只输出一个合法 JSON 对象（不要输出任何解释文字），字段格式如下：',
    '{',
    '  "archetype": "humanoid" | "mounted_composite" | "quadruped_creature",',
    '  "facing": "right" | "left" | "front",',
    '  "partRoles": {',
    '    "<regionName>": {',
    '      "kind": "body" | "head" | "limb" | "ornament" | "weapon" | "mount" | "effect",',
    '      "anatomyRole": "head" | "face_swap" | "front_hair" | "back_hair" | "ornament" | "torso" | "shoulder_armor" | "cape" | "skirt" | "ribbon" | "l_upper_arm" | "l_forearm" | "l_hand" | "r_upper_arm" | "r_forearm" | "r_hand" | "l_thigh" | "l_shin" | "l_foot" | "r_thigh" | "r_shin" | "r_foot" | "weapon" | "mount" | "effect",',
    '      "label": "<12字符以内大写英文部位标签，如 HEAD, TORSO, COLLAR, L SHLDR, BACK HAIR, FRONT HEM, HIP GUARD, CAPE, RIBBON, L FOREARM, R HAND, WEAPON>"',
    '    }',
    '  },',
    '  "disabledSoftChainRegions": ["<被误判为柔体飘带但实际是四肢/骷髅/坐骑腿的regionName>"]',
    '}',
    '注意：partRoles 的键名必须填写原切片 regionName（不要把 P01 填进 label）；只需在 partRoles 中填写需要修正或命名原本不透明（乱码/纯数字）的部件；骷髅头饰/肩甲绝不能标成 PANTS 或 WEAPON。',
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
    `【是否附带独立武器参考】${hasWeaponReference ? '是（保留武器槽位）' : '否'}`,
    '',
    '【三类拓扑判定准则】',
    '1. 少了留空跳过（omittedRegions）：',
    '   - 仅允许从 canOmit=true 的非核心装饰/外层槽位中选择！严禁将 canOmit=false 的核心头/躯干/四肢手脚放入 omittedRegions；',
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
    '3. 刚好一致：若所有部件均 1:1 对应，omittedRegions 与 absorptions 均返回空数组 []。',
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
  const attachedImages = Array.isArray(context?.attachedImages)
    ? context.attachedImages.map((img, i) => `附图${i + 1}: ${String(img?.label ?? '').slice(0, 100)}`)
    : [];
  const hasPreviousAttempt = Boolean(context?.hasPreviousAttempt);
  const originalPrompt = typeof context?.originalPrompt === 'string' ? context.originalPrompt.slice(0, 6000) : '';

  return [
    '你是资深 2D Spine 骨骼动画角色换皮「视觉审稿与提示词优化总监」。',
    '系统已根据固定工程模板生成了即将发送给生图模型的中文提示词，但规则模板看不见图片里的具体视觉内容。',
    '请你仔细观察随附图片（按下方附图顺序排列），审核当前提示词是否存在因“看不见画面细节”而容易导致生图翻车的隐患。',
    '',
    '【重点视觉核查清单】',
    '1. 非标手持物/武器串扰：',
    '   - 若当前步骤要求角色双手空手（如无独立武器栏的三视图设定图、同姿势图），但参考图中角色手中握有或身旁带有具体器物（如毛笔、折扇、书卷、法杖、刀剑、提灯、乐器、雨伞等），必须点名该器物的具体外观（例如“原图右手握持的黑杆白毫毛笔”）严禁画入人物手中；',
    '   - 若当前步骤包含右侧独立武器栏或为「武器换形」，请点名武器的准确品类、造型特征与材质配色（防止毛笔/拂尘/折扇等被误画成普通刀剑）。',
    '2. 跨结构服饰/发型与槽位防重复（部件版重点）：',
    '   - 若为部件版（reskin-sheet-free / reskin-sheet），对照角色服装款式（如交领长袍、一体长裙、广袖、大披风、多层腰封、及腰长发/飘带）与图1画布上的大写部位标签，若存在容易在相邻槽位（如 TORSO 与 FRONT HEM/SKIRT/BELT、FOREARM 与 SLEEVE/HAND、SHIN/LEG 与长袍下摆/飘带）被重复绘制或截断的具体结构，补充针对该角色衣服颜色与剪裁的槽位边界说明。',
    '3. 左右不对称特征与头部朝向防翻转：',
    '   - 若角色存在明显左右不对称设计（单侧肩甲、衣襟交领方向、单侧马尾/发饰/耳坠、异色瞳、单边腰佩），或部件版 HEAD 须锁定同姿势图朝向，请显式点名左右特征归属以防镜像画反。',
    '4. 皮肤角色独特面部五官精准锁定（防模板串脸与防大众二次元萌脸同质化，全流程必查）：',
    '   - 仔细观察附图中「角色参考图」、「原始皮肤面部与画风锚点图」或「三视图设定图」里皮肤角色本人的面部五官细节；注意同姿势阶段的图1底图头部只是标示偏转朝向的无五官雕塑假人头（严禁把假人头球体或十字线画进成图，也严禁猜测或套用默认二次元模板脸）；',
    '   - 若皮肤角色具有鲜明的个性化五官特征——例如：大面积眼白配极小黑点瞳孔（三白眼/死鱼眼/凶狠白眼）、浓重黑眼圈或下眼袋阴影、粗黑倒八字浓眉与眉间川字竖纹、漫画风省略鼻梁（无鼻或极简点鼻）、紧抿平直或下撇嘴角、硬朗折角下颌、脸颊伤疤/刺青/胡须/纹面/眼罩等——必须在 visualGuidance 中逐项具象化点名保留，严禁生图模型擅自将其美化或同质化为普通大黑瞳高光二次元圆脸与常规鼻型。',
    '5. 修改要求具象化与上次结果找茬：',
    '   - 若用户填写了补充说明/修改要求，或附图中包含「上次生成结果图」，请对比目标皮肤参考图找出上次画错/遗漏（尤其是面部五官串脸失真）或需强化的具体视觉细节，转化为清晰、无歧义的中文绘制指令。',
    '6. 抠图底色相近边缘保护：',
    `   - 本次画布纯色背景为 ${backgroundColor || '纯色底'}；若角色局部配色与该背景色相接近，可提醒在该部位外缘保持清晰深色闭合勾线防止与背景粘连（严禁修改背景色号）。`,
    '7. 画风防洗白与头身比纠偏（仅当待审核原提示词包含【画风与比例锁定】时启用）：',
    '   - 对照附图中「角色参考图」或「原始皮肤面部与画风锚点图」的原始粗黑手绘漫画勾线、硬朗折角切面、硬边深黑重墨阴影块面、中低饱和复古色调与约 4 头身劲健比例；',
    '   - 若发现附图中已生成的设定图、同姿势图或上次结果图出现“平滑二次元化/洗白”倾向（如外轮廓黑线变细、发簇/衣褶折角变圆滑、硬边重墨暗部变柔和渐变、眉眼退化为萌系幼态圆脸大闪眼、头身比变成 2～3 头身短腿娃娃），请在 visualGuidance 中针对该角色的具体部位写出具象化纠偏指令，强制拉回原始画风锚点图的手绘硬边重墨质感。',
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
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
      },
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
        } else if (!res.ok && res.status === 400 && chosen.operationProfileId === 'openai.chat-completions.v1') {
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
