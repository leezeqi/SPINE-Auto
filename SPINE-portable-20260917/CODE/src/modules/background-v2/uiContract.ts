/** A03 UI contract and state projection. Pixel/Host/persistence commands are connected in B/C/D tasks. */
export const BACKGROUND_UI_LAYOUT = Object.freeze({
  minimumViewport: 1280, narrowSidebarUntil: 1359, narrowSidebarWidth: 344,
  sidebarWidth: 360, headerHeight: 60, canvasToolbarHeight: 44, advancedWidth: 480,
  font: 'Microsoft YaHei, Segoe UI, sans-serif', typeScale: { title: 16, section: 14, body: 13, hint: 12 },
  colors: { canvas: '#0f0f0e', panel: '#1b1a17', input: '#23221e', border: '#37352f', text: '#f5f3ee', muted: '#b8b4aa', accent: '#d97757', focus: '#e8a98f' },
  signature: '同坐标黑白底4倍边缘检查窗',
});
export const SIMPLE_SCHEMES = [
  { id: 'standard', label: '标准清理', description: '清除边缘与连通残留，保留主体细节。' },
  { id: 'detail', label: '保留细节', description: '减轻收边，优先保留细线和半透明。' },
  { id: 'strong', label: '加强清理', description: '加大残留清理，误删处可恢复和保护。' },
] as const;
export type SimpleScheme = typeof SIMPLE_SCHEMES[number]['id'];
export type UiTool = 'none' | 'pick-background' | 'clear-point' | 'restore' | 'protect' | 'inspect';
export type UiPhase = 'empty' | 'loading' | 'awaiting-input' | 'idle' | 'processing' | 'stale' | 'failed' | 'saving' | 'save-failed' | 'saved' | 'adopting' | 'exiting' | 'conflict';
export type UiArea = 'canvas' | 'cleanup' | 'compensation' | 'enhancement' | 'footer' | 'advanced-models' | 'advanced-algorithms';
export type ModelUiPhase = 'off' | 'unavailable' | 'waiting-upstream' | 'pending-manual' | 'ready' | 'uploading' | 'running' | 'validating' | 'cancelling' | 'cleanup-blocked' | 'paused' | 'failed';
export type ModelSlot = 'esr' | 'foreground';
export type ModelSlotUiState = {
  phase: ModelUiPhase; resourceReady: boolean; enabled: boolean; mode: 'auto' | 'manual';
  sessionArmed: boolean; inputCurrent: boolean; cleanupRequestId: string | null;
  resourcePhase: 'unknown' | 'not-installed' | 'installing' | 'verifying' | 'ready' | 'failed';
  uploadBytes: { uploaded: number; total: number } | null;
};
export type UiState = {
  viewportWidth: number; sourceLoaded: boolean; sourceValid: boolean; phase: UiPhase;
  generation: number; resultGeneration: number | null; hasLastValidResult: boolean;
  inputRoute: 'unclassified' | 'transparent' | 'trusted-background' | 'unknown-background';
  lastCompletedVersionId: string | null; saveRetrySnapshotId: string | null; saveRetryReady: boolean;
  missingInputs: string[]; error: string | null; dirty: boolean;
  scheme: SimpleScheme; strength: number; tool: UiTool; seedCount: number;
  restoreStrokeCount: number; localRecoveryReady: boolean; localRecoveryReason: string | null;
  undoCount: number; redoCount: number; advanced: 'closed' | 'models' | 'algorithms';
  advancedInvoker: string; editorOpen: boolean;
  models: Record<ModelSlot, ModelSlotUiState>; savedVersionCount: number;
};
export function createModelSlotUiState(): ModelSlotUiState { return {phase:'off',resourceReady:false,enabled:false,mode:'auto',sessionArmed:false,inputCurrent:false,cleanupRequestId:null,resourcePhase:'not-installed',uploadBytes:null}; }
export function createUiState(viewportWidth = 1440): UiState {
  return { viewportWidth, sourceLoaded: false, sourceValid: false, phase: 'empty', generation: 0, resultGeneration: null,
    hasLastValidResult: false, inputRoute:'unclassified', lastCompletedVersionId:null, saveRetrySnapshotId:null, saveRetryReady:false, missingInputs: [], error: null, dirty: false, scheme: 'standard', strength: 50,
    tool: 'none', seedCount: 0, restoreStrokeCount: 0, localRecoveryReady: false, localRecoveryReason: '先恢复误删区域，再选择匹配的透明度和背景色。',
    undoCount: 0, redoCount: 0, advanced: 'closed', advancedInvoker: 'open-advanced', editorOpen: false,
    models:{esr:createModelSlotUiState(),foreground:createModelSlotUiState()},savedVersionCount:0 };
}
type ActionDefinition = { label: string; area: UiArea; effect: 'view' | 'pixels' | 'model-intent' | 'resource-intent' | 'persistence-intent' | 'document' | 'editor'; ownerTask: string };
export const UI_ACTIONS = {
  'view-original': { label: '原图', area: 'canvas', effect: 'view', ownerTask: 'C06' },
  'view-result': { label: '结果', area: 'canvas', effect: 'view', ownerTask: 'C06' },
  'view-compare': { label: '对比', area: 'canvas', effect: 'view', ownerTask: 'C06' },
  'view-alpha': { label: '遮罩', area: 'canvas', effect: 'view', ownerTask: 'C06' },
  'view-background': { label: '棋盘／黑／白', area: 'canvas', effect: 'view', ownerTask: 'C06' },
  'view-zoom': { label: '适合／100%／缩放', area: 'canvas', effect: 'view', ownerTask: 'C06' },
  'inspect-edge': { label: '边缘检查', area: 'canvas', effect: 'view', ownerTask: 'C06' },
  'select-scheme': { label: '清理方案', area: 'cleanup', effect: 'pixels', ownerTask: 'C02' },
  'edit-strength': { label: '清理强度', area: 'cleanup', effect: 'pixels', ownerTask: 'C02' },
  'pick-background': { label: '点选背景色', area: 'cleanup', effect: 'pixels', ownerTask: 'C02' },
  'clear-point': { label: '点除残留', area: 'cleanup', effect: 'pixels', ownerTask: 'C02' },
  'add-seed': { label: '在画布添加点除标记', area: 'cleanup', effect: 'pixels', ownerTask: 'C02' },
  'edit-seed': { label: '编辑／移除点除', area: 'cleanup', effect: 'pixels', ownerTask: 'C02' },
  'edit-cleanup': { label: '清理微调', area: 'cleanup', effect: 'pixels', ownerTask: 'C02' },
  'reset-cleanup-field': { label: '恢复此项自动值', area: 'cleanup', effect: 'pixels', ownerTask: 'C02' },
  'restore': { label: '恢复误删', area: 'compensation', effect: 'pixels', ownerTask: 'C03' },
  'protect': { label: '保护范围', area: 'compensation', effect: 'pixels', ownerTask: 'C03' },
  'edit-brush': { label: '来源／半径／硬度／力度／暂停收边', area: 'compensation', effect: 'pixels', ownerTask: 'C03' },
  'clean-restored': { label: '净化恢复区域', area: 'compensation', effect: 'pixels', ownerTask: 'C03' },
  'edit-enhancement': { label: '配套增强及完整参数', area: 'enhancement', effect: 'pixels', ownerTask: 'C04' },
  'reset-enhancement': { label: '重置此项增强', area: 'enhancement', effect: 'pixels', ownerTask: 'C04' },
  'undo': { label: '撤销', area: 'footer', effect: 'pixels', ownerTask: 'B13' },
  'redo': { label: '重做', area: 'footer', effect: 'pixels', ownerTask: 'B13' },
  'save-version': { label: '保存版本', area: 'footer', effect: 'persistence-intent', ownerTask: 'C08' },
  'save-previous-result': { label: '保存上次完成版本', area: 'footer', effect: 'persistence-intent', ownerTask: 'C08' },
  'retry-save': { label: '重试保存', area: 'footer', effect: 'persistence-intent', ownerTask: 'C08' },
  'reload-current-version': { label: '读取最新版本', area: 'footer', effect: 'view', ownerTask: 'C08' },
  'save-conflict-branch': { label: '将当前工作稿另存为分支', area: 'footer', effect: 'persistence-intent', ownerTask: 'C08' },
  'adopt': { label: '采用并继续拆分', area: 'footer', effect: 'persistence-intent', ownerTask: 'C08' },
  'adopt-original-source': { label: '保留原图采用', area: 'cleanup', effect: 'persistence-intent', ownerTask: 'C08' },
  'view-version': { label: '工作版本', area: 'footer', effect: 'view', ownerTask: 'C08' },
  'restore-version': { label: '恢复此工作版本', area: 'footer', effect: 'document', ownerTask: 'C08' },
  'exit-save-draft': { label: '返回组件拆分', area: 'footer', effect: 'persistence-intent', ownerTask: 'C08' },
  'retry-pixels': { label: '重新处理', area: 'cleanup', effect: 'pixels', ownerTask: 'C02' },
  'open-editor': { label: '手工编辑', area: 'compensation', effect: 'editor', ownerTask: 'C07' },
  'open-advanced': { label: '高级设置', area: 'enhancement', effect: 'view', ownerTask: 'C05' },
  'close-advanced': { label: '返回背景处理', area: 'advanced-algorithms', effect: 'view', ownerTask: 'C09' },
  'edit-professional': { label: '专业算法完整参数', area: 'advanced-algorithms', effect: 'pixels', ownerTask: 'C05' },
  'copy-compatible': { label: '复制为自定义', area: 'advanced-algorithms', effect: 'pixels', ownerTask: 'C05' },
  'enable-model': { label: '启用本地模型', area: 'advanced-models', effect: 'model-intent', ownerTask: 'D01' },
  'edit-model': { label: '模型／设备／全部参数', area: 'advanced-models', effect: 'model-intent', ownerTask: 'D01' },
  'set-model-mode': { label: '自动／手动', area: 'advanced-models', effect: 'model-intent', ownerTask: 'D01' },
  'resume-model': { label: '继续自动调用', area: 'advanced-models', effect: 'model-intent', ownerTask: 'D03' },
  'run-model': { label: '运行模型', area: 'advanced-models', effect: 'model-intent', ownerTask: 'D03' },
  'cancel-model': { label: '取消模型处理', area: 'advanced-models', effect: 'model-intent', ownerTask: 'D02' },
  'retry-model-cleanup': { label: '重试清理', area: 'advanced-models', effect: 'model-intent', ownerTask: 'D02' },
  'install-model': { label: '安装资源', area: 'advanced-models', effect: 'resource-intent', ownerTask: 'D05' },
  'import-model': { label: '导入资源', area: 'advanced-models', effect: 'resource-intent', ownerTask: 'D05' },
  'verify-model': { label: '校验资源', area: 'advanced-models', effect: 'resource-intent', ownerTask: 'D05' },
  'adopt-repairs-as-model-input': { label: '采用当前修补为模型输入', area: 'advanced-models', effect: 'editor', ownerTask: 'D03' },
} as const satisfies Record<string, ActionDefinition>;
export type UiAction = keyof typeof UI_ACTIONS;
export type ActionAvailability = { visible: boolean; enabled: boolean; reason: string | null };
const activeModelPhases: ModelUiPhase[] = ['uploading','running','validating','cancelling'];
const allModels = (state: UiState) => Object.values(state.models);
const hostBusy = (state: UiState) => allModels(state).some(m=>activeModelPhases.includes(m.phase));
const cleanupBlocked = (state: UiState) => allModels(state).some(m=>m.phase==='cleanup-blocked');
export function currentResultReady(state: UiState): boolean {
  return state.sourceValid && state.hasLastValidResult && state.resultGeneration===state.generation && state.missingInputs.length===0
    && ['idle','saved'].includes(state.phase) && !state.editorOpen && !hostBusy(state) && !cleanupBlocked(state)
    && allModels(state).every(m=>!m.enabled || m.inputCurrent && ['ready','paused'].includes(m.phase));
}
export function actionAvailability(state: UiState, action: UiAction, slot: ModelSlot='foreground'): ActionAvailability {
  const spec=UI_ACTIONS[action], model=state.models[slot];
  const visible=action==='close-advanced'?state.advanced!=='closed':spec.area==='advanced-models'?state.advanced==='models':spec.area==='advanced-algorithms'?state.advanced==='algorithms':true;
  const result=(enabled:boolean,reason:string|null=null)=>({visible,enabled:visible&&enabled,reason:visible?(enabled?null:reason):'在对应高级页面操作。'});
  if(state.viewportWidth<BACKGROUND_UI_LAYOUT.minimumViewport)return result(false,'请将桌面窗口宽度调整到至少1280像素。');
  if(state.editorOpen)return result(false,'请先完成或关闭图片编辑。');
  if(action==='close-advanced')return result(state.advanced!=='closed');
  if(action==='open-advanced')return result(true);
  if(action==='reload-current-version')return result(state.phase==='conflict','当前没有版本冲突。');
  if(spec.effect==='view')return result(state.sourceLoaded||action==='view-version',state.sourceLoaded?null:'先载入图片。');
  if(['saving','adopting','exiting'].includes(state.phase))return result(false,'正在保存或退出，请等待事务完成。');
  if(action==='cancel-model')return result(['uploading','running','validating'].includes(model.phase),model.phase==='cancelling'?'正在等待本地进程退出。':'当前没有运行中的模型。');
  if(action==='retry-model-cleanup')return result(model.phase==='cleanup-blocked'&&model.cleanupRequestId!==null&&!hostBusy(state),'需保留清理失败的requestId，并等待当前请求退出。');
  if(spec.effect==='resource-intent')return result(!hostBusy(state)&&!cleanupBlocked(state)&&!allModels(state).some(m=>['installing','verifying'].includes(m.resourcePhase)),'先完成当前推理、清理或资源操作。');
  if(action==='exit-save-draft')return result(!cleanupBlocked(state),'本地请求尚未释放，请到高级重试清理后返回。');
  if(action==='restore-version')return result(state.savedVersionCount>0&&!hostBusy(state)&&!cleanupBlocked(state),state.savedVersionCount>0?'先结束当前本地请求，再恢复工作版本。':'当前没有已保存工作版本。');
  if(action==='save-previous-result')return result(state.hasLastValidResult&&state.lastCompletedVersionId!==null,'尚无绑定完整配置的已完成版本。');
  if(action==='retry-save')return result(state.phase==='save-failed'&&state.saveRetrySnapshotId!==null&&state.saveRetryReady,'需先恢复失败时冻结的完整保存快照。');
  if(action==='save-conflict-branch')return result(state.phase==='conflict'&&state.saveRetrySnapshotId!==null&&state.saveRetryReady,'需保留完整工作稿快照，才能另存分支。');
  if(!state.sourceLoaded||!state.sourceValid)return result(false,'先载入有效图片。');
  if(action==='adopt-original-source')return result(state.inputRoute==='unknown-background'&&!hostBusy(state)&&!cleanupBlocked(state),'仅对背景不确定的有效原图提供；须先结束本地请求。');
  if(action==='save-version'||action==='adopt'||action==='adopt-repairs-as-model-input')return result(currentResultReady(state),'当前参数尚无可提交的有效结果。');
  if(action==='clean-restored')return result(state.restoreStrokeCount>0&&state.localRecoveryReady,state.localRecoveryReason??'请选择可匹配的恢复笔迹、透明度和背景色。');
  if(action==='clear-point')return result(state.tool==='clear-point'||state.seedCount<5,'已达到5个点，请先移除一个标记。');
  if(action==='add-seed')return result(state.tool==='clear-point'&&state.seedCount<5,'需启用点除工具且少于5个标记。');
  if(action==='edit-seed')return result(state.seedCount>0,'当前没有点除标记。');
  if(action==='undo')return result(state.undoCount>0,'没有可撤销操作。');
  if(action==='redo')return result(state.redoCount>0,'没有可重做操作。');
  if(action==='run-model'||action==='resume-model'){
    if(action==='resume-model'&&model.mode!=='auto')return result(false,'手动模式请使用运行模型。');
    if(!model.enabled)return result(false,'先启用此模型槽。');
    if(!model.resourceReady||model.resourcePhase!=='ready')return result(false,'资源未就绪，请安装、导入或校验。');
    if(hostBusy(state)||cleanupBlocked(state)||allModels(state).some(m=>['installing','verifying'].includes(m.resourcePhase)))return result(false,'等待当前模型请求或资源操作结束并确认释放；清理失败时先重试清理。');
    if(model.phase==='waiting-upstream'||slot==='foreground'&&state.models.esr.enabled&&!state.models.esr.inputCurrent)return result(false,'上游模型尚未更新，请先运行上游。');
    return result(true);
  }
  if(action==='retry-pixels')return result(['failed','stale'].includes(state.phase)&&state.missingInputs.length===0,state.missingInputs.length?state.missingInputs.join('；'):'无需重新处理。');
  if(action==='edit-professional'||action==='copy-compatible')return result(state.advanced==='algorithms','请打开高级中的专业算法页。');
  return result(true);
}
export function projectUiStatus(state: UiState): {text:string;live:'polite';showsPrevious:boolean;uploadPercent:number|null} {
  const models=allModels(state),priority:ModelUiPhase[]=['cleanup-blocked','cancelling','uploading','running','validating','waiting-upstream','pending-manual','failed','unavailable','paused'];
  const current=priority.map(phase=>models.find(m=>m.phase===phase&&(m.enabled||['cleanup-blocked','cancelling','uploading','running','validating'].includes(phase)))).find(Boolean);
  const phase=current?.phase;let text:string;
  if(state.phase==='conflict')text='版本已被更新，请保留现场并重新读取版本。';
  else if(state.phase==='save-failed')text=state.error??'保存失败，已保留冻结快照，可以重试。';
  else if(['saving','adopting','exiting'].includes(state.phase))text=state.phase==='exiting'?'正在结束处理并保存工作稿…':state.phase==='saving'?'正在保存版本…':'正在保存并采用…';
  else if(state.phase==='failed')text=state.error??'处理失败，调整参数后可重试。';
  else if(phase==='cleanup-blocked')text='本地请求清理失败，请到高级重试清理；释放前不能启动新请求。';
  else if(state.missingInputs.length)text=state.missingInputs.join('；');
  else if(phase==='cancelling')text='正在等待本地进程退出…';
  else if(phase==='uploading')text='正在上传到本地推理服务…';
  else if(phase==='running')text='本地推理中…';
  else if(phase==='validating')text='正在校验模型结果…';
  else if(phase==='waiting-upstream')text='等待上游模型更新。';
  else if(phase==='pending-manual')text='模型参数已更改，请到高级运行。';
  else if(phase==='failed')text='模型失败，已暂停自动调用。';
  else if(phase==='unavailable')text='模型资源未就绪，请到高级安装、导入或校验。';
  else if(phase==='paused')text='自动调用已暂停；可查看保留结果，在高级明确继续。';
  else if(state.phase==='processing'||state.phase==='stale')text='更新中，显示上次有效结果。';
  else if(state.phase==='loading')text='正在载入原图…';
  else if(!state.sourceLoaded)text='选择图片后自动生成标准清理预览。';
  else if(currentResultReady(state))text=state.phase==='saved'?'版本已保存。':'预览已更新。';
  else text='请补齐输入后继续处理。';
  const p=current?.uploadBytes;
  return {text,live:'polite',showsPrevious:state.hasLastValidResult&&!currentResultReady(state),uploadPercent:phase==='uploading'&&p&&Number.isFinite(p.total)&&p.total>0&&Number.isFinite(p.uploaded)?Math.round(Math.max(0,Math.min(p.total,p.uploaded))/p.total*100):null};
}
export function selectUiTool(state: UiState, tool: UiTool): UiState {
  const actions:Record<Exclude<UiTool,'none'>,UiAction>={'pick-background':'pick-background','clear-point':'clear-point',restore:'restore',protect:'protect',inspect:'inspect-edge'};
  if(state.editorOpen||tool!=='none'&&!actionAvailability(state,actions[tool]).enabled)return state;
  return {...state,tool:state.tool===tool?'none':tool};
}
export function closeAdvanced(state: UiState): { state: UiState; focusTarget: string|null } {
  if(!actionAvailability(state,'close-advanced').enabled)return {state,focusTarget:null};
  return {state:{...state,advanced:'closed'},focusTarget:state.advancedInvoker};
}
export const SCHEME_SWITCH_POLICY = { replace:['automatic-cleanup-values'], preserve:['strength','manual-field-overrides','point-seeds-and-tolerances','restore-strokes','protection','local-recoveries','enhancements','model-configuration'], modelInvocations:0, history:'one-command', result:'invalidate-preview-generation' } as const;
export const VERSION_RESTORE_POLICY={modelInvocations:0,resourceOperations:0,sessionArmed:{esr:false,foreground:false},pixels:'read-saved-rgba',dirtyDraft:'persist-before-replacing',failure:'remain-with-current-draft-and-retry'} as const;
export const EXIT_DRAFT_POLICY={effect:'cancel-and-confirm-then-persist-draft',success:'return-to-original-split-entry',failure:'remain-on-page-with-frozen-retry-snapshot',cleanupBlocked:'retain-requestId-and-require-cleanup-retry',adopt:false} as const;
export const SAVE_RECOVERY_POLICIES = {
  previous:{input:'lastCompletedVersionId',bind:'that-version-rgba-and-config-and-source-refs',effect:'save-as-new-version',never:'combine-old-rgba-with-current-draft-config'},
  retry:{input:'saveRetrySnapshotId',bind:'same-frozen-transaction-payload',requires:'references-revalidated-and-CAS-current',onConflict:'retain-snapshot-and-offer-reload-or-branch'},
  conflictBranch:{input:'saveRetrySnapshotId',effect:'create-distinct-document-branch',parent:'frozen-parent-version',never:'overwrite-latest-document'},
  original:{input:'immutable-original-source',effect:'adopt-unchanged-source-in-new-branch',cleanupStrength:0,clear:['specialStages','enhancements','seeds','restoreStrokes','localRecoveries','protection','professional','modelSlots'],retain:'previous-working-draft',label:'保留原图；未执行残留清理'},
} as const;
/** F12 application is implemented by C07/B14, not by this projection module. */
export const F12_RETURN_POLICIES = {
  protection: { requires:['documentId','sourceSnapshotId','coordinateFrameId','expectedRevision','maskRef'], effect:'update-protection-only', preserve:['source','base','cleanup','enhancements','models','seeds','restoreStrokes','localRecoveries'], conflict:'retain-both-and-reject-stale-return' },
  baked: { requires:['documentId','parentVersionId','sourceSnapshotId','coordinateFrameId','expectedRevision','rgbaRef','newSnapshotId'], effect:'new-source-and-base-branch', initial:{strength:0,specialStages:[],enhancements:[],seeds:[],restoreStrokes:[],localRecoveries:[],protection:null,professionalActive:false,professionalConfig:null,esrEnabled:false,foregroundEnabled:false,rgbSemantics:'unknown'}, parent:'immutable-original-recipe' },
} as const;
