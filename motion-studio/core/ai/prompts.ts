// Carefully engineered prompts for all 4 authoring modes + visual self-review loop.
import type { RigProfile } from '../rig/types.ts';
import type { QaReport } from '../qa/gate.ts';
import type { MotionSpec } from '../motion-spec/types.ts';

function formatRigSummary(rig: RigProfile): string {
  const core = Object.entries(rig.roles).map(([role, idx]) => `${role}(#${idx})`).join(', ');
  const chains = rig.secondaryChains.map((c) => `${c.id}[${c.kind},${c.bones.length}骨]`).join(', ');
  return [
    `角色模板: ${rig.templateId} | 朝向: ${rig.facing} | 帧率: ${rig.fps}fps | 身高: ${rig.characterHeight.toFixed(0)}px | 骨盆高: ${rig.pelvisHeight.toFixed(0)}px`,
    `核心可控角色骨: ${core}`,
    `次级物理自动烘链(无需手K，仅通过 physics 参数调节): ${chains || '无'}`,
    `SA引擎挂点骨(编译器自动同步，勿乱改): ${rig.anchors.map((a) => a.name).join(', ') || '无'}`,
  ].join('\n');
}

export const SYSTEM_MOTION_DESIGNER = `你是一位资深 2D 游戏 Spine 3.8 骨骼动画导演，专精三国/国风横版卡牌战斗动作（打击感、预备蓄力、爆发极值、顿帧 hitstop、缓冲收招、次级跟随与循环无缝衔接）。
你的输出会被直接编译成 Spine 3.8.75 二进制 .skel 供 Unity SA 游戏客户端运行。

硬规则：
1. 坐标系为 Spine y-up（向右 +X，向上 +Y，逆时针旋转为正角度 +deg）。
2. 所有 rotDeg / tx / ty 都是相对 setup pose 的局部增量（在「动作变体」模式中是叠加在原动作时间重映射曲线上的附加增量！）。
3. 严禁控制 root 根骨移动（战斗原地动作），整体起伏/前倾通过 pelvis（bone2）的 tx/ty/rotDeg 完成。
4. 头发、裙摆、衣袖、拂尘尾毛等次级链由物理引擎自动烘焙，你只需通过 physics 数组微调弹性/阻尼/滞后/微风，不要试图给它们编关键帧。
5. 严格遵守 SA 游戏约定：不添加 Spine Event，时长合理（一般 0.4s~3.5s），loop=true 时首尾姿势必须自然闭合。
6. 严格只输出符合 JSON Schema 的 JSON，不要输出 markdown 代码块或多余文字。`;

export function buildVariantPrompt(args: {
  rig: RigProfile;
  baseAnimName: string;
  baseSummary: string;
  userPrompt: string;
  duration: number;
  loop: boolean;
}): string {
  return [
    `任务模式：【改现有动作变体】（在保留原动作变形 deform/槽位/细节基础上，输出明显可感知的 MotionPatch 增量修改）`,
    formatRigSummary(args.rig),
    ``,
    args.baseSummary,
    ``,
    `用户修改要求：${args.userPrompt}`,
    `当前参考时长：${args.duration.toFixed(3)}s | 循环：${args.loop}`,
    ``,
    `请输出 MotionPatch JSON：`,
    `- 可通过 newDuration + timeWarp（首尾对齐 [0..原时长] -> [0..新时长]）重塑蓄力/爆发/顿帧/收招节奏；`,
    `- 通过 poseDeltas（startTime/endTime 时间窗平滑钟形叠加）加大或改变躯干/手臂/武器/腿部的发力与姿势幅度，让变体和原版肉眼明显不同；`,
    `- 通过 physics 调整拂尘/头发/衣袖/裙摆的弹性、滞后与风感；`,
    `- 注意不要在变体模式填写 replaceKeyposes（以免丢掉原动作的细微韵律），用 timeWarp + poseDeltas + physics 即可！`,
    `- 图片说明：附带了原动作关键拍点渲染拼图，请结合角色外观、拂尘/武器长度和朝向来决定角度增减方向。`,
  ].join('\n');
}

export function buildRetargetPrompt(args: {
  sourceTemplateId: string;
  sourceAnimName: string;
  targetRig: RigProfile;
  retargetedSpec: MotionSpec;
  userPrompt: string;
}): string {
  return [
    `任务模式：【跨模板动作迁移适配】`,
    `源模板/动作：${args.sourceTemplateId} · ${args.sourceAnimName}`,
    formatRigSummary(args.targetRig),
    ``,
    `程序已完成基础骨骼映射、朝向镜像和骨盆比例缩放（时长 ${args.retargetedSpec.duration.toFixed(2)}s，loop=${args.retargetedSpec.loop}）。`,
    `当前关键帧采样摘要：\n${args.retargetedSpec.keyposes.slice(0, 12).map((k) => `t=${k.time.toFixed(2)}s ${k.bones.slice(0, 10).map((b) => `${b.role}:${b.rotDeg}`).join(' ')}`).join('\n')}`,
    ``,
    `用户补充要求：${args.userPrompt || '自然适配目标角色武器握持、重心和节奏，避免穿模与脚滑'}`,
    ``,
    `附带了【源动作 vs 初迁目标动作】上下对比拼图。请输出 MotionPatch JSON（使用 poseDeltas + 可选 timeWarp/physics）修复武器角度、穿模、重心失衡、手臂伸展和收招节奏。`,
  ].join('\n');
}

export function buildTextToMotionPrompt(args: {
  rig: RigProfile;
  actionName: string;
  loop: boolean;
  targetDuration: number;
  idleSummary: string;
  userPrompt: string;
}): string {
  return [
    `任务模式：【从文字新建全新 Spine 动作】`,
    formatRigSummary(args.rig),
    ``,
    `目标动作名：${args.actionName} | 循环：${args.loop} | 建议时长：约 ${args.targetDuration.toFixed(2)}s`,
    `角色默认待机参考（用于理解该骨架的正负旋转方向与常规幅度）：\n${args.idleSummary}`,
    ``,
    `用户动作描述：${args.userPrompt}`,
    ``,
    `创作要求：`,
    `1. 遵循动画十二原则，用 beats 划清阶段（如 anticipation 蓄力 → burst 爆发 → impact 极值/打击 → hitstop 顿帧 → follow_through 缓冲 → recover 回收）。`,
    `2. keyposes 数量建议 6~12 个，涵盖首帧 (t=0) 和末帧 (t=duration)；loop=true 时首尾核心骨骼 rotDeg/tx/ty 完全一致。`,
    `3. 旋转幅度大胆但合理：躯干前倾/后仰 ±10°~30°，挥击手臂 ±35°~95°，武器根骨配合挥砍弧线 ±30°~110°，下蹲 pelvis ty 可达 -8~-22px、起跳 +15~+45px。`,
    `4. 2D 纸片切片没有背面原画，避免要求 360° 转身翻滚，改用清晰剪影与强节奏表达气势。`,
    `5. 附带了目标角色默认站姿/待机拼图，请观察其武器位置与朝向后输出完整 MotionSpec JSON。`,
  ].join('\n');
}

export function buildVideoToMotionPrompt(args: {
  rig: RigProfile;
  actionName: string;
  loop: boolean;
  clipDuration: number;
  frameCount: number;
  userPrompt: string;
  idleSummary: string;
}): string {
  return [
    `任务模式：【参考视频转 Spine 动作】`,
    formatRigSummary(args.rig),
    ``,
    `目标动作名：${args.actionName} | 循环：${args.loop} | 视频片段时长：${args.clipDuration.toFixed(2)}s | 附带均匀采样帧数：${args.frameCount}`,
    `角色默认待机参考：\n${args.idleSummary}`,
    `用户补充要求：${args.userPrompt || '忠实还原参考视频的节奏、重心起伏、挥臂/武器轨迹与起承转合，适配为该角色的 2D 游戏战斗动作'}`,
    ``,
    `请仔细观察附带的【参考视频带时间戳连环画拼图】以及【目标角色站姿图】：`,
    `1. 识别每个关键时间点的身体重心、躯干倾角、头部仰俯、前/后手臂与腿部开合、武器挥动方向与弧度；`,
    `2. 纠正侧视角下可能产生的遮挡和左右肢体交叉误判；`,
    `3. 用 6~14 个 keyposes 还原动作核心曲线，配合 sharpIn/sharpOut/anticipate/overshoot 缓动增强打击感；`,
    `4. 输出完整 MotionSpec JSON，beats 写清对应的视频时间段动作阶段，physics 匹配运动烈度。`,
  ].join('\n');
}

export function buildVisualReviewPrompt(args: {
  round: number;
  maxRounds: number;
  mode: MotionSpec['sourceMode'];
  spec: MotionSpec;
  qa: QaReport;
  userPrompt: string;
}): string {
  const qaText = args.qa.findings.length
    ? args.qa.findings.map((f) => `- [${f.severity}] ${f.code}: ${f.message}`).join('\n')
    : '- 全部程序硬体检项通过';

  return [
    `任务模式：【多模态视觉审片闭环 · 第 ${args.round}/${args.maxRounds} 轮】`,
    `当前动作：${args.spec.name}（模式 ${args.mode}，时长 ${args.spec.duration.toFixed(2)}s，loop=${args.spec.loop}）`,
    `用户目标：${args.userPrompt}`,
    ``,
    `程序硬体检结果（评分 ${args.qa.score}/100）：`,
    qaText,
    `指标：loop旋转差=${args.qa.metrics.loopRotErrDeg}° | loop位移差=${args.qa.metrics.loopPosErrPx}px | 脚穿透=${args.qa.metrics.maxFootPenetrationPx}px | 脚滑步=${args.qa.metrics.maxFootSlidePx}px | 挂点同步=${args.qa.metrics.anchorPresentCount}/${args.qa.metrics.anchorExpectedCount}`,
    ``,
    `请检查附带的双层诊断拼图（上排纯角色成片、下排骨骼/地面基准线/武器轨迹；如有对照则为原版或源视频）：`,
    `1. 是否存在明显穿模、肢体反折、武器挥向错误、重心失衡、漂浮/穿地、循环首尾跳帧或节奏平淡僵硬；`,
    `2. 对照用户目标，变化/还原度是否足够清晰、有游戏上线水准；`,
    `3. 若整体已可进游戏用（score >= 86 且无 error），设 gameReady=true 且 patch=null；`,
    `4. 若仍需改进，给出具体 issues 并附带一个精准的 patch（poseDeltas / timeWarp / physics / 必要的 replaceKeyposes）用于下一轮修正。`,
    `注意：严格只输出 ReviewReport JSON。`,
  ].join('\n');
}
