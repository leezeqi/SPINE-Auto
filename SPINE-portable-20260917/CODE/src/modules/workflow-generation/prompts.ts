import { isReskinOutputKind, type ReskinOutputKind } from './reskinReferenceShapes.ts';
import { PROMPT_SOURCES } from './promptSources.ts';
import type { FrozenWorkflowGeneration, SplitRichness, WorkflowReference } from './contracts';
export const STYLE_LOCK_PROMPT = PROMPT_SOURCES.style;
export const SPLIT_RICHNESS_LABELS: Record<SplitRichness, string> = { basic: '基础拆件', standard: '标准拆件', detailed: '精细拆件', strong: '强力档' };
export const WORKFLOW_REFERENCE_PURPOSES = {
  '角色内容': '只参考脸部、体型比例、发型、肤色、眼睛与发色等角色特征；不带入姿态、画风、服装装备和背景。',
  '画风': '只参考兼容的线条、形体概括、铺色、明暗和质感；不覆盖固定画风，不复制人物和具体内容。',
  '姿态': '只参考姿势、视角和动作关系；不复制角色、服装、装备、画风和背景。',
  '服装装备': '只参考服装、护甲、饰品和装备设计；适配目标角色，不替换身份、姿态、画风和背景。',
} as const;
export type WorkflowReferencePurpose = keyof typeof WORKFLOW_REFERENCE_PURPOSES;
export const WORKFLOW_REFERENCE_RULE_VERSION = 'contract-4.8.1-reference-purpose-1';
export function splitPrompt(richness: SplitRichness = 'standard', scope: 'include' | 'separate' = 'include'): string {
  let text: string = PROMPT_SOURCES[richness];
  if (!text) throw new Error('WORKFLOW_SPLIT_RULE_INVALID');
  if (scope === 'separate') {
    if (richness === 'strong') text = text
      .replace('back equipment, and complete weapons where these structures actually exist.', 'back equipment where these structures actually exist.')
      .replace('hair, cape and back gear expand outward from their original attachment areas; weapons move farther toward the outer sides.', 'hair, cape and back gear expand outward from their original attachment areas.')
      .replace('Keep each original handheld weapon or prop complete and separate. Preserve the exact number, proportions and design of weapons and back equipment.', 'Omit original handheld weapons and props from this sheet, while reconstructing the character areas they occluded. Preserve the exact number, proportions and design of back equipment.');
    else text = text.replace('Keep original handheld weapons or props whole and separate, including both dual-wielded instances.', 'Omit handheld weapons and props from this sheet, while completing the character areas they occluded; leave them for the separate weapon step.');
  }
  return text;
}
const PURPOSE_ALIASES: Readonly<Record<string, WorkflowReferencePurpose>> = {
  '角色内容': '角色内容',
  'character-content': '角色内容',
  character: '角色内容',
  content: '角色内容',
  '画风': '画风',
  'art-style': '画风',
  style: '画风',
  '姿态': '姿态',
  pose: '姿态',
  '服装装备': '服装装备',
  'costume-equipment': '服装装备',
  costume: '服装装备',
  clothing: '服装装备',
  equipment: '服装装备',
};
type ReferenceDimension = 'identity' | 'style' | 'pose' | 'costume';
const PURPOSE_PROMPTS: Record<WorkflowReferencePurpose, { dimension: ReferenceDimension; aspect: string }> = {
  '角色内容': { dimension: 'identity', aspect: 'identity and physical character traits such as facial features, body shape and proportions, hairstyle, skin tone, eye color, hair color and distinguishing physical details' },
  '画风': { dimension: 'style', aspect: 'compatible rendering traits such as line treatment, shape simplification, color application, shading and texture finish, while the fixed project style remains authoritative' },
  '姿态': { dimension: 'pose', aspect: 'pose, viewpoint and action relationships' },
  '服装装备': { dimension: 'costume', aspect: 'clothing, armor, accessories and equipment design, construction, materials, ornament relationships and their intended colors, adapted to the target character' },
};
const FORBIDDEN_DIMENSIONS: Record<ReferenceDimension, string> = {
  identity: 'character identity, facial features, body shape and proportions, hairstyle, skin tone, eye color, hair color or other physical traits',
  style: 'rendering style, linework, shading or texture treatment',
  pose: 'pose, viewpoint or action relationships',
  costume: 'clothing, armor, accessories, equipment or their subject-specific colors',
};
const ROLE_PROMPTS = {
  'generated-character': "is the authoritative source for the target character's identity and existing visual design, including face, body proportions, hairstyle, costume, equipment, colors and distinguishing details; preserve it except for aspects explicitly changed by the current user instruction",
  'weapon-reference': 'use only the selected weapon shape, structure, materials, ornament relationships and intended colors; it must not supply character identity, pose, rendering style, background or composition',
  'template-export-layout': "use only component categories, grouping, arrangement, relative positions, orientation, separation and variation structure; it must not supply the template character's identity, face, body proportions, hairstyle, costume, equipment, colors or rendering style",
  'parent-image': 'use as the correction target and preserve every aspect outside the current correction, including its original character binding',
} as const;
const TEMPLATE_POSE_PROMPT = 'use only the pose, viewpoint and action relationships; do not copy or infer character identity, face, body proportions, hairstyle, costume, accessories, equipment, rendering style, subject-specific colors, background or composition';
/** One-click reskin: structured Chinese prompts for every reskin output kind. */
const RESKIN_ROLE_PROMPTS = {
  'reskin-parts-sheet': '待重绘的部件排版底图：均匀纯色背景上的每一块独立图形对应游戏角色的一个身体、服装或武器部件，位置、尺寸与外轮廓固定不变（仅头部部件可根据新发型改变自身外轮廓），不得移动、合并、新增或删减任何部件，保持相同的均匀纯色背景；轮廓内部的全部内容均需重绘为新角色外观',
  'reskin-target-character': '目标角色参考图：提取该角色的身份与外观特征（脸型、眼睛、眉形、表情、发型发色、肤色，以及服装的配色、材质、花纹与配饰），绘制到图1对应的部件上；不要照搬其姿势、构图、背景或整体外轮廓',
  'reskin-assembly-guide': '拼装结构示意底图：仅展示图1各个部件如何拼合成完整角色以及哪一块是承载面部的头部部件，不提供任何外观、服饰或配色',
  'reskin-mannequin-guide': '无服装解剖骨骼人偶姿态底图：仅展示精确的关节位置、肢体角度、前后远近层次（冷色为远侧肢体、暖色为近侧肢体）、头部倾斜度、3D鼻楔/耳朵/下颌朝向、3/4面部十字线、地面线与构图落位；仅严格对齐其姿态、头部朝向与关节位置，严禁把人偶球体或胶囊管画进成图',
  'reskin-style-anchor': '原始皮肤角色面部与画风特写锚点图：严格锁定该皮肤原图中角色的面部五官细节（脸型轮廓、眼型及眼白与瞳孔大小比例、眼袋黑眼圈阴影、眉形与眉间纹、鼻部画法或省略鼻、嘴型神态、面部伤疤/印记）以及粗黑勾线粗细、硬朗折角笔触与硬边色块明暗质感；仅对齐五官神态与画风渲染质感，不复制其姿势、排版或构图',
  'reskin-design-sheet': '已确认的目标角色三视图设定图（正面、侧面、背面，右侧若有独立武器也一并展示）：从三视图中提取角色的脸型、眼睛、眉形、表情、发型发色、肤色以及服装的配色、材质、花纹与配饰，应用到图1对应的部件上；不要照搬三视图的站姿、构图、背景或外轮廓',
  'reskin-pose-image': '同姿势角色图：与图1各部件拼装姿态及取景完全一致的目标角色图；图1的每个部件都一一对应该图中的同一身体区域，请从该图的对应区域提取面部、头发、服装配色、材质、花纹与衣褶细节，忽略其背景',
  'reskin-part-reference': '用户上传的局部修改参考图：仅用于参考用户要求调整的造型细节、花纹、配色或材质，不要照搬其构图、背景或其他无关内容',
  'reskin-target-weapon': '武器参考图：目标角色所持武器，严格提取其武器种类、造型结构、长宽比例、材质、配色与纹饰，忽略其背景与任何手部',
  'reskin-target-companion': '用户上传的坐骑/魂体/副主体参考图：提取该独立坐骑、守护魂体或伴生生物的物种外形、头部神态、毛羽鳞甲、鞍具甲胄、灵体气焰、配色、材质与纹饰细节，绘制到图1对应的副主体部件上；不要照搬其原图姿势、构图或背景',
  'reskin-weapon-canvas': '新武器空白定位画布：在均匀纯色背景上，仅有一个浅色微暗圆环标记手部握持位置、一条浅色微暗直线标记武器指向与旧武器长度；圆环与直线仅作定位引导，绘制时直接覆盖它们，严禁把引导圆环或引导直线本身画出来，并保持相同的均匀纯色背景',
} as const;
/** Role wording that differs by request: in a weapon request the character images supply only the weapon; in a design request, the whole character. */
const RESKIN_KIND_ROLE_PROMPTS: Partial<Record<string, Partial<Record<keyof typeof RESKIN_ROLE_PROMPTS, string>>>> = {
  'reskin-design': {
    'reskin-target-character': '目标角色参考图：绘制同一名角色，1:1 严格还原其独特面部五官（脸型下颌折角、眼型及眼白与瞳孔大小比例、眼袋黑眼圈、眉形与眉间纹、鼻部画法或漫画省略鼻、嘴型表情、面部伤疤/印记，严禁改成普通大黑瞳二次元萌脸）、发型发色、肤色、身材比例，以及服装剪裁、配色、材质、花纹与配饰；忽略原图背景',
    'reskin-part-reference': '用户上传的设计调整参考图：在保持图1目标角色身份不变的前提下，按要求融合该参考图中的服饰、发型、武器道具、配色或材质细节；忽略其背景',
  },
  'reskin-pose': {
    'reskin-assembly-guide': '去掉武器且已转为无彩色灰阶素描的模板姿态底图（头部已替换为Q版无五官雕塑假人头，用3/4面部十字线与鼻楔标示头部朝向，躯干、手臂、手掌手指与双脚完整保留灰阶结构）：严格复制其站姿动作、肩宽、手臂手腕与双手屈指/握持手势、躯干3/4朝向、头部偏转与视线方向、双脚落位及画面大小；严禁把假人头球体、十字线、灰阶底色或旧模板衣纹花纹画进成图，全身服装、长相、配色与材质必须100%重绘为图2目标角色唯一完整人物',
    'reskin-pose-image': '待局部修改的当前同姿势基线图：作为本次局部微调的底本，除【补充说明与槽位约束】明确点名修改的部位外，其余已画对的面部五官、脸型比例、表情、发型连接、服装剪裁、配色、手型与落位均须原样保留，严禁推倒重画未点名区域',
    'reskin-design-sheet': '已确认的目标角色三视图设定图：绘制该角色本人，完整保留其脸型、眼睛（含眼白与瞳孔比例及眼袋阴影）、眉形、鼻部画法、嘴巴、面部表情、发型发色、肤色、手型与手指样式、鞋靴及全身服装（若设定图旁有独立武器栏，仅参考人物三视图，忽略旁边单独武器）',
    'reskin-target-companion': '用户上传的坐骑/魂体/副主体参考图：作为本次重绘坐骑、守护魂体或伴生生物外观的唯一造型真值，1:1 忠实还原其物种外形、头部与神态、冠角鬃毛/发饰、躯干甲具/鞍具、四肢/双翼/灵体气焰、配色与材质细节（忽略原图姿势与背景，严禁在画面中添加骑手或人类主角）',
    'reskin-part-reference': '用户上传的同姿势调整参考图：在严格锁定图1姿势与落位的前提下，参照该图调整所要求的外观、脸部、发型、服饰或细节；忽略其背景',
    'reskin-style-anchor': '用户提供的原始皮肤角色面部与画风特写锚点图：角色的面部五官特征（脸型与下颌固有圆润或折角轮廓、眼型及眼白与瞳孔大小比例、黑眼圈眼袋、眉形与眉间纹、鼻子有无、嘴型神态、面部疤痕/印记）以及手绘勾线笔触与色块质感均以该皮肤原图特写为最高准则（设定图中明确要求修改的项除外），严禁脱离原图拉长下巴或套用大众模板脸；严禁照搬该原图的站姿、身体朝向或手持武器',
  },
  'reskin-pose-master': {
    'reskin-mannequin-guide': '无服装解剖骨骼人偶底图：将所有关节（头、颈、肩、肘、腕、骨盆、膝、踝、脚）、全身头身比例落位以及Q版假人头鼻楔/耳朵/十字线朝向严格锁定对齐到图1，严禁画出人偶球体、胶囊体或灰块，严禁在人偶上方或背后叠画双层肩膀、多余手臂或第二个人物',
    'reskin-pose-image': '待局部修改的当前同姿势基线图：作为本次局部微调的底本，除【补充说明与槽位约束】明确点名修改的部位外，其余已画对的面部五官、脸型比例、表情、发型连接、完整服装轮廓、配色、手型与落位均须原样保留，严禁推倒重画未点名区域',
    'reskin-design-sheet': '已确认的目标角色三视图设定图：100% 提取其中的固有脸型比例、五官表情、发型发长、完整服装外轮廓（如长裙、广袖、披风或飘带）、配色、材质、手型与鞋靴；忽略右侧任何独立武器展示栏',
    'reskin-target-character': '权威目标角色参考图：100% 提取其中的固有脸型比例、五官表情、发型发长、完整服装外轮廓、配色、材质、手型与鞋靴；忽略原图站姿与背景',
    'reskin-part-reference': '用户上传的额外调整参考图：在严格锁定图1骨骼姿势的前提下应用所要求的服饰/发型/细节调整',
    'reskin-style-anchor': '用户提供的原始皮肤角色面部与画风特写锚点图：角色的面部五官细节（固有短圆或折角脸型比例、眼白与瞳孔比例、眼袋阴影、眉形、鼻部有无、嘴型神态与面部印记）以及手绘勾线笔触与色块明暗质感均以该皮肤原图为最高准则，严禁擅自拉长下颌；严禁照搬该原图的站姿、朝向或手持武器',
  },
  'reskin-appendages': {
    'reskin-parts-sheet': '中性灰底带标签连续柔体与武器画布：每列正上方印有大写标签（BACK HAIR 后发、CAPE 披风、L RIBBON 左飘带、R RIBBON 右飘带、WEAPON 武器），列内有浅色连接环与中轴引导线；在每列引导线上覆盖绘制 1 件从根部到末端 100% 完整不断裂的独立部件，严禁画出标签文字或引导线',
    'reskin-pose-image': '已确认的 2K 同姿势角色母版：后发、披风与飘带的线稿粗细、明暗、精确颜色、飘动走向与表面细节严格与之一致',
    'reskin-design-sheet': '已确认的三视图设定图（背/侧/正面及武器）：用于无缝补全被遮挡的连接根部与背面细节，并准确绘制武器',
    'reskin-target-character': '目标角色参考图：用于干净补全被遮挡的连接根部与武器细节',
    'reskin-target-weapon': '权威武器参考图：WEAPON 列严格按该图的形状、比例、配色与纹饰绘制',
    'reskin-part-reference': '用户上传的柔体/武器调整参考图',
  },
  'reskin-paperdoll': {
    'reskin-parts-sheet': '中性灰底姿态锚定解剖拆件画布：每个槽位正上方印有大写标签（HEAD、TORSO、SKIRT、L/R ARM、L/R LEG 等），角度与比例同姿势母版一致，已预置无遮挡像素并在旋转关节处绘有浅色圆弧衔接引导环；保持预置像素 100% 忠实不变，无缝补全被遮挡的胸腹/裙下区域，并将每个旋转关节端头延伸收圆为光滑半圆弧重叠端头，严禁画出标签文字或引导环',
    'reskin-pose-image': '权威 2K 同姿势角色母版：图1上的所有拆件拼回后必须在视觉上与该图 1:1 完全重合，不得改变可见衣褶、五官、颜色或比例',
    'reskin-design-sheet': '辅助三视图设定图：仅用于补全同姿势母版中被遮挡的胸腹、内袖、裙下双腿与鞋靴细节',
    'reskin-target-character': '辅助目标角色参考图：仅用于补全同姿势母版中被遮挡的隐藏区域',
    'reskin-part-reference': '用户上传的局部拆件调整参考图',
    'reskin-style-anchor': '同套拆件第 1 张已生成图：保持完全一致的配色、勾线与明暗质感',
  },
  'reskin-weapon': {
    'reskin-target-character': '目标角色参考图：仅从中提取角色手持武器的种类、造型、比例、材质、配色与纹饰；不要画出人物、手部、姿势、背景或构图',
    'reskin-design-sheet': '已确认的目标角色设定图：右侧单独绘制的物体即为武器，仅从中提取该武器的种类、造型、比例、材质、配色与纹饰，并仅根据人物三视图判断武器相对人体的尺寸；不要画出人物',
    'reskin-assembly-guide': '去掉旧武器的模板角色示意图：仅用于对照模板角色体型大小与手部握持方式，不提供任何外观样式',
  },
  'reskin-sheet-free': {
    'reskin-parts-sheet': '纯色背景上的带标签部件排版画布：每个槽位正上方印有大写部位标签（如 HEAD、TORSO、BELT、SKIRT、R SLEEVE、BACK HAIR、L HAND、L FINGERS、R FOOT），槽位内居中绘有浅色低对比度方位引导并留有充足空白边距。请在每个槽位浅色引导上绘制 1 个 100% 完整、独立、闭合轮廓的部件，四周保留纯色边距，严禁任何边缘触碰槽位边界被平切；干净补全所有被遮挡区域与旋转关节处的圆润重叠端头；带浅色手指线稿的握持手（HAND/FINGERS）保持握姿、前后分层与握点，手部粗细指型与手套/护甲按新角色重绘（不锁死原外轮廓、勿画武器）；其余未留白实心槽位保持原轮廓；严禁画出标签字母或浅色引导底色，严禁移动或合并槽位',
    'reskin-design-sheet': '权威三视图设定图（正、侧、背面及独立武器）：从中提取完整服装剪裁、背/侧面细节、配色、材质与画风；忽略其站姿与背景',
    'reskin-target-character': '权威目标角色参考图：从中提取完整服装剪裁、细节、配色、材质与画风；忽略其姿势与背景',
    'reskin-target-companion': '用户上传的权威坐骑/魂体/副主体参考图：作为该坐骑、守护魂体或伴生生物的外观真值，从中提取完整物种造型、甲具/鞍具/灵体纹饰、配色、材质与画风；忽略其原图姿势与背景',
    'reskin-pose-image': '与模板姿态/视角一致的同姿势角色图：各槽位的外观、朝向、叠压层次与透视缩短均与之对齐，同时将每个部件画成完整不裁切的独立单件（结合设定图补全被遮挡的胸口、腰部、背面与关节衔接端头）',
    'reskin-assembly-guide': '模板部位方位示意图：仅展示每个带标签槽位对应的身体位置与朝向，忽略原模板角色的长相、旧衣服与旧配色',
    'reskin-style-anchor': '原始皮肤角色面部与画风基准锚点图：HEAD 槽位五官特征（眼白与瞳孔比例、眼袋阴影、眉形、鼻部有无、嘴型与脸部印记）及全身粗黑勾线、硬朗折角笔触、硬边重墨色块质感均与之一致；仅对齐五官细节与画风质感，不复制其姿势或构图',
  },
  'reskin-exploded': {
    'reskin-design-sheet': '权威目标角色三视图设定图（正、侧、背面及右侧独立武器）：作为角色身份、整体轮廓、服装剪裁、配饰、配色、材质、身材比例与画风的唯一来源',
    'reskin-target-character': '权威目标角色参考图：作为角色身份、整体轮廓、服装剪裁、配饰、配色、材质、身材比例与画风的唯一来源',
    'reskin-target-weapon': '武器参考图：按该图精确的造型、比例、材质、配色与纹饰，将武器绘制为一件完整独立的拆件，忽略其背景与任何手部',
    'reskin-part-reference': '用户上传的拆件补充参考图：参照其完成所要求的拆件结构、服饰、武器或细节调整，忽略其背景',
  },
};

/** A weapon request with a weapon picture: the character pictures only show the character's size. */
const RESKIN_WEAPON_PICTURE_ROLE_PROMPTS: Partial<Record<keyof typeof RESKIN_ROLE_PROMPTS, string>> = {
  'reskin-target-character': '目标角色参考图：仅用于对照角色体型大小，不要从中提取任何武器造型或武器信息',
  'reskin-design-sheet': '已确认的目标角色设定图：仅用于对照角色体型大小，不要从中提取任何武器造型或武器信息',
};

/** A parts-sheet request with a pose image: the design sheet only fills in what the pose image does not show. */
const RESKIN_WITH_POSE_ROLE_PROMPTS: Partial<Record<keyof typeof RESKIN_ROLE_PROMPTS, string>> = {
  'reskin-design-sheet': '已确认的目标角色三视图设定图：仅用于补充同姿势图未露出的背面、另一只手、鞋履及被遮挡的服装结构；不要照搬其站姿、构图、背景或外轮廓',
  'reskin-target-companion': '用户上传的坐骑/魂体/副主体参考图：仅用于补充副主体同姿势图未露出的背面、被遮挡部位与细部纹饰；不要照搬其原图姿势、构图或背景',
};

/** Free-shape parts sheet with an approved pose image: the pose image is authoritative for every visible detail; the design sheet only fills in occluded/unseen parts. */
const RESKIN_FREE_WITH_POSE_ROLE_PROMPTS: Partial<Record<keyof typeof RESKIN_ROLE_PROMPTS, string>> = {
  'reskin-parts-sheet': '纯色背景上的带标签部件排版画布：在每个留白槽位内各画 1 个完整不断裂的闭合轮廓部件，四周不触碰槽位边界，补全被遮挡区域与圆润关节衔接端头；HEAD（头部）保持已预置的同姿势朝向（不带脖子和肩膀），HAND/FOOT 对齐手腕/脚踝锚点；带浅色手指线稿的握持手按图1握姿与分层、按新角色重绘手型材质（不锁死轮廓、勿画武器）；其余未留白实心槽位保持原轮廓；严禁画出上方标签字母或移动槽位',
  'reskin-pose-image': '权威已确认同姿势角色图：严格匹配可见外轮廓、精确头部/身体朝向、配色与服装剪裁',
  'reskin-design-sheet': '辅助三视图设定图：仅用于补全被遮挡区域以及 BK/ALT 背面/切换帧槽位（严禁把 HEAD 主头部翻转成设定图朝向）',
  'reskin-target-companion': '辅助坐骑/魂体/副主体参考图：仅用于补全副主体同姿势图中被遮挡区域、隐藏关节衔接端头与背面切换帧细节（保持同姿势图的精确朝向与配色）',
  'reskin-target-character': '辅助目标角色参考图：仅用于补全被遮挡细节（严禁把 HEAD 主头部翻转成原图朝向）',
};

const RESKIN_DESIGN_LEADING_WITH_POSE_ROLE_PROMPTS: Partial<Record<keyof typeof RESKIN_ROLE_PROMPTS, string>> = {
  'reskin-parts-sheet': '纯色背景上的带标签背面/侧面部件排版画布：在每个留白槽位内各画 1 个完整不断裂的闭合轮廓独立部件，四周不触碰槽位边界，补全被遮挡区域与圆润关节衔接端头；严禁把背面/侧面槽位画成正脸五官或正面胸甲，严禁画出上方标签字母或移动槽位',
  'reskin-design-sheet': '权威三视图设定图（背面/侧面视角最高权威）：严格对照其中对应背面或侧面视图的发型背面、发饰背面、后背衣领、披风/裙摆结构与服装剪裁绘制图1每个槽位',
  'reskin-target-companion': '权威坐骑/魂体参考图（背面/侧面视角最高权威）：严格对照该设定绘制图1每个背面/侧面部件',
  'reskin-pose-image': '辅助正面同姿势图（仅限对齐画风、线稿粗细、明暗质感与配色一致性）：严禁将其正面五官、正脸或前胸图案照搬到图1的背面/侧面槽位中',
  'reskin-target-character': '辅助目标角色参考图（仅限对齐画风与配色一致性）',
};

function isDesignLeadingWithPose(outputKind: string | undefined, roles: readonly string[]): boolean {
  if (outputKind !== 'reskin-sheet-free' && outputKind !== 'reskin-sheet') return false;
  const poseIdx = roles.indexOf('reskin-pose-image');
  if (poseIdx < 0) return false;
  const designIdx = roles.indexOf('reskin-design-sheet');
  const compIdx = roles.indexOf('reskin-target-companion');
  const leadIdx = designIdx >= 0 ? designIdx : compIdx;
  return leadIdx >= 0 && leadIdx < poseIdx;
}

/** Synchronizes the trailing solid background hex in a reskin prompt when an exact canvas color is known. */
export function syncReskinPromptBackgroundHex(prompt: string, backgroundColor?: string): string {
  if (!backgroundColor || !/^#[a-f0-9]{6}$/iu.test(backgroundColor)) return prompt;
  return prompt
    .replace(/统一使用均匀纯色\s*#[0-9a-f]{6}\s*背景/giu, `统一使用均匀纯色 ${backgroundColor} 背景`)
    .replace(/Uniform solid #[0-9a-f]{6} background\./giu, `Uniform solid ${backgroundColor} background.`);
}

/** Explicit prompt override ONLY when a template is explicitly calibrated as left-facing (right-facing is built into pose prompts). */
export function poseFacingOverridePrompt(facing?: 'right' | 'left' | 'front' | null): string {
  if (facing === 'left') {
    return '【强制朝向覆写】本模板为 3/4 朝左站姿：角色头部、面部视线、躯干透视与双脚鞋尖全部必须明确朝向画面左侧（严格对齐图1鼻楔、胸骨中线与朝左脚尖），严禁画成朝向画面右侧；即使参考图或三视图朝右也必须自然转绘朝左。';
  }
  return '';
}

export const REPAINT_MARKER_RE = /这次只重画这几个部件/u;
const REPAINT_MODIFY_RE = /这次只重画这几个部件，修改要求[：:]\s*\S+/u;
export const REPAINT_SCOPE_RE = /【本次重画槽位[：:]([^】]+)】/u;

export type FocusedRepaintContext = {
  isFocusedRepaint: boolean;
  hasRepaintEdit: boolean;
  scopedLabels: string;
  hasHeadSlot: boolean;
  hasTorsoSlot: boolean;
  hasHandOrFootSlot: boolean;
  hasSleeveOrClothSlot: boolean;
};

export function parseFocusedRepaintContext(
  outputKind: string | undefined,
  userPrompt: string,
  roles: readonly string[],
): FocusedRepaintContext {
  const isSheetKind = outputKind === 'reskin-sheet-free' || outputKind === 'reskin-sheet';
  const isFocusedRepaint = isSheetKind && REPAINT_MARKER_RE.test(userPrompt);
  if (!isFocusedRepaint) {
    return {
      isFocusedRepaint: false,
      hasRepaintEdit: false,
      scopedLabels: '',
      hasHeadSlot: true,
      hasTorsoSlot: true,
      hasHandOrFootSlot: true,
      hasSleeveOrClothSlot: true,
    };
  }
  const hasRepaintEdit = REPAINT_MODIFY_RE.test(userPrompt) || roles.includes('reskin-part-reference');
  const scopedLabels = REPAINT_SCOPE_RE.exec(userPrompt)?.[1]?.trim() ?? '';
  const hasHeadSlot = !scopedLabels || /\bHEAD\b/iu.test(scopedLabels);
  const hasTorsoSlot = !scopedLabels || /\bTORSO\b/iu.test(scopedLabels);
  const hasHandOrFootSlot = !scopedLabels || /\b(?:HAND|FINGERS|FNGR|FOOT|BOOT|HOOF)\b/iu.test(scopedLabels);
  const hasSleeveOrClothSlot = !scopedLabels || /\b(?:SASH|RIBBON|HEM|SKIRT|SKRT|BK-SKRT|IN-HEM|FR-HEM|CAPE|SLEEVE|BELT|HAIR|WING|TAIL)\b/iu.test(scopedLabels);
  return {
    isFocusedRepaint,
    hasRepaintEdit,
    scopedLabels,
    hasHeadSlot,
    hasTorsoSlot,
    hasHandOrFootSlot,
    hasSleeveOrClothSlot,
  };
}

/** The instruction of a reskin request in Chinese, naming each image by where it actually is among the references. */
export function reskinOperationPrompt(
  outputKind: ReskinOutputKind,
  roles: string[],
  hasStyleLock = false,
  repaintCtx?: FocusedRepaintContext,
  isMultiViewComposite = false,
  singleSecondaryView: 'back' | 'side_right' | 'side_left' | null = null,
): string {
  const image = (role: string) => `图${roles.indexOf(role) + 1}`;
  const has = (role: string) => roles.includes(role);
  if (outputKind === 'reskin-design') {
    const extra = has('reskin-part-reference') ? `参照用户补充参考图（${image('reskin-part-reference')}）完成所要求的细节调整，其余特征保持与${image('reskin-target-character')}一致。` : '';
    if (has('reskin-target-weapon')) {
      return `在均匀纯色背景上绘制一张横版目标角色（${image('reskin-target-character')}）设定图。画面左侧四分之三并排绘制正面、侧面、背面三个全身视图，三个视图保持完全一致的画风、脸型、五官表情、发型发色、配色、服装剪裁与配饰；画面右侧四分之一单独放大完整绘制角色手持的武器或道具（不画手部），该物品必须严格按照武器参考图（${image('reskin-target-weapon')}）绘制。${extra}每个视图均须完整不裁切、彼此留出清晰间距，严禁添加任何文字、标签或其他杂物。`;
    }
    return `在均匀纯色背景上绘制一张横版目标角色（${image('reskin-target-character')}）三视图设定图。在画面中均匀并排绘制正面、侧面、背面三个全身视图，三个视图保持完全一致的画风、脸型、五官表情、发型发色、配色、服装剪裁与配饰。${extra}角色双手保持空手状态，不要绘制任何武器、手持物或单独的武器道具栏（后续将沿用模板自带武器）。每个视图均须完整不裁切、彼此留出清晰间距，严禁添加任何文字、标签或其他杂物。`;
  }
  if (outputKind === 'reskin-pose') {
    if (has('reskin-target-companion')) {
      const compImg = image('reskin-target-companion');
      const extra = has('reskin-part-reference') ? `参照用户补充参考图（${image('reskin-part-reference')}）完成所要求的外观调整，同时严格保持${image('reskin-assembly-guide')}的姿势与${compImg}的其余设定。` : '';
      if (has('reskin-pose-image')) {
        const baseImg = image('reskin-pose-image');
        return `以待局部修改的当前同姿势基线图（${baseImg}）为底本进行受控局部修补：仅针对【补充说明与槽位约束】中指出的问题部位，参照坐骑/魂体参考图（${compImg}）进行精准修正，并对齐${image('reskin-assembly-guide')}的完全相同姿势、关节连接、朝向以及画面相同的大小与落位（严禁把假人头球体、十字线或石膏灰块画出）。除本次明确要求修改的部位外，${baseImg}中其余已画对的物种造型、头部神态、甲具纹饰、灵体气焰与配色均须原样保留，严禁推倒重画或引起未修改部位变形。${extra}画面仅绘制该独立坐骑/魂体/副主体本身，严禁画出人类主角或骑手，严禁照搬旧模板原色，不添加文字、标签或杂乱特效。`;
      }
      return `将坐骑/魂体参考图（${compImg}）中的目标坐骑/魂体/副主体，严格按照${image('reskin-assembly-guide')}底图的完全相同姿势、动作、体量、左右朝向与画面落位绘制为一张纯色背景图（严禁把假人头球体、十字线、灰阶底色或旧模板外观残留画进成图）。100% 忠实还原${compImg}自身的物种特征、头部神态、冠角鬃毛/发饰、甲胄鞍具纹饰、灵体气焰材质与主副配色体系。${extra}画面中只绘制唯一完整的目标坐骑/魂体/副主体，严禁在背上或前方画出骑手或人类角色，不添加文字、标签或杂乱特效。`;
    }
    const designSrc = has('reskin-design-sheet') ? image('reskin-design-sheet') : image('reskin-target-character');
    const designLabel = has('reskin-design-sheet') ? '设定图' : '目标角色参考图';
    const extra = has('reskin-part-reference') ? `参照用户补充参考图（${image('reskin-part-reference')}）完成所要求的外观调整，同时严格保持${image('reskin-assembly-guide')}的姿势与${designSrc}的其余设定。` : '';
    const faceAnchor = has('reskin-style-anchor')
      ? `面部五官细节与固有脸型比例（短圆或折角下颌、眼型与眼白/瞳孔大小比例、眼袋阴影、眉形、鼻部画法或省略鼻、嘴型神态及面部印记）必须严格还原${image('reskin-style-anchor')}原始皮肤特写与${designSrc}设定，严禁擅自拉长下巴或套用大众模板脸。`
      : `面部五官与脸型长短比例必须严格还原${designLabel}中目标角色固有特征（眼型、眼白与瞳孔比例、眉形、鼻部画法与嘴型神态），严禁拉长下巴或套用大众模板脸。`;
    if (isMultiViewComposite) {
      if (has('reskin-pose-image')) {
        const baseImg = image('reskin-pose-image');
        return `以待局部修改的当前多视角同姿势拼板基线图（${baseImg}）为底本进行受控局部修补：仅针对【补充说明与槽位约束】中指出的问题格子或部位，参照${designLabel}（${designSrc}）进行精准修正，并严格对齐${image('reskin-assembly-guide')}对应格子的动作姿态、左右朝向（每一格的头部鼻尖、眼睛、胸口与双脚朝向均以${image('reskin-assembly-guide')}对应格为准；若${designSrc}中的侧面图朝向与${image('reskin-assembly-guide')}相反，必须水平转绘至与${image('reskin-assembly-guide')}完全一致的方向）与身高落位；其余已画对的格子与部位原样保留。全部人物双手空手、互不重叠，严禁把假人头球体、十字线或灰阶底色画进成图，不添加文字或标签。`;
      }
      return `按照${image('reskin-assembly-guide')}横排多格姿态底图，在对应每一格的完全相同位置、相同人物身高比例、相同动态姿势与相同左右朝向上，一次绘出${designLabel}（${designSrc}）中同一名目标角色的多视角同姿势拼板图。每一格的动作、前倾角度与左右朝向均以${image('reskin-assembly-guide')}对应格为准（绝不直接照抄${designSrc}三视图里呆板的静止站姿或相反朝向的侧面图：若${designSrc}中侧面图朝向与${image('reskin-assembly-guide')}对应格的假人头鼻尖相反，必须自然水平镜像转绘为与${image('reskin-assembly-guide')}完全一致的朝向与动作，且严禁把假人头球体、十字线、灰阶底色或旧模板服饰/狐尾/兽耳画进成图）。所有格子保持完全一致的画风、脸型五官比例、发型发色、服装剪裁、材质与配色。${faceAnchor}${extra}各格人物之间留出清晰纯色间距、互不重叠、全部双手空手（不画武器、不画悬浮灯笼/伴生法器），不添加文字、标签或特效。`;
    }
    if (singleSecondaryView === 'back') {
      return `将${designLabel}（${designSrc}）中的目标角色，严格按照${image('reskin-assembly-guide')}纯背面底图的完全相同背影姿势、头身比例与落位绘制为一张全身纯背面纯色背景图：完整呈现后脑勺发型、发饰背面、后背衣领、背部衣褶、后裙摆与双腿鞋靴背面，严禁画出正面五官、正脸或前胸纹样，严禁把灰阶底色或旧模板服饰/狐尾/兽耳画进成图。${extra}双手保持空手（不画武器或悬浮法器），画面中只绘制唯一一个完整连贯的目标角色背面，不添加文字、标签或特效。`;
    }
    if (singleSecondaryView === 'side_right' || singleSecondaryView === 'side_left') {
      const dir = singleSecondaryView === 'side_left' ? '画面左侧（←）' : '画面右侧（→）';
      const backDir = singleSecondaryView === 'side_left' ? '画面右侧' : '画面左侧';
      const oppDir = singleSecondaryView === 'side_left' ? '画面右侧' : '画面左侧';
      return `将${designLabel}（${designSrc}）中的目标角色，严格按照${image('reskin-assembly-guide')}侧面姿态底图的完全相同动态姿势、前倾角度、头身比例与落位绘制为一张纯色背景全身侧面图：侧脸轮廓、鼻尖、眼睛、胸口、前伸手臂与双脚鞋尖必须全部明确朝向${dir}，后脑勺与披散长发位于${backDir}；即使${designLabel}中的侧面图朝向${oppDir}或为呆板静止站姿，也必须自然水平镜像转绘为严格对齐${image('reskin-assembly-guide')}的朝向${dir}动态侧面，严禁照抄相反方向侧面或画成正脸，严禁把假人头球体、十字线、灰阶底色或旧模板服饰/狐尾/兽耳画进成图。${faceAnchor}${extra}双手保持空手（不画武器或悬浮法器），画面中只绘制唯一一个完整连贯的目标角色，不添加文字、标签或特效。`;
    }
    if (has('reskin-pose-image')) {
      const baseImg = image('reskin-pose-image');
      const anchorClause = has('reskin-style-anchor') ? `与${image('reskin-style-anchor')}原始皮肤特写` : '';
      return `以待局部修改的当前同姿势基线图（${baseImg}）为底本进行受控局部修补：仅针对【补充说明与槽位约束】中指出的问题部位，参照${designLabel}（${designSrc}）${anchorClause}进行精准修正，并对齐${image('reskin-assembly-guide')}的完全相同姿势与位置、关节连接、头部、视线、躯干与双脚鞋尖的左右朝向（须严格保持与${image('reskin-assembly-guide')}完全一致的左右朝向，默认朝向画面右侧，严禁左右翻转）以及画面相同的大小与落位（严禁把假人头球体、十字线或石膏体块画出）。除本次明确要求修改的部位外，${baseImg}中其余已画对的面部五官、脸型比例、表情、发型连接、服装结构、配色与手型均须原样保留，严禁推倒重画或引起未修改部位变形。${extra}双手保持空手：不画任何武器、手持物、佩剑或刀鞘/剑鞘（除非补充要求中明确指定）。绝不保留模板角色的任何长相、表情或手型，不添加文字、标签或特效。`;
    }
    return `将${designLabel}（${designSrc}）中的目标角色，严格按照${image('reskin-assembly-guide')}中底图的完全相同姿势与位置绘制为一张全身纯色背景图：保持相同的站姿或动作、身体与四肢摆放、头部倾斜角度、全身朝向（默认 3/4 朝向画面右侧：头部与面部视线、躯干胸骨中线及双脚鞋尖全部严格对齐${image('reskin-assembly-guide')}朝向与鼻楔十字线，严禁画成朝向画面左侧或套用${designLabel}相反朝向的侧面图，且严禁把假人头球体、十字线或石膏灰色画出）、取景视角，以及在画面中相同的大小与落位。若${designLabel}或皮肤原图中的角色脸部朝向与${image('reskin-assembly-guide')}相反，须将其五官神态、原有短圆或折角脸颊比例及不对称发饰自然转绘至${image('reskin-assembly-guide')}朝向，严禁左右拧巴或拉长下巴。完整保留${designLabel}目标角色自己的脸型、眼睛、眉形、嘴巴、面部表情神态（还原${designLabel}角色神情，绝不照搬${image('reskin-assembly-guide')}的任何长相或表情）、发型发色、配色、手型与手指样式（如纤细手指、利爪、手套或袖口）、鞋靴以及服装的真实宽窄长短。${faceAnchor}飘带、绶带或下摆布片保持干净连贯：从腰部或背部绘制 1–2 条完整连续的主飘带，避免在手臂与双腿之间穿插杂乱零碎的断开布条。${extra}每只可见的手均放在${image('reskin-assembly-guide')}对应的手腕与手臂位置上，画成${designSrc}目标角色自己的手型且保持空手：不画任何武器、手持物、佩剑或刀鞘/剑鞘（除非补充要求中明确指定）。绝不保留模板角色的任何长相、表情、服装、盔甲、肩甲、身体像素或手型，画面中只绘制唯一一个完整连贯的目标角色（严禁双层肩膀、多余手臂或旧模板身体覆盖残留），不添加文字、标签或特效。`;
  }
  if (outputKind === 'reskin-pose-master') {
    const src = has('reskin-design-sheet') ? image('reskin-design-sheet') : image('reskin-target-character');
    const extra = has('reskin-part-reference') ? `按${image('reskin-part-reference')}应用所要求的细节调整。` : '';
    const faceAnchor = has('reskin-style-anchor')
      ? `面部五官细节与固有脸型短圆/折角比例严格还原${image('reskin-style-anchor')}原始皮肤特写与${src}，严禁拉长下颌。`
      : `面部五官细节与固有脸型短圆/折角比例严格还原${src}，严禁拉长下颌。`;
    if (has('reskin-pose-image')) {
      const baseImg = image('reskin-pose-image');
      const anchorClause = has('reskin-style-anchor') ? `与${image('reskin-style-anchor')}原始皮肤特写` : '';
      return `在均匀纯色背景上，以待局部修改的当前同姿势基线图（${baseImg}）为底本进行受控局部修补：仅针对【补充说明与槽位约束】中指出的问题部位，参照${src}${anchorClause}进行精准修正，并对齐${image('reskin-mannequin-guide')}解剖骨骼人偶的关节位置、肢体角度、双手落位、全身左右朝向（头部、视线、躯干与双脚鞋尖须严格对齐${image('reskin-mannequin-guide')}朝向，默认朝向画面右侧，严禁左右翻转）与地面基准线（严禁画出人偶关节球体或胶囊管）。除本次明确要求修改的部位外，${baseImg}中其余已画对的面部五官、固有脸型比例、表情、发型连接、完整服装轮廓、配色与手型均须原样保留，严禁推倒重画或引起未修改部位变形。${extra}双手保持空手（不画任何武器），不添加任何文字、标签或特效。`;
    }
    return `在均匀纯色背景上，将${src}中的目标角色绘制为一张全身高清同姿势角色图，严格锁定对齐${image('reskin-mannequin-guide')}解剖骨骼人偶的关节位置、肢体角度、双手相对躯干的准确位置（例如腹前收拢或身侧垂放，严格对齐图1双腕与手掌落位）、前后远近叠压顺序、全身朝向（默认 3/4 朝向画面右侧：头部鼻楔与视线、躯干胸骨中线与双脚鞋尖全部严格对齐图1朝向，严禁擅自翻转成朝向画面左侧或套用${src}中相反朝向的侧面图）及地面基准线；全身头身比例与四肢长度严格对齐图1人偶落位，画面中只绘制唯一一个完整连贯的目标角色（严禁双层肩膀、多余肢体或人偶灰块残留）；若${src}中角色的脸部朝向与${image('reskin-mannequin-guide')}相反，须将其五官神态、原有脸颊下巴比例及不对称发饰自然转绘至${image('reskin-mannequin-guide')}朝向。100% 保留${src}角色自身的发型连接（马尾/发髻根部与头顶严密衔接不断裂）、发长与完整服装结构（长裙或裤装、广袖或窄袖、腰饰、披风或 1–2 条干净连贯的飘带、目标角色自身纤细或特色手型与鞋靴），不要将服装收窄成人偶胶囊粗细，也严禁画出人偶关节球体或胶囊管。${faceAnchor}双手保持空手（不画任何武器）。${extra}不添加任何文字、标签或特效。`;
  }
  if (outputKind === 'reskin-appendages') {
    const support = has('reskin-design-sheet') ? image('reskin-design-sheet') : image('reskin-target-character');
    const wpn = has('reskin-target-weapon') ? `WEAPON（武器）栏严格参照${image('reskin-target-weapon')}绘制，握持处对准浅色圆环并沿中轴线对齐。` : `若包含 WEAPON（武器）栏，请将${support}中的独立武器按圆环握持点沿中轴线绘制。`;
    return `在均匀中性灰背景上完成图1每个带标签分栏的部件绘制，画风、配色与光影严格匹配${image('reskin-pose-image')}与${support}。在每个分栏（BACK HAIR 后发、CAPE 披风、L RIBBON 左飘带、R RIBBON 右飘带、WEAPON 武器）内，各绘制 1 件从圆润连接根部到自然末端 100% 完整不断裂的连续单件（利用${support}补全被头部、躯干或手臂遮挡的根部区域），长度与比例严格对齐${image('reskin-pose-image')}和${support}——严禁把短发/中发拉长成长发，严禁拆成零散碎片，严禁混入头部、脸部、躯干或手部。${wpn}严禁画出标签文字或引导线。`;
  }
  if (outputKind === 'reskin-paperdoll') {
    const support = has('reskin-design-sheet') ? image('reskin-design-sheet') : image('reskin-target-character');
    const extra = has('reskin-part-reference') ? `仅按${image('reskin-part-reference')}应用指定的局部调整。` : '';
    return `在均匀中性灰背景上完成图1姿态锚定解剖拆件画布，使所有部件拼回后与${image('reskin-pose-image')} 1:1 精确还原。保持已预置可见像素忠实于${image('reskin-pose-image')}；结合${support}无缝补全被前臂遮挡的胸腰区域以及裙下双腿与鞋靴，并将每个旋转关节在浅色引导环内自然延伸收圆为光滑半圆弧重叠端头（严禁平直切口）。不要在此画布画及腰长后发、大披风、长腰飘带或手持武器（由专属画布处理）。HEAD 槽位完整画出头部、五官、头饰及短发/盘发造型（不带脖子和肩膀）。${extra}严格保持各槽位位置、角度、尺寸与纯色背景不变，严禁画出标签文字或引导环。`;
  }
  if (outputKind === 'reskin-weapon') {
    const what = has('reskin-target-weapon') ? `武器参考图（${image('reskin-target-weapon')}）中的武器`
      : has('reskin-design-sheet') ? `设定图（${image('reskin-design-sheet')}）右侧单独绘制的手持武器/器物`
        : `目标角色图（${image('reskin-target-character')}）中角色手持的武器/器物`;
    const character = has('reskin-design-sheet') ? `设定图（${image('reskin-design-sheet')}）` : `目标角色图（${image('reskin-target-character')}）`;
    const size = has('reskin-target-weapon') ? `结合${character}中的角色身高体型，按角色实际握持比例确定大小` : `保持该武器相对于角色的尺寸比例与${character}一致`;
    return `在${image('reskin-weapon-canvas')}的空白定位画布上绘制${what}：保持完全相同的器物种类、造型轮廓、长宽比例、材质、配色与装饰细节——即使它细小、纤薄或并非传统兵器（例如毛笔、折扇、卷轴、拂尘或法杖）也须如实绘制。将手部握持位置对准画布上的浅色圆环，并顺着浅色引导直线方向摆放。${size}（${image('reskin-assembly-guide')}展示了模板角色体型与握持姿态供参照）。严禁画出模板原有的旧武器或其任何残片，严禁把浅色引导圆环或引导直线画出来。仅绘制这一件完整、不裁切的独立器物，不要画手、不要画人物或任何其他物体。`;
  }
  if (outputKind === 'reskin-exploded') {
    const source = has('reskin-design-sheet') ? `三视图设定图（${image('reskin-design-sheet')}）` : `目标角色图（${image('reskin-target-character')}）`;
    const weapon = has('reskin-target-weapon')
      ? `将武器参考图（${image('reskin-target-weapon')}）中的武器作为一件完整独立的拆件一并画出。`
      : '将任何手持武器或道具保留为完整独立的单独拆件。';
    const extra = has('reskin-part-reference') ? `参照用户补充参考图（${image('reskin-part-reference')}）完成所要求的拆件或细节调整。` : '';
    return `根据${source}为 Spine 2D 骨骼动画绘制一张全新的角色全身自由拆件图。在均匀纯色背景上将角色彻底拆解为互不接触、互不重叠、按人体方位向外展开并留有宽阔间距的独立部件：头部总成（脸部、主体发型与固定头饰一体）、可动发束/马尾、躯干主衣身、领口、腰带腰封、内外衣襟片、左右衣袖、裙片下摆、披风、背部挂饰、左右大臂、左右小臂、左右手、左右大腿、左右小腿以及左右脚/鞋靴。${weapon}${extra}每个部件均须画出完整闭合轮廓与体积明暗，补全原本被遮挡的区域，并在隐藏关节连接处画出供旋转重叠的圆润端头。严格遵循${source}的角色设计、轮廓剪裁、配色、比例、勾线与上色风格。不要画拼合整人、重复部件、文字、标签、箭头、边框或网格。`;
  }
  if (outputKind === 'reskin-sheet-free') {
    if (repaintCtx?.isFocusedRepaint) {
      const headHint = repaintCtx.hasHeadSlot ? 'HEAD 槽位保持同姿势朝向与脸型比例，不带脖子与肩膀。' : '';
      const torsoHint = repaintCtx.hasTorsoSlot ? 'TORSO（躯干）顶部颈部与内领口衔接区须完整画实，严禁在领口内部留出纯色背景空洞。' : '';
      const handFootHint = repaintCtx.hasHandOrFootSlot ? 'HAND/FINGERS/FOOT 对齐腕/踝锚点（握持手保持握姿与分层、勿画武器）。' : '';
      if (repaintCtx.hasRepaintEdit) {
        return `仅针对图1画布上现有的槽位部件执行本次局部修改：严格落实【补充说明与槽位约束】${has('reskin-part-reference') ? `与${image('reskin-part-reference')}` : ''}的修改、删减或换色要求；若要求去掉或改短某段下摆、垂袖或配件，必须直接清除为均匀纯色背景并把新边缘干净收口，严禁为了填满原轮廓而补回被删部分。未要求改动的部分保持配色、勾线与材质一致，四周保留纯色边距不触碰槽位边界，严禁画出上方标签字母或红框标注线。${headHint}${handFootHint}`;
      }
      const designLeads = isDesignLeadingWithPose(outputKind, roles);
      const baseImg = designLeads
        ? (has('reskin-target-companion') ? `坐骑/魂体参考图（${image('reskin-target-companion')}）` : `三视图设定图（${image('reskin-design-sheet')}）`)
        : has('reskin-pose-image')
          ? `已确认的同姿势角色图（${image('reskin-pose-image')}）`
          : has('reskin-target-companion')
            ? `坐骑/魂体参考图（${image('reskin-target-companion')}）`
            : has('reskin-design-sheet')
              ? `三视图设定图（${image('reskin-design-sheet')}）`
              : `目标角色图（${image('reskin-target-character')}）`;
      const supportHint = designLeads
        ? `并用正面同姿势图（${image('reskin-pose-image')}）对齐画风、线稿与配色（严禁把正面五官或前胸画到背面/侧面槽位）`
        : has('reskin-pose-image')
          ? `并用${has('reskin-target-companion') ? image('reskin-target-companion') : has('reskin-design-sheet') ? image('reskin-design-sheet') : image('reskin-target-character')}补全遮挡处`
          : '';
      const clothHint = repaintCtx.hasSleeveOrClothSlot ? '飘带、衣摆、衣袖与头发槽位从连接根部到末端完整绘出且不裁切。' : '';
      return `在图1均匀纯色背景的带标签槽位内，对照${baseImg}${supportHint}仅重画本次选中的部件：各绘制 1 个完整闭合轮廓单件，四周保留纯色边距不触碰槽位边界，补全被遮挡区域与圆润关节衔接端头。${headHint}${torsoHint}${handFootHint}${clothHint}严禁画出上方标签字母或更改纯色背景，保持完全一致的画布尺寸与槽位排版。`;
    }
    const asked = has('reskin-part-reference') ? `仅按${image('reskin-part-reference')}应用用户指定的修改。` : '';
    const clothRule = '在 SASH/RIBBON/HEM/SKIRT/CAPE/SLEEVE/BELT/HAIR 等飘带、衣摆、衣袖与头发槽位中，从圆润连接根部到自然末端完整绘出整片部件，严禁边缘被裁切。';
    if (has('reskin-pose-image')) {
      const designLeads = isDesignLeadingWithPose(outputKind, roles);
      const pose = `已确认的同姿势角色图（${image('reskin-pose-image')}）`;
      const support = has('reskin-target-companion')
        ? `坐骑/魂体参考图（${image('reskin-target-companion')}）`
        : has('reskin-design-sheet')
          ? `三视图设定图（${image('reskin-design-sheet')}）`
          : `目标角色图（${image('reskin-target-character')}）`;
      if (designLeads) {
        return `在图1均匀纯色背景的每个带标签背面/侧面槽位内，严格以${support}中对应的背面或侧面视图为最高造型权威，并参照正面同姿势图（${image('reskin-pose-image')}）统一画风、线稿粗细、色块明暗与配色，各绘制 1 个 100% 完整、不断裂的闭合轮廓独立部件（严禁把上方大写标签字母或浅色引导底色画出来）。每个部件四周保留清晰纯色边距，严禁任何边缘触碰槽位边界被平切；补全隐藏重叠区域与圆润半圆弧关节端头，不得在相邻槽位间重复绘制相邻部位。严禁把${image('reskin-pose-image')}的正面五官、正脸或前胸纹样复制到图1的背面/侧面槽位中：BK HEAD 只画后脑勺发型与头饰背面（无五官），SIDE HEAD 只画侧脸/侧面头轮廓，BK/SIDE 躯干与裙摆严格按${support}的背面/侧面剪裁绘制。TORSO（躯干）顶部颈部与领口衔接区须完整画实（画出角色颈部或贴颈高领内衬，严禁在 V 领或圆领内部留出纯色背景空洞）。HAND（手）与 FOOT（脚/鞋）槽位按引导比例对齐手腕或脚踝锚点。${clothRule}带有浅色手指线稿引导的握持手槽位（HAND/FINGERS）沿用图1握姿与前后分层，按目标角色自身设定重绘（勿画武器本体）；其余未留白的实心槽位保持原轮廓。${asked}保持完全一致的画布尺寸、纯色背景与槽位排版，不加网格线。`;
      }
      return `在图1均匀纯色背景的每个带标签槽位内，严格对齐${pose}并仅用${support}补全遮挡处及 BK/ALT 背面切换帧细节，各绘制 1 个 100% 完整、不断裂的闭合轮廓独立部件（严禁把上方大写标签字母或浅色引导底色画出来）。每个部件四周保留清晰纯色边距，严禁任何边缘触碰槽位边界被平切；补全隐藏重叠区域与圆润半圆弧关节端头，不得在相邻槽位间重复绘制相邻部位。HEAD（主头部）槽位必须严格保持${pose}的左右朝向、视线、面部特征朝向与发型（参照${pose}头部造型干净重绘，不带脖子与肩膀，严禁翻转成${support}的朝向）；ALT/BK HEAD 备用头槽位参照${support}绘制。TORSO（躯干）顶部颈部与领口衔接区须完整画实（画出角色颈部肤色或贴颈高领内衬，向上留出圆润衔接端供头部下巴叠压），严禁在 V 领或圆领内部留出纯色背景空洞。HAND（手）与 FOOT（脚/鞋）槽位按引导比例对齐手腕或脚踝锚点。${clothRule}带有浅色手指线稿引导的握持手槽位（HAND/FINGERS）严格沿用图1引导的握持姿势、前后分层与中心握点，但手部粗细、指型与手套/护甲形态按目标角色自身设定重绘（不锁死模板手型轮廓，勿画武器本体）；其余未留白的实心槽位保持原轮廓。${asked}保持完全一致的画布尺寸、纯色背景与槽位排版，不加网格线。`;
    }
    const source = has('reskin-target-companion')
      ? `坐骑/魂体参考图（${image('reskin-target-companion')}）`
      : has('reskin-design-sheet')
        ? `三视图设定图（${image('reskin-design-sheet')}）`
        : `目标角色图（${image('reskin-target-character')}）`;
    return `在图1均匀纯色背景的每个带标签槽位内，参照${source}各绘制 1 个 100% 完整、不断裂的闭合轮廓独立部件（严禁把上方大写标签字母或浅色引导底色画出来）。每个部件四周保留清晰纯色边距，严禁任何边缘触碰槽位边界被平切。补全被遮挡的重叠区域与旋转关节处的圆润半圆弧衔接端头，不得在相邻槽位间重复绘制相邻部位。HEAD / ALT HEAD 槽位只画完整独立头部（不带脖子和肩膀）。TORSO（躯干）顶部颈部与领口衔接区须完整画实（画出角色颈部肤色或贴颈高领内衬，向上留出圆润衔接端供头部下巴叠压），严禁在 V 领或圆领内部留出纯色背景空洞。HAND（手）与 FOOT（脚/鞋）槽位按${source}角色自己的手型手指与鞋靴样式，按引导的精确比例绘制并对齐手腕或脚踝位置。${clothRule}带有浅色手指线稿引导的握持手槽位（HAND/FINGERS）沿用图1握姿与前后分层，手部粗细、指型与手套/护甲形态按${source}自身设定重绘（不锁死模板手型轮廓，勿画武器本体）；其余未留白的实心槽位保持原外轮廓。${asked}保持图1完全一致的画布尺寸、纯色背景与槽位排版，不加网格线。`;
  }
  const sheetDesignLeads = isDesignLeadingWithPose(outputKind, roles);
  const source = sheetDesignLeads
    ? (has('reskin-target-companion') ? `坐骑/魂体参考图（${image('reskin-target-companion')}）中的目标角色背面/侧面视角` : `三视图设定图（${image('reskin-design-sheet')}）中的目标角色背面/侧面视角`)
    : has('reskin-pose-image') ? `同姿势角色图（${image('reskin-pose-image')}）中的目标角色`
      : has('reskin-target-companion') ? `坐骑/魂体参考图（${image('reskin-target-companion')}）中的目标坐骑/魂体/副主体`
        : has('reskin-design-sheet') ? `三视图设定图（${image('reskin-design-sheet')}）中的目标角色` : `目标角色参考图（${image('reskin-target-character')}）中的目标角色`;
  const match = sheetDesignLeads
    ? `对每一块背面/侧面部件，严格按${has('reskin-target-companion') ? `坐骑/魂体参考图（${image('reskin-target-companion')}）` : `三视图设定图（${image('reskin-design-sheet')}）`}对应的背面/侧面视图造型绘制，仅用正面同姿势图（${image('reskin-pose-image')}）保持配色、勾线与质感统一（严禁把正脸五官或前胸细节复制到背面/侧面部件）。`
    : has('reskin-pose-image')
      ? `对每一块部件，按同姿势图（${image('reskin-pose-image')}）对应覆盖区域的外观绘制，并用${has('reskin-target-companion') ? `坐骑/魂体参考图（${image('reskin-target-companion')}）` : `设定图（${image('reskin-design-sheet')}）`}补全同姿势图未露出的部分。`
      : '';
  const head = sheetDesignLeads
    ? `在背面/侧面头部部件上，严格按照${has('reskin-target-companion') ? image('reskin-target-companion') : image('reskin-design-sheet')}的背面或侧面视图绘制后脑勺发型/侧面头轮廓（背面头绝不画正脸五官，绝不把${image('reskin-pose-image')}的正脸画到背面头槽位）。`
    : has('reskin-pose-image')
      ? `在头部部件上，严格按照同姿势图（${image('reskin-pose-image')}）绘制目标角色的头（相同的脸型、眼睛、眉毛、鼻子、嘴巴、表情、发型与发饰）；若图1该位置已预置新角色头部则干净重绘精修，若仍是旧模板人脸则彻底替换，绝不保留旧脸。`
      : '在头部部件上，完整绘制目标角色自己的头（包含脸型、眼睛、眉毛、鼻子、嘴巴、表情、发型与发饰），绝不保留图1原有的旧人脸或旧发型。';
  const cloth = has('reskin-pose-image') ? '若某块部件边缘已带有部分新衣料，请将其自然衔接补齐为完整干净的衣片，不留接缝或残缺断边；任何一块部件都不得保留旧模板服装（即使在同姿势图中几乎被遮挡的大臂或内衬，也须换上周围匹配的新衣料）。' : '';
  const asked = has('reskin-part-reference') ? `用户上传的补充参考图（${image('reskin-part-reference')}）展示了本次需要修改的局部特征：仅针对修改项参照该图，其余部分仍保持目标角色一致。` : '';
  const styleRule = hasStyleLock
    ? '非头部部件的位置、大小和外轮廓严格保持与图1一致，勾线粗细、硬边色块明暗与上色质感严格遵循【画风与比例锁定】及目标角色画风。'
    : '保持图1原有的勾线粗细、光影层次与上色方式以贴合原动画，非头部部件的位置、大小和外轮廓严格保持不变。';
  return `将图1部件排版底图上的每一块部件原地重绘为${source}。${match}${styleRule}${head}保持头部的原位置、大小和角度，但赋予新发型自身的完整外轮廓（可向周围空白区自然延展）；头部只画独立的头，不带脖子、衣领或肩膀，也不画已单独拆件的耳饰或独立发束；其余不同侧面或不同表情的备用头部件保持各自的视角与表情。${cloth}${asked}按完全相同的画布尺寸与排版输出。`;
}
export const RESKIN_SHEET_OPERATION_PROMPT = reskinOperationPrompt('reskin-sheet', ['reskin-parts-sheet', 'reskin-target-character', 'reskin-assembly-guide']);
export const RESKIN_WEAPON_OPERATION_PROMPT = reskinOperationPrompt('reskin-weapon', ['reskin-weapon-canvas', 'reskin-target-character', 'reskin-assembly-guide']);
export const RESKIN_DESIGN_OPERATION_PROMPT = reskinOperationPrompt('reskin-design', ['reskin-target-character']);


function referencePurposes(value: string | undefined): Array<WorkflowReferencePurpose | string> {
  const entries = (value ?? '').split(/[;；]/u).map(entry => entry.trim()).filter(Boolean);
  const resolved = entries.map(entry => PURPOSE_ALIASES[entry] ?? PURPOSE_ALIASES[entry.toLowerCase()] ?? entry);
  return [...new Set(resolved)];
}

function customPurposeAspect(value: string): string {
  const bounded = value.replace(/[.\r\n。]+/gu, ', ').trim();
  return `the explicitly named reference aspect "${bounded}" and no unspecified attributes`;
}

function uploadedReferencePrompt(ref: WorkflowReference): string {
  const selected = referencePurposes(ref.purpose);
  const purposes = selected.length ? selected : ['角色内容' as const];
  const allowed = new Set<ReferenceDimension>();
  const aspects = purposes.map(purpose => {
    if (!Object.prototype.hasOwnProperty.call(PURPOSE_PROMPTS, purpose)) return customPurposeAspect(purpose);
    const rule = PURPOSE_PROMPTS[purpose as WorkflowReferencePurpose];
    allowed.add(rule.dimension);
    return rule.aspect;
  });
  // When the same pixels are deduplicated into another role, that role remains usable and
  // cannot be contradicted by the narrower uploaded-reference purpose.
  if (ref.roles.includes('generated-character')) { allowed.add('identity'); allowed.add('costume'); }
  if (ref.roles.includes('parent-image')) { allowed.add('identity'); allowed.add('style'); allowed.add('pose'); allowed.add('costume'); }
  if (ref.roles.includes('weapon-reference')) allowed.add('costume');
  const forbidden = (Object.keys(FORBIDDEN_DIMENSIONS) as ReferenceDimension[]).filter(dimension => !allowed.has(dimension)).map(dimension => FORBIDDEN_DIMENSIONS[dimension]);
  const exclusions = [...forbidden, 'background or composition'];
  const selection = aspects.length === 1 ? `for the uploaded-reference role, use only ${aspects[0]}` : `for the uploaded-reference role, use only these selected aspects together: ${aspects.join('; ')}`;
  return `${selection}; do not take ${exclusions.join(', ')} from this uploaded-reference role`;
}

function focusedRepaintRolePrompt(
  outputKind: ReskinOutputKind,
  key: keyof typeof RESKIN_ROLE_PROMPTS,
  repaintCtx: FocusedRepaintContext,
): string | undefined {
  if (!repaintCtx.isFocusedRepaint) return undefined;
  if (outputKind === 'reskin-sheet') {
    if (key === 'reskin-part-reference' && repaintCtx.hasRepaintEdit) {
      return '用户上传的局部修改/标注参考图（最高修改权威）：严格按用户要求落实图中标出或展示的改动，严禁把红框或文字标注画进成图';
    }
    return undefined;
  }
  if (outputKind !== 'reskin-sheet-free') return undefined;
  if (key === 'reskin-parts-sheet') {
    if (repaintCtx.hasRepaintEdit) {
      return '纯色背景上的局部重画画布：槽位内展示当前待修改部件（或浅色引导定位），上方印有部位标签；请严格按【补充说明与槽位约束】原地修改、裁减或重绘该部件——若要求删减或去掉某部分，直接将该区域干净擦除为均匀纯色背景并自然封边收口，严禁照旧轮廓补回被删部分，严禁画出上方标签字母或移动槽位';
    }
    return [
      '纯色背景上的带标签局部重画画布：在每个留白槽位内各画 1 个完整不断裂的闭合轮廓部件，四周保留纯色边距不触碰槽位边界，补全被遮挡区域与圆润关节端头',
      repaintCtx.hasHeadSlot ? 'HEAD 保持同姿势朝向（不带脖子与肩膀）' : '',
      repaintCtx.hasHandOrFootSlot ? 'HAND/FINGERS/FOOT 对齐腕/踝锚点（握持手保持握姿与分层、勿画武器）' : '',
      '严禁画出上方标签字母或移动槽位',
    ].filter(Boolean).join('；');
  }
  if (key === 'reskin-pose-image') {
    return repaintCtx.hasRepaintEdit
      ? '同姿势角色图：仅用于对齐角色配色、材质与整体风格；凡与本次修改要求或参考图冲突的旧轮廓/旧下摆，一律以本次修改要求为准，严禁把要删减的部分画回来'
      : '权威已确认同姿势角色图：严格匹配可见造型、配色与服装剪裁';
  }
  if (key === 'reskin-design-sheet') {
    return '辅助三视图设定图：仅用于补全被遮挡处与材质配色细节';
  }
  if (key === 'reskin-target-companion') {
    return '辅助坐骑/魂体/副主体参考图：仅用于补全被遮挡处、材质纹饰与配色细节';
  }
  if (key === 'reskin-target-character') {
    return '辅助目标角色参考图：仅用于补全配色、材质与画风细节';
  }
  if (key === 'reskin-part-reference' && repaintCtx.hasRepaintEdit) {
    return '用户上传的局部修改/标注参考图（最高修改权威）：严格按用户要求落实图中标出或展示的改动——若图中用红框/红线/圈选标记了“不要/删掉/去掉”的区域，请将对应区域彻底清除为纯色背景并干净封边，严禁把红框、红线或文字标注画进成图';
  }
  if (key === 'reskin-style-anchor' && !repaintCtx.hasHeadSlot) {
    return '同套其他已完成部件或原图画风参考：仅对齐粗黑勾线、折角笔触与硬边色块明暗质感，严禁把无关部件复制到图1';
  }
  return undefined;
}

function referencePrompt(
  ref: WorkflowReference,
  index: number,
  outputKind?: WorkflowPromptInput['outputKind'],
  roles: string[] = [],
  repaintCtx?: FocusedRepaintContext,
): string {
  // A Spine template frame is always pose-only, even if stale UI metadata also carries an upload purpose.
  if (ref.roles.includes('template-pose')) return `Image ${index + 1}: ${TEMPLATE_POSE_PROMPT}.`;
  const clauses: string[] = [];
  if (ref.roles.includes('generated-character')) clauses.push(ROLE_PROMPTS['generated-character']);
  if (ref.roles.includes('parent-image')) clauses.push(ROLE_PROMPTS['parent-image']);
  if (ref.roles.includes('weapon-reference')) clauses.push(ROLE_PROMPTS['weapon-reference']);
  if (ref.roles.includes('template-export-layout')) clauses.push(ROLE_PROMPTS['template-export-layout']);
  if (ref.roles.includes('uploaded-reference')) clauses.push(uploadedReferencePrompt(ref));
  let isReskin = false;
  for (const role of ref.roles) {
    if (!(role in RESKIN_ROLE_PROMPTS)) continue;
    isReskin = true;
    const key = role as keyof typeof RESKIN_ROLE_PROMPTS;
    const repaintOverride = outputKind && isReskinOutputKind(outputKind) && repaintCtx
      ? focusedRepaintRolePrompt(outputKind, key, repaintCtx)
      : undefined;
    const withPicture = outputKind === 'reskin-weapon' && roles.includes('reskin-target-weapon') ? RESKIN_WEAPON_PICTURE_ROLE_PROMPTS[key]
      : isDesignLeadingWithPose(outputKind, roles) ? RESKIN_DESIGN_LEADING_WITH_POSE_ROLE_PROMPTS[key]
        : outputKind === 'reskin-sheet' && roles.includes('reskin-pose-image') ? RESKIN_WITH_POSE_ROLE_PROMPTS[key]
          : outputKind === 'reskin-sheet-free' && roles.includes('reskin-pose-image') ? RESKIN_FREE_WITH_POSE_ROLE_PROMPTS[key] : undefined;
    clauses.push(repaintOverride ?? withPicture ?? (outputKind ? RESKIN_KIND_ROLE_PROMPTS[outputKind]?.[key] : undefined) ?? RESKIN_ROLE_PROMPTS[key]);
  }
  if (isReskin || (outputKind && isReskinOutputKind(outputKind))) {
    return `图${index + 1}：${clauses.join('；')}。`;
  }
  return `Image ${index + 1}: ${clauses.join('; ')}.`;
}

/** What each reskin image is authoritative for, naming images in Chinese by where they are. */
function reskinPriority(
  outputKind: ReskinOutputKind,
  roles: string[],
  hasStyleLock = false,
  repaintCtx?: FocusedRepaintContext,
): string {
  const image = (role: string) => `图${roles.indexOf(role) + 1}`;
  const has = (role: string) => roles.includes(role);
  if (repaintCtx?.hasRepaintEdit && (outputKind === 'reskin-sheet-free' || outputKind === 'reskin-sheet')) {
    const refPart = has('reskin-part-reference') ? `与${image('reskin-part-reference')}（用户局部修改/标注参考图）` : '';
    const poseNote = has('reskin-pose-image') ? `${image('reskin-pose-image')}同姿势图` : '参考图';
    return `参考优先级：【补充说明与槽位约束】中的用户本次修改要求${refPart}具有最高权威，可直接删减、改短或突破图1原有轮廓及${poseNote}中的旧造型；图1固定槽位位置与比例（未要求修改的区域尽量原样保留并自然衔接）；其余参考图仅提供配色、材质与画风一致性参考。`;
  }
  if (outputKind === 'reskin-design') return `参考优先级：目标角色图（${image('reskin-target-character')}）对角色身份、服装设定与原始手绘画风笔触具有最高权威${has('reskin-target-weapon') ? `；武器参考图（${image('reskin-target-weapon')}）对角色手持器物具有最高权威` : ''}${has('reskin-part-reference') ? `；补充参考图（${image('reskin-part-reference')}）对用户指定的局部修改项具有权威` : ''}；每张图仅提供其指定用途。`;
  if (outputKind === 'reskin-pose') {
    if (has('reskin-target-companion')) {
      const compImg = image('reskin-target-companion');
      if (has('reskin-pose-image')) {
        return `参考优先级：待局部修改的当前同姿势基线图（${image('reskin-pose-image')}）对所有未被点名修改区域的造型、材质与配色保持具有最高权威（仅修改本次要求指出的问题部位）；${image('reskin-assembly-guide')}仅用于校验动作姿态、关节位置、朝向与画面落位（不提供任何旧模板配色或外貌）；坐骑/魂体参考图（${compImg}）为被修补部位提供物种外形、甲具/灵体纹饰与配色真值${has('reskin-part-reference') ? `；补充参考图（${image('reskin-part-reference')}）对用户指定的调整项具有权威` : ''}；每张图仅提供其指定用途。`;
      }
      return `参考优先级：${image('reskin-assembly-guide')}仅对动作姿态、朝向、画面大小与落位具有最高权威（不提供任何旧模板外貌或原色）；坐骑/魂体参考图（${compImg}）对坐骑/魂体/副主体的物种身份、神态、甲具/灵体造型、材质与配色具有最高权威${has('reskin-part-reference') ? `；补充参考图（${image('reskin-part-reference')}）对用户指定的调整项具有权威` : ''}；每张图仅提供其指定用途。`;
    }
    const designRefLabel = has('reskin-design-sheet')
      ? `三视图设定图（${image('reskin-design-sheet')}）`
      : `目标角色参考图（${image('reskin-target-character')}）`;
    if (has('reskin-pose-image')) {
      return `参考优先级：待局部修改的当前同姿势基线图（${image('reskin-pose-image')}）对所有未被点名修改区域的脸型五官、发型、服装与构图保持具有最高权威（仅修改本次要求指出的问题部位）；${image('reskin-assembly-guide')}仅用于校验站姿动作、关节位置、头部偏转朝向与画面落位（不提供任何五官长相或旧服饰）；${designRefLabel}${has('reskin-style-anchor') ? `与原始皮肤特写锚点图（${image('reskin-style-anchor')}）` : ''}为被修补部位提供角色身份、五官特征与全身外观真值${has('reskin-part-reference') ? `；补充参考图（${image('reskin-part-reference')}）对用户指定的调整项具有权威` : ''}；每张图仅提供其指定用途。`;
    }
    return `参考优先级：${image('reskin-assembly-guide')}仅对站姿动作、头部偏转朝向、画面大小与落位具有最高权威（不提供任何五官长相或旧服饰花纹）；${designRefLabel}对角色身份、表情与全身外观具有最高权威${has('reskin-style-anchor') ? `；原始皮肤特写锚点图（${image('reskin-style-anchor')}）对角色面部五官细节（固有脸型比例、眼白瞳孔比例、眼袋、眉形、鼻部有无、嘴型与脸部印记）以及手绘勾线笔触与色块质感具有最高权威` : ''}${has('reskin-part-reference') ? `；补充参考图（${image('reskin-part-reference')}）对用户指定的调整项具有权威` : ''}；每张图仅提供其指定用途。`;
  }
  if (outputKind === 'reskin-pose-master') {
    const src = has('reskin-design-sheet') ? `${image('reskin-design-sheet')}（三视图设定图）` : `${image('reskin-target-character')}（目标角色图）`;
    if (has('reskin-pose-image')) {
      return `参考优先级：待局部修改的当前同姿势基线图（${image('reskin-pose-image')}）对所有未被点名修改区域的脸型五官、发型、服装轮廓与构图保持具有最高权威（仅修改本次要求指出的问题部位）；${image('reskin-mannequin-guide')}仅对骨骼关节位置、肢体角度、头部朝向与构图落位具有权威；${src}为被修补部位提供角色身份、发型与服装真值${has('reskin-style-anchor') ? `；原始皮肤特写锚点图（${image('reskin-style-anchor')}）对固有脸型五官比例与手绘勾线质感具有最高权威` : ''}${has('reskin-part-reference') ? `；补充参考图（${image('reskin-part-reference')}）对用户指定的调整项具有权威` : ''}；每张图仅提供其指定用途。`;
    }
    return `参考优先级：${image('reskin-mannequin-guide')}仅对骨骼关节位置、肢体角度、头部朝向与构图落位具有权威；${src}对角色身份、固有脸型比例、发型、跨结构完整服装轮廓、手型、配色与画风具有最高权威${has('reskin-style-anchor') ? `；画风锚点图（${image('reskin-style-anchor')}）对角色面部五官细节与手绘勾线色块明暗质感具有最高权威` : ''}${has('reskin-part-reference') ? `；补充参考图（${image('reskin-part-reference')}）对用户指定的调整项具有权威` : ''}；每张图仅提供其指定用途。`;
  }
  if (outputKind === 'reskin-appendages') {
    const support = has('reskin-design-sheet') ? image('reskin-design-sheet') : image('reskin-target-character');
    return `参考优先级：图1固定分栏排版与连接环/握持轴线位置；${image('reskin-pose-image')}固定配色、光影与飘动走向；${support}${has('reskin-target-weapon') ? `与${image('reskin-target-weapon')}` : ''}提供被遮挡根部、背面细节与精确武器造型。`;
  }
  if (outputKind === 'reskin-paperdoll') {
    const support = has('reskin-design-sheet') ? image('reskin-design-sheet') : image('reskin-target-character');
    return `参考优先级：${image('reskin-pose-image')}对所有可见像素、比例与角度具有最高权威；图1固定拆件偏移位置与球形关节重叠端头范围；${support}仅用于补全被遮挡的胸腹与裙下区域。`;
  }
  if (outputKind === 'reskin-weapon') {
    const source = has('reskin-target-weapon') ? `武器参考图（${image('reskin-target-weapon')}）` : has('reskin-design-sheet') ? `设定图（${image('reskin-design-sheet')}）右侧单独绘制的器物` : `目标角色图（${image('reskin-target-character')}）`;
    return `参考优先级：${image('reskin-weapon-canvas')}对握持点（圆环）与指向（直线）具有最高权威；${source}对武器种类与外观细节具有最高权威；${image('reskin-assembly-guide')}仅用于参照角色体型与手部握姿；每张图仅提供其指定用途。`;
  }
  if (outputKind === 'reskin-exploded') {
    const source = has('reskin-design-sheet') ? `三视图设定图（${image('reskin-design-sheet')}）` : `目标角色图（${image('reskin-target-character')}）`;
    return `参考优先级：${source}对角色整体造型、轮廓、服装剪裁、比例、配色与画风具有最高权威${has('reskin-target-weapon') ? `；武器参考图（${image('reskin-target-weapon')}）对武器拆件具有最高权威` : ''}${has('reskin-part-reference') ? `；补充参考图（${image('reskin-part-reference')}）对指定的调整项具有权威` : ''}；每张图仅提供其指定用途。`;
  }
  if (outputKind === 'reskin-sheet-free') {
    const asked = has('reskin-part-reference') ? `补充参考图（${image('reskin-part-reference')}）仅对用户指定的修改项有效；` : '';
    if (has('reskin-pose-image')) {
      const support = has('reskin-target-companion')
        ? `${image('reskin-target-companion')}（坐骑/魂体参考图）`
        : has('reskin-design-sheet')
          ? `${image('reskin-design-sheet')}（三视图设定图）`
          : `${image('reskin-target-character')}（目标角色图）`;
      const anchor = has('reskin-style-anchor') ? `${image('reskin-style-anchor')}（画风锚点图）对粗黑勾线、折角笔触与硬边色块明暗质感具有最高权威；` : '';
      if (isDesignLeadingWithPose(outputKind, roles)) {
        return `参考优先级：${support}对本页所有背面/侧面部件的视角朝向、后脑勺发型、背部/侧面服装结构与剪裁具有最高权威；${image('reskin-pose-image')}（正面同姿势图）仅用于对齐画风、线稿粗细、明暗质感与配色一致性（严禁将其正脸五官或前胸图案复制到图1背面/侧面槽位）；${anchor}图1固定各槽位排版、留白范围、手腕/脚踝锚点以及实心不留白槽位的外轮廓；${asked}每张图仅提供其指定用途。`;
      }
      return `参考优先级：${image('reskin-pose-image')}（已确认同姿势图）对所有可见外轮廓、头部与身体朝向、左右不对称细节、配色及剪裁具有最高权威；${support}仅用于补全遮挡处与未见细节；${anchor}图1固定各槽位排版、留白范围、手腕/脚踝锚点以及实心不留白槽位的外轮廓；${asked}每张图仅提供其指定用途。`;
    }
    const source = has('reskin-target-companion')
      ? `坐骑/魂体参考图（${image('reskin-target-companion')}）`
      : has('reskin-design-sheet')
        ? `三视图设定图（${image('reskin-design-sheet')}）`
        : `目标角色图（${image('reskin-target-character')}）`;
    const anchor = has('reskin-style-anchor') ? `${image('reskin-style-anchor')}（画风锚点图）对粗黑勾线、折角笔触与硬边色块明暗质感具有最高权威；` : '';
    return `参考优先级：${source}对新部件的外轮廓、设计剪裁、配色、勾线与明暗具有最高权威；${anchor}图1仅固定槽位排版、留白边界、手腕/脚踝锚点及实心不留白槽位的外轮廓；${asked}每张图仅提供其指定用途。`;
  }
  const sheetDesignLeads = isDesignLeadingWithPose(outputKind, roles);
  const character = sheetDesignLeads
    ? (has('reskin-target-companion') ? `坐骑/魂体参考图（${image('reskin-target-companion')}，背面/侧面视角最高权威）与正面同姿势图（${image('reskin-pose-image')}，仅对齐画风与配色，严禁复制正脸）` : `三视图设定图（${image('reskin-design-sheet')}，背面/侧面视角最高权威）与正面同姿势图（${image('reskin-pose-image')}，仅对齐画风与配色，严禁复制正脸）`)
    : has('reskin-pose-image')
      ? `同姿势角色图（${image('reskin-pose-image')}）`
      : has('reskin-target-companion')
        ? `坐骑/魂体参考图（${image('reskin-target-companion')}）`
        : has('reskin-design-sheet')
          ? `三视图设定图（${image('reskin-design-sheet')}）`
          : `目标角色参考图（${image('reskin-target-character')}）`;
  const asked = has('reskin-part-reference') ? `补充参考图（${image('reskin-part-reference')}）仅对用户指定的修改项有效；` : '';
  const anchor = has('reskin-style-anchor') ? `${image('reskin-style-anchor')}（画风锚点图）对勾线粗细、折角笔触与硬边色块明暗质感具有权威；` : '';
  if (hasStyleLock) {
    return `参考优先级：图1对每块部件的位置与尺寸及除头部外所有部件的外轮廓具有最高权威；${character}对角色身份与服饰外观具有最高权威；${anchor}【画风与比例锁定】对线稿粗细与明暗上色质感具有最高权威；${asked}每张图仅提供其指定用途。`;
  }
  return `参考优先级：图1对每块部件的位置与尺寸、除头部外所有部件的外轮廓以及线稿粗细与明暗方式具有最高权威；${character}对角色身份与服饰外观具有最高权威；${asked}每张图仅提供其指定用途。`;
}

function referencePriority(
  input: Pick<FrozenWorkflowGeneration, 'outputKind' | 'references' | 'correctionPrompt'> & { reskinStylePrompt?: string | null },
  repaintCtx?: FocusedRepaintContext,
): string {
  if (isReskinOutputKind(input.outputKind)) return reskinPriority(input.outputKind, input.references.map(ref => ref.roles[0]), Boolean(input.reskinStylePrompt?.trim()), repaintCtx);
  const hasCore = input.references.some(ref => ref.roles.includes('generated-character'));
  if (input.outputKind === 'character-slice') return hasCore ? 'Reference priority: the selected core image is authoritative for character identity, existing visual design and art style; preserve it outside the exploded-sheet transformation and the explicitly requested correction.' : '';
  const identity = hasCore ? 'the selected core image is authoritative for character identity and existing visual design; ' : '';
  const correction = input.correctionPrompt ? 'the current correction may change only the aspect it explicitly names; ' : '';
  return `Reference priority: ${identity}the fixed project style is authoritative for new rendering and any art-style reference may contribute only compatible traits; ${correction}each image may contribute only the purpose stated for it.`;
}
type WorkflowPromptInput = Pick<FrozenWorkflowGeneration, 'outputKind' | 'references' | 'userPrompt' | 'correctionPrompt' | 'richness' | 'handheldScope' | 'parameters'> & Partial<Pick<FrozenWorkflowGeneration, 'ruleVersion' | 'customFinalPrompt' | 'reskinStylePrompt'>>;
const LEGACY_ROLE_PROMPTS = {
  'generated-character': 'preserve this actual generated character identity, costume, colors and visual design',
  'template-pose': 'use only the pose, view and action; do not copy the template character identity',
  'uploaded-reference': 'use the user supplied content reference together with the description',
  'weapon-reference': 'use the selected weapon shape and structure',
  'template-export-layout': 'use only component categories, grouping, relative layout, orientation and variation organization',
  'parent-image': 'use this parent result as the correction target, preserving its original character binding',
  'reskin-parts-sheet': RESKIN_ROLE_PROMPTS['reskin-parts-sheet'],
  'reskin-target-character': RESKIN_ROLE_PROMPTS['reskin-target-character'],
  'reskin-assembly-guide': RESKIN_ROLE_PROMPTS['reskin-assembly-guide'],
  'reskin-mannequin-guide': RESKIN_ROLE_PROMPTS['reskin-mannequin-guide'],
  'reskin-style-anchor': RESKIN_ROLE_PROMPTS['reskin-style-anchor'],
  'reskin-weapon-canvas': RESKIN_ROLE_PROMPTS['reskin-weapon-canvas'],
  'reskin-design-sheet': RESKIN_ROLE_PROMPTS['reskin-design-sheet'],
  'reskin-target-weapon': RESKIN_ROLE_PROMPTS['reskin-target-weapon'],
  'reskin-target-companion': RESKIN_ROLE_PROMPTS['reskin-target-companion'],
  'reskin-pose-image': RESKIN_ROLE_PROMPTS['reskin-pose-image'],
  'reskin-part-reference': RESKIN_ROLE_PROMPTS['reskin-part-reference'],
} as const;
function operationPrompt(input: WorkflowPromptInput, repaintCtx?: FocusedRepaintContext): string {
  const userText = input.userPrompt ?? '';
  const isMultiViewComposite = input.outputKind === 'reskin-pose' && /【多视角同姿势拼板/u.test(userText);
  const singleSecondaryView: 'back' | 'side_right' | 'side_left' | null =
    input.outputKind === 'reskin-pose' && !isMultiViewComposite
      ? (/【独立背面同姿势图】/u.test(userText)
        ? 'back'
        : /【独立侧面同姿势图/u.test(userText)
          ? (/朝向画面左侧（←）/u.test(userText) ? 'side_left' : 'side_right')
          : null)
      : null;
  if (isReskinOutputKind(input.outputKind)) return reskinOperationPrompt(input.outputKind, input.references.map(ref => ref.roles[0]), Boolean(input.reskinStylePrompt?.trim()), repaintCtx, isMultiViewComposite, singleSecondaryView);
  return input.outputKind === 'character-slice' ? splitPrompt(input.richness, input.handheldScope) : input.outputKind === 'export-components' ? PROMPT_SOURCES.export : input.outputKind === 'weapon' ? 'Create one complete independent weapon image using the selected weapon basis, coordinated with the generated character. Do not draw the character holding it.' : 'Create one complete full-body character image. Preserve the selected core character design when one is attached; use pose references only for pose and viewpoint.';
}
function compileLegacyWorkflowPrompt(input: WorkflowPromptInput): string {
  const refs = input.references.map((ref, index) => `Image ${index + 1}: ${ref.roles.map(role => LEGACY_ROLE_PROMPTS[role]).join('; ')}${ref.purpose ? `; user specified purpose: ${ref.purpose}` : ''}.`).join(' ');
  return [refs, input.userPrompt, operationPrompt(input), input.correctionPrompt ? `Apply only this requested correction to the parent result: ${input.correctionPrompt}` : '', input.outputKind !== 'character-slice' ? STYLE_LOCK_PROMPT : '', input.outputKind !== 'character-slice' ? input.parameters.background === 'white' ? 'Pure white background.' : input.parameters.background === 'solid' ? `Uniform solid ${input.parameters.backgroundColor} background.` : 'Transparent background.' : ''].filter(Boolean).join(' ').replace(/[\r\n]+/gu, ' ');
}
export function compileWorkflowPrompt(input: WorkflowPromptInput): string {
  if (input.ruleVersion === 'contract-4.8.1' && !isReskinOutputKind(input.outputKind)) return compileLegacyWorkflowPrompt(input);
  if (isReskinOutputKind(input.outputKind)) {
    if (typeof input.customFinalPrompt === 'string' && input.customFinalPrompt.trim().length > 0) {
      return syncReskinPromptBackgroundHex(
        input.customFinalPrompt.replace(/\r\n/gu, '\n').trim(),
        input.parameters.background === 'solid' ? input.parameters.backgroundColor : undefined,
      );
    }
    const roles = input.references.map(ref => ref.roles[0]);
    const repaintCtx = parseFocusedRepaintContext(input.outputKind, input.userPrompt ?? '', roles);
    const refLines = input.references.map((ref, index) => referencePrompt(ref, index, input.outputKind, roles, repaintCtx)).join('\n');
    const priority = referencePriority(input, repaintCtx);
    const styleNote = (input.reskinStylePrompt ?? '').replace(/\r\n/gu, '\n').trim();
    const rule = operationPrompt(input, repaintCtx);
    const userNote = input.userPrompt.replace(/\r\n/gu, '\n').trim();
    const bgLine = input.parameters.background === 'white'
      ? '纯白背景。'
      : input.parameters.background === 'solid'
        ? `统一使用均匀纯色 ${input.parameters.backgroundColor} 背景。`
        : '透明背景。';
    return [
      `【参考图说明】\n${refLines}`,
      `【参考优先级】\n${priority.replace(/^参考优先级：\s*/u, '')}`,
      styleNote ? `【画风与比例锁定】\n${styleNote}` : '',
      userNote ? `【补充说明与槽位约束】\n${userNote}` : '',
      `【绘制要求】\n${rule}`,
      `【背景要求】\n${bgLine}`,
    ].filter(Boolean).join('\n\n');
  }
  const roles = input.references.map(ref => ref.roles[0]);
  const refs = input.references.map((ref, index) => referencePrompt(ref, index, input.outputKind, roles)).join(' ');
  const rule = operationPrompt(input);
  return [refs, referencePriority(input), input.userPrompt, rule, input.correctionPrompt ? `Apply only this requested correction to the parent result: ${input.correctionPrompt}` : '', input.outputKind !== 'character-slice' ? STYLE_LOCK_PROMPT : '', input.outputKind !== 'character-slice' ? input.parameters.background === 'white' ? 'Pure white background.' : input.parameters.background === 'solid' ? `Uniform solid ${input.parameters.backgroundColor} background.` : 'Transparent background.' : ''].filter(Boolean).join(' ').replace(/[\r\n]+/gu, ' ');
}
