import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Brush, Check, Clock3, Eraser, Hand, Lasso, Move, Pipette, Redo2, Save, Shield, Square, Undo2, WandSparkles, X } from 'lucide-react'
import { projectDb, type ReadyImageRecord } from '../role-production-workbench/projectDb'
import type { WorkflowRecord } from '../role-production-workbench/workflowContracts'
import type { SourceKey } from '../image-processing/workSource'
import { openCutoutDocument, loadCutoutDocument, saveCutoutDraft, adoptCutoutWorkingVersion, selectCutoutWorkingVersion, loadSourcePixels, type CutoutWorkingVersion, type CutoutDocument, type CutoutDraftInput } from '../role-production-workbench/cutoutWorkspaceRepository'
import { saveCutoutWholeImageVersion, savePixelCandidateWithCutRepository } from '../workflow-pixels/browser'
import { listProjectImages, getProject } from '../role-production-workbench/projectRepository'
import { ENGINE_DESCRIPTORS, RECIPE_PRESET_DESCRIPTORS, getRecipePreset, getDefaultRecipe } from '../cutout-processing'
import type { CutoutRecipe, CutoutStage, Raster } from '../cutout-processing/types'
import { CUTOUT_MODEL_REGISTRY, getCutoutModelRegistration } from '../cutout-models/registry'
import type { CutoutModelId, CutoutModelParameters } from '../cutout-models/contracts'
import { CutoutModelPanel } from '../cutout-models/CutoutModelPanel'
import { runModelRaster } from '../cutout-models/rasterClient'
import { CutoutCanvas, type CanvasGesture } from './CutoutCanvas'
import { ParameterControls, fromHex, toHex } from './ParameterControls'
import { StageControls } from './StageControls'
import { CUTOUT_CHOICES, CUTOUT_CHOICE_GROUPS, choiceValue, groupedParameters } from './cutoutChoices'
import { applyStroke, moveSelection, strokeCoverage, type Point, type SelectionOperation, type Stroke } from './manualPixels'
import { applyManualCommand, selectionMask, type ManualCommand, type SelectionShape } from './manualRecipe'
import { RgbaHistory } from './rgbaHistory'
import { saveEditedComponentVersion } from '../role-production-workbench/componentPixelEditingRepository'
import { Modal } from '../workflow-workbench/ui'
import './cutout-workspace.css'
import {BackgroundWorkspace} from '../background-workspace/BackgroundWorkspace'
import {openBackgroundWorkspace} from '../background-workspace/session'
import type {BackgroundWorkspaceSession} from '../background-workspace/contracts'

type Tool = 'pan' | 'sample' | 'erase' | 'restore' | 'paint' | 'rect' | 'lasso' | 'keep' | 'remove' | 'color-erase' | 'move' | 'background-clear'
type Constraint = { kind: 'keep' | 'remove'; stroke: Stroke }
type Config = { edgeBackgroundColor?: [number, number, number]; preSmoothing: boolean; algorithm: CutoutRecipe | null; modelParameters: CutoutModelParameters | null; extraStages: CutoutStage[]; constraints: Constraint[]; roi: SelectionShape[]; secondarySourceKey?: SourceKey }
const emptyConfig = (): Config => ({ preSmoothing: false, algorithm: null, modelParameters: null, extraStages: [], constraints: [], roi: [] })
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const snapshot = <T,>(value: T): Record<string, unknown> => JSON.parse(JSON.stringify(value)) as Record<string, unknown>
const asRaster = (value: { sourceKey: SourceKey; rgba: Uint8ClampedArray | Uint8Array }): Raster => ({ width: value.sourceKey.width, height: value.sourceKey.height, rgba: new Uint8ClampedArray(value.rgba) })
function preserveSampling(recipe: CutoutRecipe, previous: CutoutRecipe): CutoutRecipe {
  if (recipe.engineId !== previous.engineId) return recipe
  if (recipe.engineId === 'framekit-chroma' && previous.engineId === 'framekit-chroma') recipe.parameters.samples = structuredClone(previous.parameters.samples.slice(0, recipe.mode === 'global' ? 1 : 5))
  if (recipe.engineId === 'soft-channel-matte' && previous.engineId === 'soft-channel-matte') { recipe.parameters.samples = structuredClone(previous.parameters.samples); recipe.parameters.backgroundColor = previous.parameters.backgroundColor }
  if (recipe.engineId === 'timesheet-chroma' && previous.engineId === 'timesheet-chroma') { recipe.parameters.sample = structuredClone(previous.parameters.sample); if (previous.parameters.backgroundColor) recipe.parameters.backgroundColor = previous.parameters.backgroundColor }
  if (recipe.engineId === 'foreground-unmix' && previous.engineId === 'foreground-unmix') recipe.parameters.backgroundColor = previous.parameters.backgroundColor
  if (recipe.engineId === 'linear-luma' && previous.engineId === 'linear-luma') recipe.parameters.backgroundColor = previous.parameters.backgroundColor
  if (recipe.engineId === 'linear-chroma' && previous.engineId === 'linear-chroma') recipe.parameters.backgroundColors = structuredClone(previous.parameters.backgroundColors)
  if (recipe.engineId === 'frameronin-image-matte' && previous.engineId === 'frameronin-image-matte') { recipe.parameters.sample = previous.parameters.sample ? structuredClone(previous.parameters.sample) : undefined; if (previous.parameters.backgroundColor) recipe.parameters.backgroundColor = previous.parameters.backgroundColor }
  return recipe
}
const tools: ReadonlyArray<{ id: Tool; label: string; icon: typeof Hand; shortcut: string; advanced?: boolean }> = [
  { id: 'pan', label: '平移', icon: Hand, shortcut: 'H' }, { id: 'sample', label: '取色', icon: Pipette, shortcut: 'I' },
  { id: 'erase', label: '擦除', icon: Eraser, shortcut: 'E' }, { id: 'restore', label: '恢复', icon: Undo2, shortcut: 'R' },
  { id: 'paint', label: '画笔', icon: Brush, shortcut: 'B' }, { id: 'rect', label: '矩形', icon: Square, shortcut: 'M' },
  { id: 'lasso', label: '套索', icon: Lasso, shortcut: 'L' }, { id: 'keep', label: '保护', icon: Shield, shortcut: 'K' },
  { id: 'remove', label: '删除', icon: X, shortcut: 'D' }, { id: 'color-erase', label: '取色清除', icon: Pipette, shortcut: 'C' },
  { id: 'background-clear', label: '按色清除', icon: WandSparkles, shortcut: 'G' },
  { id: 'move', label: '移动像素', icon: Move, shortcut: 'V', advanced: true },
]

type CutoutWorkspaceProps = {
  project: WorkflowRecord; image: ReadyImageRecord; closeRequest?: number; returnLabel?: string; workspaceKind?: 'background' | 'image-editor'; presentation?: 'page' | 'floating'; inactive?: boolean; onOpenWorkspace?: (kind: 'background' | 'image-editor') => void; onBranchCreated?: (imageId: string) => void; onClose: () => void; onSaved: () => void
}
/** Route real whole-image background drafts through the v2 resource-preserving workspace. */
export function CutoutWorkspace(props:CutoutWorkspaceProps) {
  const [loaded,setLoaded]=useState<{key:string;kind:'legacy'|'ready'|'blocked'|'error';session?:BackgroundWorkspaceSession;error?:string}|null>(null)
  const key=[props.project.projectId,props.image.imageId,props.image.pixelHash,props.workspaceKind??'background'].join('/')
  useEffect(()=>{
    let active=true,session:BackgroundWorkspaceSession|undefined
    setLoaded(null)
    void (async()=>{
      if(props.workspaceKind==='image-editor'||props.image.kind==='component-output'){
        const row=await projectDb.cutoutDocuments.where('[projectId+sourceImageId+sourcePixelHash]').equals([props.project.projectId,props.image.imageId,props.image.pixelHash]).first()
        if(active)setLoaded({key,kind:row?.backgroundV2?'blocked':'legacy'})
        return
      }
      const opened=await openBackgroundWorkspace(props.project.projectId,props.image.imageId)
      if(opened.kind==='ready'){session=opened.session;if(!active){session.dispose();return;}session.setInactive(!!props.inactive);setLoaded({key,kind:'ready',session})}
      else if(active)setLoaded({key,kind:'legacy'})
    })().catch(reason=>{if(active)setLoaded({key,kind:'error',error:message(reason)})})
    return()=>{active=false;session?.dispose()}
  },[key])
  useEffect(()=>{loaded?.session?.setInactive(!!props.inactive)},[loaded?.session,props.inactive])
  if(!loaded||loaded.key!==key)return <div role="status">正在读取完整图像…</div>
  if(loaded.kind==='legacy')return <LegacyCutoutWorkspace {...props}/>
  if(loaded.kind==='ready')return <BackgroundWorkspace session={loaded.session!} projectId={props.project.projectId} imageName={props.image.fileName} returnLabel={props.returnLabel} closeRequest={props.closeRequest} inactive={props.inactive} onClose={props.onClose} onSaved={props.onSaved} onBranchCreated={props.onBranchCreated}/>
  return <section role="alert"><p>{loaded.kind==='blocked'?'此图已有背景处理工作稿，请返回背景处理继续编辑。':loaded.error}</p><button onClick={props.onClose}>返回</button></section>
}

function LegacyCutoutWorkspace({ project, image, closeRequest = 0, returnLabel = '返回组件拆分', workspaceKind = 'background', presentation = 'page', inactive = false, onOpenWorkspace, onClose, onSaved }: CutoutWorkspaceProps) {
  const editing = workspaceKind === 'image-editor', tab: 'refine' | 'background' = editing ? 'refine' : 'background'
  const componentEditing = image.kind === 'component-output'
  const floating = presentation === 'floating'
  const bindAutomaticSource = !componentEditing && (!editing || project.workflow.forms.splitSourceImageId === image.imageId)
  const [document, setDocument] = useState<CutoutDocument | null>(null), documentRef = useRef<CutoutDocument | null>(null)
  const projectRevision = useRef(project.revision), [source, setSource] = useState<Raster | null>(null), [rgba, setRgba] = useState<Uint8ClampedArray | null>(null)
  const [engineId, setEngineId] = useState(''), [config, setConfig] = useState<Config>(emptyConfig), [manualPreset, setManualPreset] = useState('')
  const [commands, setCommands] = useState<ManualCommand[]>([]), commandsRef = useRef(commands), redoCommands = useRef<ManualCommand[]>([]), pixelHistory = useRef(new RgbaHistory())
  const [tool, setTool] = useState<Tool>('pan'), [sampleKey, setSampleKey] = useState('sample')
  const [selection, setSelection] = useState<SelectionShape[]>([]), [selectionOperation, setSelectionOperation] = useState<SelectionOperation>('replace'), [path, setPath] = useState<Point[]>([])
  const [radius, setRadius] = useState(12), [hardness, setHardness] = useState(.8), [opacity, setOpacity] = useState(1), [color, setColor] = useState<[number, number, number]>([0, 0, 0]), [tolerance, setTolerance] = useState(28), [connected, setConnected] = useState(true)
  const [softness, setSoftness] = useState(8), [backgroundColor, setBackgroundColor] = useState<[number, number, number]>([255, 255, 255])
  const [showSelection, setShowSelection] = useState(false), [limitSelection, setLimitSelection] = useState(true)
  const [clearTarget, setClearTarget] = useState<{ color: [number, number, number]; point?: Point; background: boolean; autoApply: boolean } | null>(null)
  const [clearPreview, setClearPreview] = useState<{ rgba: Uint8ClampedArray; base: Uint8ClampedArray; signature: string; changedPixels: number } | null>(null), [clearBusy, setClearBusy] = useState(false)
  const clearEpoch = useRef(0)
  const [viewMode, setViewMode] = useState<'result' | 'original' | 'mask'>('result'), [background, setBackground] = useState<'checker' | 'black' | 'white'>('checker')
  const [processing, setProcessing] = useState(false), [saving, setSaving] = useState(false), [ready, setReady] = useState(false), [dirty, setDirty] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('正在读取完整图像…')
  const [request, setRequest] = useState(0), epoch = useRef(0), worker = useRef<Worker | null>(null), modelAbort = useRef<AbortController | null>(null), modelBase = useRef<{ key: string; raster: Raster } | null>(null)
  const smoothedSource = useRef<Raster | null>(null);
  const [secondaryImages, setSecondaryImages] = useState<ReadyImageRecord[]>([]), secondary = useRef<Raster | undefined>(undefined)
  const pendingOperation = useRef<{ rgba: Uint8ClampedArray; identity: string; adoptId: string; componentId: string } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false), [versions, setVersions] = useState<CutoutWorkingVersion[]>([]);
  const [adoptedHash, setAdoptedHash] = useState<string | null>(null);
  const [pendingBranch, setPendingBranch] = useState<{ config: Config; engineId: string } | null>(null);
  const [closing, setClosing] = useState(false), pendingWrite = useRef<Promise<unknown>>(Promise.resolve()), draftFailed = useRef(false)
  const stroke = useRef<{ base: Uint8ClampedArray; coverage: Uint8Array; points: Point[]; tool: Tool; start: Point } | null>(null)
  const current = useRef({ config, engineId, commands, rgba, ready, dirty, manualPreset, tab, selection, viewMode, background })
  current.current = { config, engineId, commands, rgba, ready, dirty, manualPreset, tab, selection, viewMode, background }; commandsRef.current = commands
  const width = source?.width ?? 1, height = source?.height ?? 1
  const selectedMask = useMemo(() => selectionMask(width, height, selection), [width, height, selection])
  const clearCommand = useMemo<Extract<ManualCommand, { kind: 'clear-color' }> | null>(() => clearTarget ? ({ kind: 'clear-color', options: { color: clearTarget.background ? backgroundColor : clearTarget.color, point: clearTarget.point, tolerance, softness, connected: !clearTarget.background && connected }, selection: limitSelection ? selection : [] }) : null, [clearTarget, backgroundColor, tolerance, softness, connected, limitSelection, selection])
  const clearSignature = JSON.stringify(clearCommand)
  const clearReady = !!clearPreview && clearPreview.base === rgba && clearPreview.signature === clearSignature
  const clearActive = clearTarget !== null
  function cancelClear(showNotice = false) { clearEpoch.current++; setClearTarget(null); setClearPreview(null); setClearBusy(false); if (showNotice) { setNotice('已取消颜色清除预览，当前像素保持不变'); setError('') } }
  function chooseTool(next: Tool) { cancelClear(); setTool(next); setError('') }
  function applyClear() {
    if (!clearCommand || !clearReady || !clearPreview) return
    commitManual(clearCommand, clearPreview.rgba); setNotice(clearPreview.changedPixels ? `已清除 ${clearPreview.changedPixels.toLocaleString()} 个像素，可撤销` : '当前范围没有匹配颜色，请调整颜色或容差'); cancelClear()
  }
  function removeBackground() {
    if (!rgba || processing || saving || !ready) return
    setTool('background-clear'); setViewMode('result'); setError(''); setClearTarget({ color: backgroundColor, background: true, autoApply: true })
  }
  useEffect(() => {
    if (!clearCommand || !rgba || !source) return
    setClearBusy(true); setClearPreview(null)
    let active = true
    const token = ++clearEpoch.current
    const nextWorker = new Worker(new URL('./manualColorPreview.worker.ts', import.meta.url), { type: 'module', name: 'manual-color-preview' })
    const timer = setTimeout(() => nextWorker.postMessage({ id: 1, rgba, width, height, options: clearCommand.options, selection: selectionMask(width, height, clearCommand.selection) }), 100)
    nextWorker.onmessage = event => {
      if (!active || clearEpoch.current !== token) return
      nextWorker.terminate(); setClearBusy(false)
      if (event.data.error || !(event.data.rgba instanceof Uint8ClampedArray) || event.data.rgba.length !== rgba.length) { setError(event.data.error || '颜色清除预览尺寸不一致'); return }
      const preview = { rgba: event.data.rgba as Uint8ClampedArray, base: rgba, signature: clearSignature, changedPixels: event.data.changedPixels as number }
      if (clearTarget?.autoApply) {
        commitManual(clearCommand, preview.rgba); cancelClear(); setNotice(preview.changedPixels ? `已按背景色去除 ${preview.changedPixels.toLocaleString()} 个像素，可撤销` : '当前范围没有匹配背景色，可在画布取色后重试')
      } else { setClearPreview(preview); setNotice(`清除预览 · ${preview.changedPixels.toLocaleString()} 个像素，应用后才会保存`) }
    }
    nextWorker.onerror = () => { if (active && clearEpoch.current === token) { nextWorker.terminate(); setClearBusy(false); setError('颜色清除预览失败，可取消后重试') } }
    return () => { active = false; clearTimeout(timer); nextWorker.terminate() }
  }, [clearCommand, rgba, source, width, height, clearSignature])
  const masks = useMemo(() => {
    const keep = new Uint8Array(width * height), remove = new Uint8Array(width * height)
    for (const constraint of config.constraints) { const coverage = strokeCoverage(width, height, constraint.stroke), target = constraint.kind === 'keep' ? keep : remove; for (let i = 0; i < coverage.length; i++) target[i] = Math.max(target[i], coverage[i]) }
    return { keep, remove }
  }, [width, height, config.constraints])

  const stable = useRef<typeof current.current | null>(null);
  function useDocument(value: CutoutDocument) { documentRef.current = value; setDocument(value) }
  function cancel() { epoch.current++; worker.current?.terminate(); worker.current = null; modelAbort.current?.abort(); setProcessing(false) }
  function changed(next?: Config, nextEngine = current.current.engineId, branch = false) {
    if (saving) return
    const state = current.current
    if (!branch && state.commands.some(command => command.kind !== 'stroke' || command.stroke.tool === 'paint')) { setPendingBranch({ config: next ?? state.config, engineId: nextEngine }); return }
    if (state.ready && !stable.current) stable.current = state
    cancel(); if (next) setConfig(next); setEngineId(nextEngine); setReady(false); setDirty(true); setError(''); setRequest(n => n + 1)
  }
  function cancelPreview() {
    cancel()
    const previous = stable.current
    if (previous) { setConfig(previous.config); setEngineId(previous.engineId); setCommands(previous.commands); setRgba(previous.rgba); setReady(previous.ready); setDirty(previous.dirty); stable.current = null; setError(''); setNotice('已恢复调节前的像素、参数和手工修复') }
  }
  function metadata(): CutoutDraftInput {
    const state = current.current
    return { stage: state.tab, selectedEngineId: state.engineId || null, engineParameters: snapshot(state.config.algorithm?.parameters ?? state.config.modelParameters ?? {}), editorPresetId: state.manualPreset || null,
      recipe: { schema: 'cutout-workspace-1', ...snapshot(state.config) }, manualEdits: state.commands.map(snapshot), viewState: { selection: state.selection, mode: state.viewMode, background: state.background }, rgba: state.rgba ?? undefined }
  }
  async function saveDraft() {
    if (!documentRef.current || !current.current.rgba || !current.current.ready || stroke.current) return
    const data = metadata(), captured = current.current
    const task = pendingWrite.current.then(async () => {
      const doc = documentRef.current!
      const saved = await saveCutoutDraft(doc.documentId, data, doc.revision); useDocument(saved); draftFailed.current = false
      if (current.current === captured) setDirty(false)
    })
    pendingWrite.current = task.then(() => undefined, () => undefined)
    try { await task } catch (reason) { draftFailed.current = true; setError(message(reason)); throw reason }
  }
  useEffect(() => {
    let active = true
    void openCutoutDocument(project.projectId, image.imageId).then(async opened => {
      const loaded = await loadCutoutDocument(opened.document.documentId)
      if (!active) return
      projectRevision.current = opened.project.revision; useDocument(loaded.document); setAdoptedHash(loaded.workingVersion?.pixelHash ?? null)
      const base = asRaster(loaded.sourcePixels); setSource(base)
      setRgba(new Uint8ClampedArray(loaded.draftPixels?.rgba ?? loaded.adoptedPixels?.rgba ?? base.rgba))
      const stored = loaded.document.recipe.schema === 'cutout-workspace-1' ? loaded.document.recipe as unknown as Config : emptyConfig()
      setConfig({ ...emptyConfig(), ...stored }); setEngineId(loaded.document.selectedEngineId ?? ''); setManualPreset(loaded.document.editorPresetId ?? (editing ? 'minipaint-fine' : ''))
      setCommands(loaded.document.manualEdits as unknown as ManualCommand[])
      const savedView = loaded.document.viewState
      if (Array.isArray(savedView.selection)) setSelection(savedView.selection as SelectionShape[])
      if (savedView.mode === 'result' || savedView.mode === 'original' || savedView.mode === 'mask') setViewMode(savedView.mode)
      if (savedView.background === 'checker' || savedView.background === 'black' || savedView.background === 'white') setBackground(savedView.background)
      if (stored.secondarySourceKey) secondary.current = asRaster(await loadSourcePixels(project.projectId, stored.secondarySourceKey))
      if (!active) return
      setReady(!!loaded.draftPixels || !!loaded.adoptedPixels || editing); setNotice(loaded.draftPixels || loaded.adoptedPixels ? '已恢复保存的像素与参数' : editing ? (componentEditing ? '仅编辑当前组件；恢复工具使用这份组件的原始像素' : '选择左侧工具修复当前图片；应用后保存新版本') : '选择去背景方案，调节参数实时查看结果')
    }).catch(reason => { if (active) setError(message(reason)) })
    void listProjectImages(project.projectId).then(images => { if (active) setSecondaryImages(images.filter((v): v is ReadyImageRecord => v.workingStatus === 'ready' && v.imageId !== image.imageId && v.source.width === image.source.width && v.source.height === image.source.height)) })
    return () => { active = false; epoch.current++; worker.current?.terminate(); modelAbort.current?.abort(); }
  }, [project.projectId, image.imageId])

  useEffect(() => {
    if (!request || !source) return
    const timer = setTimeout(() => {
      const state = current.current, token = ++epoch.current
      if (!state.engineId) { setProcessing(false); return }
      if (state.config.algorithm?.engineId === 'framekit-chroma' && !state.config.algorithm.parameters.samples.length) { setNotice('请在画布上采样背景后预览'); setProcessing(false); return }
      if (state.config.algorithm?.mode === 'double-background' && !secondary.current) { setNotice('选择同尺寸的第二背景图后预览'); return }
      if (state.config.preSmoothing && !smoothedSource.current) { setNotice('请先运行已选择的模型辅助平滑'); setProcessing(false); return }
      const modelKey = `${state.engineId}:${state.config.preSmoothing}:${JSON.stringify(state.config.modelParameters)}`
      const needsModel = !state.config.algorithm && state.engineId !== 'existing-alpha'
      if (needsModel && modelBase.current?.key !== modelKey) { setNotice('参数已更新，点击运行本地模型生成预览'); setProcessing(false); return }
      setProcessing(true); setNotice('正在更新原尺寸预览…')
      const nextWorker = new Worker(new URL('./workspace.worker.ts', import.meta.url), { type: 'module', name: 'cutout-live-preview' }); worker.current = nextWorker
      nextWorker.onmessage = event => {
        if (event.data.id !== token || epoch.current !== token || worker.current !== nextWorker) return
        nextWorker.terminate(); worker.current = null; setProcessing(false)
        if (event.data.error) { setError(event.data.error); return }
        if (!(event.data.rgba instanceof Uint8ClampedArray) || event.data.rgba.length !== source.rgba.length) { setError('精修响应像素尺寸不一致'); return }
        pixelHistory.current.clear(); stable.current = null; setRgba(event.data.rgba); setReady(true); setNotice('原尺寸预览已更新'); setDirty(true)
      }
      nextWorker.onerror = () => { if (epoch.current === token) { nextWorker.terminate(); worker.current = null; setProcessing(false); setError('精修计算失败，当前保存结果仍保留') } }
      const roi = selectionMask(source.width, source.height, state.config.roi)
      nextWorker.postMessage({ id: token, source, algorithmSource: state.config.preSmoothing ? smoothedSource.current : undefined, base: needsModel ? modelBase.current?.raster : undefined, secondary: secondary.current, algorithm: state.config.algorithm, stages: state.config.extraStages, backgroundColors: [state.config.edgeBackgroundColor ?? [255, 255, 255]], keepMask: masks.keep, removeMask: masks.remove, roiMask: roi ?? undefined, commands: state.commands })
    }, 160)
    return () => clearTimeout(timer)
  }, [request, source])

  useEffect(() => { if (!dirty || !ready || processing || saving || draftFailed.current) return; const timer = setTimeout(() => { void saveDraft().catch(() => undefined) }, 700); return () => clearTimeout(timer) }, [dirty, ready, processing, saving, rgba, config, commands, manualPreset, selection, viewMode, background])
  useEffect(() => { if (closeRequest) { if (!dirty && !clearActive && !processing && !saving) onClose(); else { cancelClear(); setClosing(true) } } }, [closeRequest])
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (current.current.dirty || draftFailed.current) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [])

  function chooseEngine(id: string) {
    setViewMode('result')
    const choice = CUTOUT_CHOICES.find(value => value.value === id), model = getCutoutModelRegistration(id)
    let algorithm = choice ? getDefaultRecipe(choice.engineId, choice.mode, { width, height }) : null
    if (algorithm && config.algorithm?.engineId === algorithm.engineId) algorithm = preserveSampling(algorithm, config.algorithm)
    else if (algorithm?.engineId === 'framekit-chroma') algorithm.parameters.samples = []
    changed({ ...config, algorithm, modelParameters: model ? structuredClone(model.defaultParameters) : null, extraStages: [] }, choice?.engineId ?? id)
  }
  function updateParameter(key: string, value: unknown) {
    if (!config.algorithm) return
    const parameters = { ...config.algorithm.parameters, [key]: value } as Record<string, unknown>;
    if (config.algorithm.engineId === 'timesheet-chroma' && (key === 'sampleRadius' || key === 'sample')) delete parameters.backgroundColor;
    changed({ ...config, algorithm: { ...config.algorithm, preset: 'custom', parameters } as CutoutRecipe })
  }
  async function runModel(externalSignal?: AbortSignal) {
    if (!source) return
    cancel(); const token = ++epoch.current; setProcessing(true); setReady(false); setError(''); setNotice('正在执行本地模型…')
    const state = current.current, modelKey = `${state.engineId}:${state.config.preSmoothing}:${JSON.stringify(state.config.modelParameters)}`
    try {
      const inferenceSource = state.config.preSmoothing ? smoothedSource.current : source; if (!inferenceSource) throw new Error('请先运行模型辅助平滑');
      let result: Raster
      {
        if (!state.config.modelParameters) throw new Error('模型参数不可用')
        const controller = new AbortController(); modelAbort.current = controller
        externalSignal?.addEventListener('abort', () => controller.abort(), { once: true });
        result = (await runModelRaster({ modelId: state.engineId as CutoutModelId, sourceKey: `${image.imageId}:${image.pixelHash}`, source: inferenceSource, parameters: state.config.modelParameters }, controller.signal)).raster
      }
      if (epoch.current !== token) return
      modelBase.current = { key: modelKey, raster: result }; setProcessing(false); setRequest(n => n + 1)
    } catch (reason) { if (epoch.current === token) { setError(message(reason)); setProcessing(false) } }
  }

  async function runSmoothing(signal: AbortSignal) {
    if (!source) return
    cancel(); const token = ++epoch.current, controller = new AbortController(); modelAbort.current = controller
    signal.addEventListener('abort', () => controller.abort(), { once: true }); setProcessing(true); setReady(false); setError('')
    try {
      const result = await runModelRaster({ modelId: 'svl-esr-smoothing', sourceKey: `${image.imageId}:${image.pixelHash}`, source, parameters: { device: 'auto' } }, controller.signal)
      if (epoch.current !== token) return
      smoothedSource.current = result.raster; modelBase.current = null; setProcessing(false); setRequest(n => n + 1)
    } catch (reason) { if (epoch.current === token) { setProcessing(false); setError(message(reason)) } }
  }
  function commitManual(command: ManualCommand, result?: Uint8ClampedArray) {
    if (!source || !rgba) return
    try {
      const next = result ?? applyManualCommand(rgba, source.rgba, width, height, command)
      if (!pixelHistory.current.record(rgba, next, command.kind)) return
      setRgba(next); setCommands([...commands, command]); redoCommands.current = []; setReady(true); setDirty(true); setError('')
    } catch (reason) { setRgba(rgba); setError(message(reason)) }
  }
  function historyAction(redo = false) {
    if (!source || !rgba || processing || saving || stroke.current || clearActive) return
    if (redo) {
      const command = redoCommands.current.pop(); if (!command) return
      const next = [...commands, command]; setCommands(next)
      setRgba(pixelHistory.current.canRedo ? pixelHistory.current.redo(rgba) : applyManualCommand(rgba, source.rgba, width, height, command)); setDirty(true)
    } else {
      const command = commands[commands.length - 1]; if (!command || !pixelHistory.current.canUndo) return
      redoCommands.current.push(command); setCommands(commands.slice(0, -1))
      if (pixelHistory.current.canUndo) { setRgba(pixelHistory.current.undo(rgba)); setDirty(true) } else changed()
    }
  }
  function gesture(event: CanvasGesture) {
    if (!source || !rgba || saving || processing || (clearActive && !['color-erase', 'background-clear'].includes(tool))) return
    const bounded = { x: Math.max(0, Math.min(width, event.point.x)), y: Math.max(0, Math.min(height, event.point.y)) }
    if (event.phase === 'start') {
      if (event.point.x < 0 || event.point.y < 0 || event.point.x >= width || event.point.y >= height) return
      if (tool === 'sample') {
        const x = Math.floor(bounded.x), y = Math.floor(bounded.y), i = (y * width + x) * 4, pixels = editing ? rgba : source.rgba, rgb: [number, number, number] = [pixels[i], pixels[i + 1], pixels[i + 2]]
        if (tab === 'refine') { setColor(rgb); setNotice('已从当前结果采样画笔颜色'); return }
        if (config.algorithm?.engineId === 'framekit-chroma') {
          const samples = config.algorithm.parameters.samples
          if (config.algorithm.mode === 'global') { updateParameter('samples', [{ x, y, color: rgb }]); return }
          if (samples.length >= 5) { setError('最多保留 5 个采样点，请先清空采样点'); return }
          updateParameter('samples', [...samples, { x, y, color: rgb }])
        } else if (config.algorithm?.engineId === 'soft-channel-matte') {
          if (sampleKey === 'backgroundColor') { updateParameter('backgroundColor', rgb); return }
          const samples = config.algorithm.parameters.samples
          if (samples.length >= 5) { setError('最多保留 5 个采样点，请先清空采样点'); return }
          updateParameter('samples', [...samples, { x, y, color: rgb }])
        } else if (config.algorithm?.engineId === 'timesheet-chroma') {
          updateParameter('sample', { x, y })
        } else if (config.algorithm?.engineId === 'linear-chroma') {
          const colors = config.algorithm.parameters.backgroundColors
          if (colors.length >= 5) { setError('最多保留5个背景色，请先移除一个取样色'); return }
          updateParameter('backgroundColors', [...colors, rgb])
        } else if (config.algorithm) {
          const key = sampleKey.toLowerCase().includes('color') ? sampleKey : 'sample'
          const parameters = { ...config.algorithm.parameters, [key]: key.toLowerCase().includes('color') ? rgb : { x, y }, ...(key === 'sample' ? { backgroundColor: rgb } : {}) }
          changed({ ...config, algorithm: { ...config.algorithm, preset: 'custom', parameters } as CutoutRecipe })
        }
        return
      }
      if (processing) return
      if (tool === 'color-erase' || tool === 'background-clear') {
        const point = { x: Math.floor(bounded.x), y: Math.floor(bounded.y) }, i = (point.y * width + point.x) * 4
        if (!rgba[i + 3]) { setNotice('这里已经透明，请点击仍有颜色的像素'); return }
        if (limitSelection && selectedMask && !selectedMask[point.y * width + point.x]) { setNotice('请在选区内取色，或关闭仅限当前选区'); return }
        const picked: [number, number, number] = [rgba[i], rgba[i + 1], rgba[i + 2]]
        if (tool === 'background-clear') setBackgroundColor(picked)
        setClearTarget({ color: picked, point, background: tool === 'background-clear', autoApply: false }); setViewMode('result'); setError(''); return
      }
      setViewMode('result'); stroke.current = { base: rgba, coverage: new Uint8Array(width * height), points: [bounded], tool, start: bounded }; setPath(['rect', 'lasso'].includes(tool) ? [bounded] : [])
    }
    const active = stroke.current
    if (!active) return
    if (event.phase === 'cancel') { setRgba(active.base); stroke.current = null; setPath([]); return }
    if (event.phase !== 'start') active.points.push(bounded)
    if (active.tool === 'rect') setPath([active.start, { x: bounded.x, y: active.start.y }, bounded, { x: active.start.x, y: bounded.y }, active.start])
    if (active.tool === 'lasso') setPath([...active.points])
    const brush: Stroke = { tool: active.tool === 'restore' ? 'restore' : active.tool === 'paint' ? 'paint' : 'erase', points: active.points, radius, hardness, opacity, color }
    const coverage = strokeCoverage(width, height, { ...brush, points: active.points.slice(-2) }, active.coverage);
    if (['erase', 'restore', 'paint'].includes(active.tool)) setRgba(applyStroke(active.base, source.rgba, coverage, brush, selectedMask))
    if (event.phase !== 'end') return
    stroke.current = null; setPath([])
    if (active.tool === 'rect' || active.tool === 'lasso') {
      const points = active.tool === 'rect' ? [active.start, { x: bounded.x, y: active.start.y }, bounded, { x: active.start.x, y: bounded.y }] : active.points
      const operation = event.shift ? 'add' : event.alt ? 'subtract' : selectionOperation
      setSelection(operation === 'replace' ? [{ points, operation }] : [...selection, { points, operation }]); setDirty(true)
    } else if (active.tool === 'keep' || active.tool === 'remove') changed({ ...config, constraints: [...config.constraints, { kind: active.tool, stroke: brush }] })
    else if (active.tool === 'move') {
      if (!selectedMask) { setError('请先创建选区'); return }
      const dx = Math.round(bounded.x - active.start.x), dy = Math.round(bounded.y - active.start.y)
      try { const moved = moveSelection(active.base, width, height, selectedMask, dx, dy); commitManual({ kind: 'move', dx, dy, selection }, moved.rgba); setSelection(selection.map(shape => ({ ...shape, points: shape.points.map(point => ({ x: point.x + dx, y: point.y + dy })) }))) } catch (reason) { setError(message(reason)) }
    } else {
      try {
        const result = applyStroke(active.base, source.rgba, active.coverage, brush, selectedMask)
        if (pixelHistory.current.record(active.base, result, active.tool)) { setCommands([...commands, { kind: 'stroke', stroke: { ...brush, points: [...brush.points] }, selection }]); redoCommands.current = []; setRgba(result); setReady(true); setDirty(true) }
      } catch (reason) { setRgba(active.base); setError(message(reason)) }
    }
  }

  async function adopt(saveWhole = false, saveSelection = false, closeAfterSave = false) {
    if (!documentRef.current || !rgba || !ready || processing || saving || clearActive) return
    const frozenInput = { ...metadata(), rgba: rgba.slice() }, frozenEpoch = epoch.current, frozenSelection = selectedMask?.slice();
    if (saveSelection && (!frozenSelection || !frozenSelection.some(v => v > 0))) { setError('请先创建非空选区'); return }
    const identity = JSON.stringify({ ...frozenInput, rgba: undefined, saveWhole, saveSelection });
    if (!pendingOperation.current || pendingOperation.current.rgba !== rgba || pendingOperation.current.identity !== identity) pendingOperation.current = { rgba, identity, adoptId: `cutout-adopt:${crypto.randomUUID()}`, componentId: `cutout-selection:${crypto.randomUUID()}` };
    const operation = pendingOperation.current;
    setSaving(true); setError('')
    try {
      await pendingWrite.current
      if (epoch.current !== frozenEpoch) throw new Error('预览已变化，请等待当前预览后再采用')
      const doc = documentRef.current, adopted = await adoptCutoutWorkingVersion(doc.documentId, frozenInput, { expectedDocumentRevision: doc.revision, expectedProjectRevision: projectRevision.current, bindSplitSource: bindAutomaticSource, operationId: operation.adoptId })
      useDocument(adopted.document); projectRevision.current = adopted.project.revision; setAdoptedHash(adopted.workingVersion.pixelHash); setDirty(false)
      if (componentEditing) {
        await saveEditedComponentVersion({ projectId: project.projectId, image, sourceKey: adopted.sourceKey, editRevision: commands.length, expectedRevision: projectRevision.current, operationId: operation.componentId })
        const latest = await getProject(project.projectId); if (latest) projectRevision.current = latest.revision
      } else if (saveWhole) { await saveCutoutWholeImageVersion(project.projectId, adopted.sourceKey, { expectedRevision: projectRevision.current, operationId: `cutout-whole:${adopted.workingVersion.workingVersionId}` }); const latest = await getProject(project.projectId); if (latest) projectRevision.current = latest.revision }
      if (!componentEditing && saveSelection && frozenSelection) {
        let left = width, top = height, right = -1, bottom = -1, pixelCount = 0
        for (let p = 0; p < frozenSelection.length; p++) if (frozenSelection[p]) { left = Math.min(left, p % width); right = Math.max(right, p % width); top = Math.min(top, Math.floor(p / width)); bottom = Math.max(bottom, Math.floor(p / width)); pixelCount++ }
        const rect = { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }, mask = new Uint8Array(rect.width * rect.height), operationId = operation.componentId
        for (let y = 0; y < rect.height; y++) for (let x = 0; x < rect.width; x++) mask[y * rect.width + x] = frozenSelection[(y + top) * width + x + left]
        await savePixelCandidateWithCutRepository({ projectId: project.projectId, image, candidate: { id: operationId, sourceKey: adopted.sourceKey, kind: 'connected-region', rect, mask: { width: rect.width, height: rect.height, data: mask }, pixelCount }, adoption: { draftId: operationId, editRevision: commands.length }, options: { expectedRevision: projectRevision.current, operationId } })
        const latest = await getProject(project.projectId); if (latest) projectRevision.current = latest.revision
      }
      pendingOperation.current = null; onSaved(); setNotice(componentEditing ? '已保存组件新版本，原组件保留' : saveSelection ? '已保存选区组件，可继续选择下一件' : saveWhole ? '已保存独立整图版本' : '已采用精修工作图，组件拆分将使用这份像素'); if (closeAfterSave || (!componentEditing && !saveWhole && !saveSelection)) onClose()
    } catch (reason) { setError(message(reason)) } finally { setSaving(false) }
  }
  async function showVersions() {
    if (!documentRef.current) return
    const rows = await projectDb.cutoutWorkingVersions.filter(version => version.documentId === documentRef.current!.documentId).toArray()
    setVersions(rows.sort((a, b) => b.createdAt - a.createdAt)); setHistoryOpen(true)
  }
  async function restoreVersion(version: CutoutWorkingVersion) {
    if (!documentRef.current || !ready || !rgba || processing || saving || clearActive) return
    const frozen = { ...metadata(), rgba: rgba.slice() }; setSaving(true); setError('')
    try {
      await pendingWrite.current
      let doc = documentRef.current
      if (dirty || doc.draftPixelHash !== adoptedHash) {
        const preserved = await adoptCutoutWorkingVersion(doc.documentId, frozen, { expectedDocumentRevision: doc.revision, expectedProjectRevision: projectRevision.current, bindSplitSource: bindAutomaticSource, operationId: `cutout-preserve:${crypto.randomUUID()}` })
        doc = preserved.document; useDocument(doc); projectRevision.current = preserved.project.revision
      }
      const restored = await selectCutoutWorkingVersion(doc.documentId, version.workingVersionId, { expectedDocumentRevision: doc.revision, expectedProjectRevision: projectRevision.current, bindSplitSource: bindAutomaticSource })
      const loaded = await loadCutoutDocument(doc.documentId)
      if (!loaded.adoptedPixels) throw new Error('工作版本像素缺失')
      cancel(); setRequest(0); useDocument(loaded.document); projectRevision.current = restored.project.revision; setAdoptedHash(restored.workingVersion.pixelHash)
      const settings = loaded.document.recipe.schema === 'cutout-workspace-1' ? loaded.document.recipe as unknown as Config : emptyConfig()
      setConfig({ ...emptyConfig(), ...settings }); setEngineId(loaded.document.selectedEngineId ?? ''); setManualPreset(loaded.document.editorPresetId ?? (editing ? 'minipaint-fine' : '')); setCommands(loaded.document.manualEdits as unknown as ManualCommand[])
      setRgba(new Uint8ClampedArray(loaded.adoptedPixels.rgba)); setSelection(Array.isArray(loaded.document.viewState.selection) ? loaded.document.viewState.selection as SelectionShape[] : [])
      secondary.current = settings.secondarySourceKey ? asRaster(await loadSourcePixels(project.projectId, settings.secondarySourceKey)) : undefined
      pixelHistory.current.clear(); redoCommands.current = []; modelBase.current = null; smoothedSource.current = null; stable.current = null; setReady(true); setDirty(false); setHistoryOpen(false); setNotice(componentEditing ? '已恢复组件工作版本' : '已恢复所选工作版本及其拆分来源'); onSaved()
    } catch (reason) { setError(message(reason)) } finally { setSaving(false) }
  }
  async function closeWithDraft() {
    if (processing || !ready && dirty) { setError('当前参数尚未生成完整预览，请先完成预览或恢复已保存版本'); return }
    setSaving(true)
    try { await saveDraft(); await pendingWrite.current; onClose() } catch (reason) { setError(message(reason)) } finally { setSaving(false) }
  }
  async function openOtherWorkspace() {
    if (!onOpenWorkspace || processing || saving || clearActive || (!ready && dirty)) return
    setSaving(true); setError('')
    try { await saveDraft(); await pendingWrite.current; onOpenWorkspace(editing ? 'background' : 'image-editor') }
    catch (reason) { setError(message(reason)) } finally { setSaving(false) }
  }
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (inactive || target?.closest('input, textarea, select, [contenteditable="true"]') || saving || closing || pendingBranch || historyOpen) return
      if (event.key === 'Escape' && clearActive) { event.preventDefault(); cancelClear(true); return }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); historyAction(event.shiftKey); return }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') { event.preventDefault(); historyAction(true); return }
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const chosen = tools.find(item => item.shortcut.toLowerCase() === event.key.toLowerCase())
      if (chosen && (editing ? !['keep', 'remove'].includes(chosen.id) : ['pan', 'sample', 'rect', 'lasso', 'keep', 'remove'].includes(chosen.id)) ) { event.preventDefault(); chooseTool(chosen.id) }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [rgba, commands, processing, saving, closing, pendingBranch, historyOpen, editing, clearActive, inactive])
  const descriptor = ENGINE_DESCRIPTORS.find(v => v.id === engineId), modelRegistration = getCutoutModelRegistration(engineId)
  const stages = config.algorithm?.stages ?? config.extraStages
  function applyPreset(preset: 'standard' | 'fine-line-protection') {
    if (!config.algorithm) return;
    const recipe = preserveSampling(getRecipePreset(config.algorithm.engineId, config.algorithm.mode, preset, { width, height }), config.algorithm);
    changed({ ...config, algorithm: recipe });
  }
  function changeStages(next: CutoutStage[]) { changed(config.algorithm ? { ...config, algorithm: { ...config.algorithm, preset: 'custom', stages: next } } : { ...config, extraStages: next }) }
  const parameters = config.algorithm ? groupedParameters(config.algorithm) : null
  const activeChoice = CUTOUT_CHOICES.find(item => item.value === choiceValue(engineId, config.algorithm))
  const sample = (key: string) => { setSampleKey(key); setTool('sample'); setNotice('点击主画布中的背景取色；封闭空白可单独取样') }
  const brushTool = ['erase', 'restore', 'paint'].includes(tool)
  if (!source || !rgba) return <div className="cutout-loading" role={error ? 'alert' : 'status'}><p>{error || notice}</p>{!floating && <button onClick={onClose}>{returnLabel}</button>}</div>
  return <div className={'cutout-workspace ' + (editing ? 'cutout-image-editor' : 'cutout-background-page')} data-cutout-workspace data-workspace-kind={workspaceKind} data-presentation={presentation} data-inactive={inactive} data-preview-ready={ready} data-component-editing={componentEditing} data-color-preview={clearActive}>
    <header className="cutout-header">
      {!floating && <button disabled={saving} onClick={() => { cancelClear(); if (dirty) setClosing(true); else onClose() }}><ArrowLeft size={17} />{returnLabel}</button>}
      {!floating && <div className="cutout-title"><strong>{editing ? (componentEditing ? '组件编辑' : '图片编辑') : '自动去背景'}</strong><span title={image.fileName}>{image.fileName}</span></div>}
      <span className="cutout-spacer" />
      {editing && !floating && <button disabled={!ready || processing || saving || clearActive} onClick={removeBackground}><WandSparkles size={16} />一键去背景</button>}
      {onOpenWorkspace && !floating && <button aria-haspopup={!editing ? 'dialog' : undefined} disabled={processing || saving || clearActive || (!ready && dirty)} onClick={() => void openOtherWorkspace()}>{editing ? '打开去背景' : '手工编辑'}</button>}
      <button disabled={saving || processing || clearActive} onClick={() => void showVersions().catch(reason => setError(message(reason)))}><Clock3 size={16} />工作版本</button>
      {editing && <><button disabled={!pixelHistory.current.canUndo || processing || saving || clearActive} onClick={() => historyAction()}><Undo2 size={16} />撤销</button><button disabled={!pixelHistory.current.canRedo || processing || saving || clearActive} onClick={() => historyAction(true)}><Redo2 size={16} />重做</button></>}
      <button className={componentEditing ? "cutout-primary" : ""} disabled={!ready || processing || saving || clearActive} onClick={() => void adopt(true)}><Save size={16} />{componentEditing ? "保存组件新版本" : "保存整图版本"}</button>
      {floating ? <button className="cutout-primary" disabled={!ready || processing || saving || clearActive} onClick={() => void adopt(true, false, true)}><Check size={16} />应用并关闭</button> : !componentEditing && <button className="cutout-primary" disabled={!ready || processing || saving || clearActive} onClick={() => void adopt()}><Check size={16} />采用并继续拆分</button>}
    </header>
    <div className="cutout-body">
      {editing && <nav className="cutout-tools" aria-label="图片编辑工具">{tools.filter(item => !['keep', 'remove'].includes(item.id)).map(item => <button key={item.id} title={item.label + ' (' + item.shortcut + ')'} aria-pressed={tool === item.id} disabled={processing || saving} onClick={() => chooseTool(item.id)}><item.icon size={19} /><span>{item.label}</span></button>)}</nav>}
      <div className="cutout-center">
        <div className="cutout-viewbar">
          <div role="group" aria-label="预览内容">{([['result', '结果'], ['original', '原图'], ['mask', '遮罩']] as const).map(([value, label]) => <button key={value} aria-pressed={viewMode === value} onClick={() => setViewMode(value)}>{label}</button>)}</div>
          {!editing && tool !== 'pan' && <button className="cutout-current-action" onClick={() => setTool('pan')}>{tools.find(item => item.id === tool)?.label}中 · 完成</button>}
          <span className="cutout-spacer" />
          <div role="group" aria-label="预览衬底">{([['checker', '棋盘格'], ['black', '黑底'], ['white', '白底']] as const).map(([value, label]) => <button key={value} aria-pressed={background === value} onClick={() => setBackground(value)}>{label}</button>)}</div>
        </div>
        <CutoutCanvas width={width} height={height} rgba={clearReady && clearPreview ? clearPreview.rgba : rgba} original={source.rgba} mode={viewMode} background={background} selection={!editing || showSelection || ['rect', 'lasso', 'move'].includes(tool) ? selectedMask : null} keepMask={editing ? null : masks.keep} removeMask={editing ? null : masks.remove} path={path} pan={tool === 'pan'} disabled={saving || processing || !!clearTarget?.autoApply} onGesture={gesture} />
        <div className={'cutout-status ' + (error ? 'cutout-error' : '')} role={error ? 'alert' : 'status'}><span>{error || (clearBusy ? "正在计算颜色清除范围…" : notice)}</span>{clearActive && <button onClick={() => cancelClear(true)}>取消清除预览</button>}{(processing || stable.current) && <button onClick={cancelPreview}>取消预览</button>}{draftFailed.current && <button disabled={saving || !ready} onClick={() => void saveDraft().catch(() => undefined)}>重试保存工作稿</button>}<span className="cutout-spacer" /><small>{saving ? '正在保存…' : dirty ? '工作稿有更新' : adoptedHash && document?.draftPixelHash === adoptedHash ? '已采用的工作图' : document?.draftPixelHash ? '工作稿已保存 · 尚未采用' : '工作稿'}</small></div>
      </div>
      <aside className="cutout-properties">
        <div className="cutout-panel-heading"><h2>{editing ? '编辑属性' : '背景处理'}</h2><span>{editing ? '当前工具' : '实时预览'}</span></div>
        <fieldset className="cutout-property-scroll" disabled={saving}>
          {!editing ? <>
            <label className="cutout-field cutout-scheme"><span>处理方案</span><select aria-label="处理方案" value={choiceValue(engineId, config.algorithm)} onChange={e => chooseEngine(e.target.value)}>
              <option value="">请选择处理方案…</option>
              {CUTOUT_CHOICE_GROUPS.map(group => <optgroup label={group} key={group}>{CUTOUT_CHOICES.filter(item => item.group === group).map(item => <option value={item.value} key={item.value}>{item.label}</option>)}</optgroup>)}
              <optgroup label="已有透明图"><option value="existing-alpha">保留现有透明度</option></optgroup>
              <optgroup label="本地模型">{CUTOUT_MODEL_REGISTRY.filter(item => item.role !== 'pre-smoothing').map(item => <option key={item.id} value={item.id}>{item.displayName}</option>)}</optgroup>
            </select></label>
            {!engineId && <div className="cutout-empty-guide"><strong>先选择适合背景的方案</strong><p>白底、纯色底可从色键开始；弓弦围住的空白可用连通取样；复杂背景可选本地模型。</p><p>处理后切换黑底与白底，检查残边和细线。</p></div>}
            {descriptor && config.algorithm && parameters && <>
              <p className="cutout-hint">{activeChoice?.description}{config.algorithm.engineId === 'framekit-chroma' && config.algorithm.mode === 'connected' ? ' 点击外部背景；弓内空白再补一个点。' : ''}</p>
              {config.algorithm.engineId === 'soft-channel-matte' && <div className="cutout-scope-guide" data-soft-background-scope={config.algorithm.mode}>
                <strong>{config.algorithm.mode === 'connected' ? '处理外部背景与已点选的内部空白' : config.algorithm.mode === 'global' ? '处理全图同色，包括封闭空白' : '按通道范围生成透明度'}</strong>
                <p>{config.algorithm.mode === 'connected' ? '弓弦围住的白区不会连接到图像边缘。点选内部白区即可清除，其他未选中的白色高光继续保留。' : config.algorithm.mode === 'global' ? '无需逐区点选；与背景同色的高光也会受到影响。' : '默认 0–255 保留全部像素。白底可降低通道上限；相同亮度的高光也会受影响。'}</p>
                {config.algorithm.mode === 'connected' && <><button aria-pressed={tool === 'sample' && sampleKey === 'samples'} onClick={() => { sample('samples'); setNotice('点击弓弦围住的白色空白；每次添加一个内部去除区域，最多5个') }}>点选内部空白 · {config.algorithm.parameters.samples.length} 区</button>{config.algorithm.parameters.samples.length > 0 && <button onClick={() => updateParameter('samples', [])}>清空内部取样</button>}</>}
                {config.algorithm.mode !== 'channel' && <button className="cutout-scope-alternative" onClick={() => { const recipe = config.algorithm!; changed({ ...config, algorithm: { ...recipe, mode: recipe.mode === 'connected' ? 'global' : 'connected', preset: 'custom' } as CutoutRecipe }) }}>{config.algorithm.mode === 'connected' ? '改用全图同色去底' : '改用外部与点选区域'}</button>}
              </div>}
              <div className="cutout-common-parameters" data-common-parameters><ParameterControls specs={parameters.common.filter(spec => !(config.algorithm!.engineId === 'soft-channel-matte' && config.algorithm!.mode === 'connected' && spec.key === 'samples'))} values={config.algorithm.parameters as unknown as Record<string, unknown>} onChange={updateParameter} onSample={sample} /></div>
              {config.algorithm.mode === 'double-background' && <label className="cutout-field"><span>第二背景图</span><select aria-label="第二背景图" value={config.secondarySourceKey?.imageId ?? ''} onChange={e => { const second = secondaryImages.find(i => i.imageId === e.target.value); secondary.current = undefined; if (!second) { changed({ ...config, secondarySourceKey: undefined }); return } void loadSourcePixels(project.projectId, second.source).then(pixels => { secondary.current = asRaster(pixels); changed({ ...config, secondarySourceKey: second.source }) }).catch(reason => setError(message(reason))) }}><option value="">选择同尺寸图像…</option>{secondaryImages.map(item => <option key={item.imageId} value={item.imageId}>{item.fileName}</option>)}</select></label>}
              <details className="cutout-section" data-more-parameters><summary>更多参数{parameters.more.length ? '（' + parameters.more.length + '项）' : ''}</summary>
                <ParameterControls specs={parameters.more} values={config.algorithm.parameters as unknown as Record<string, unknown>} onChange={updateParameter} onSample={sample} />
                <div className="cutout-preset"><select aria-label="参数预设" value={config.algorithm.preset} onChange={e => e.target.value !== 'custom' ? applyPreset(e.target.value as 'standard' | 'fine-line-protection') : changed({ ...config, algorithm: { ...config.algorithm!, preset: 'custom' } })}>{RECIPE_PRESET_DESCRIPTORS.filter(preset => !preset.engineId || (preset.engineId === descriptor.id && preset.mode === config.algorithm!.mode)).map(preset => <option key={preset.id} value={preset.id}>{preset.label}</option>)}<option value="custom">自定义</option></select><button onClick={() => applyPreset('standard')}>恢复参考参数</button></div>
              </details>
            </>}
            {modelRegistration && config.modelParameters && <CutoutModelPanel modelId={modelRegistration.id} parameters={config.modelParameters} onParameters={parameters => { modelBase.current = null; changed({ ...config, modelParameters: parameters }) }} onRun={signal => runModel(signal)} disabled={processing || saving} />}
            {engineId && <>
              <details className="cutout-section" data-edge-processing><summary>边缘处理{stages.length ? '（' + stages.length + '项）' : ''}</summary>
                {!config.algorithm && config.extraStages.some(stage => ['residual-to-black', 'residual-desaturate'].includes(stage.id)) && <label className="cutout-field"><span>边缘净色参考色</span><input type="color" aria-label="边缘净色参考色" value={toHex(config.edgeBackgroundColor ?? [255, 255, 255])} onChange={e => changed({ ...config, edgeBackgroundColor: fromHex(e.target.value) })} /></label>}
                <StageControls stages={stages} pixelCount={width * height} onChange={changeStages} />
              </details>
              <details className="cutout-section"><summary>范围与保护</summary><p className="cutout-hint">保护弓弦与高光，或限制要处理的区域。</p><div className="cutout-context-tools">{tools.filter(item => ['pan', 'rect', 'lasso', 'keep', 'remove'].includes(item.id)).map(item => <button key={item.id} aria-pressed={tool === item.id} disabled={processing} onClick={() => setTool(item.id)}><item.icon size={16} />{item.label}</button>)}</div>
                {['keep', 'remove'].includes(tool) && <ParameterControls specs={[{ key: 'radius', label: '标记半径', kind: 'number', minimum: .5, maximum: 150, step: .5, unit: 'source-px', description: '按源图像素标记保护或删除范围' }]} values={{ radius }} onChange={(_, value) => setRadius(Number(value))} />}
                <button disabled={!selectedMask} onClick={() => changed({ ...config, roi: structuredClone(selection) })}>仅处理当前选区</button><button disabled={!config.roi.length} onClick={() => changed({ ...config, roi: [] })}>恢复全图范围</button><button disabled={!config.constraints.length} onClick={() => changed({ ...config, constraints: [] })}>清空保护 / 删除笔画</button><button disabled={!selection.length} onClick={() => setSelection([])}>取消选区</button>
              </details>
              <details className="cutout-section"><summary>模型辅助平滑</summary><label className="cutout-checkbox"><input type="checkbox" checked={config.preSmoothing} onChange={event => changed({ ...config, preSmoothing: event.target.checked })} />启用辅助平滑</label>{config.preSmoothing && <CutoutModelPanel modelId="svl-esr-smoothing" parameters={{ device: 'auto' }} onParameters={() => undefined} onRun={runSmoothing} disabled={processing || saving} />}</details>
              <button className="cutout-full-width" disabled={processing} onClick={() => changed()}>重新预览</button>
            </>}
          </> : <>
            <h2 className="cutout-tool-heading">{tools.find(item => item.id === tool)?.label}</h2>
            {brushTool && <ParameterControls specs={[{ key: 'radius', label: '笔刷半径', kind: 'number', minimum: .5, maximum: 150, step: .5, unit: 'source-px', description: '按当前图像像素计算' }, { key: 'hardness', label: '笔刷硬度', kind: 'number', minimum: 0, maximum: 1, step: .01, description: '0为柔软，1为硬边' }, { key: 'opacity', label: '笔刷不透明度', kind: 'number', minimum: 0, maximum: 1, step: .01, description: '一笔内重复覆盖不累加' }]} values={{ radius, hardness, opacity }} onChange={(key, value) => { if (key === 'radius') setRadius(Number(value)); if (key === 'hardness') setHardness(Number(value)); if (key === 'opacity') setOpacity(Number(value)) }} />}
            {['paint', 'sample'].includes(tool) && <label className="cutout-field"><span>画笔颜色</span><input type="color" aria-label="画笔颜色" value={toHex(color)} onChange={e => setColor(fromHex(e.target.value))} /></label>}
            {tool === 'restore' && <p className="cutout-hint">{componentEditing ? '从打开时的组件 PNG 恢复像素。' : '从这张图片的原始像素恢复。'}松开鼠标记为一次撤销。</p>}
            {tool === 'sample' && <p className="cutout-hint">点击当前结果取画笔颜色。需要删除颜色时，选择“取色清除”。</p>}
            {tool === 'pan' && <div className="cutout-empty-guide"><strong>{componentEditing ? '当前组件，独立编辑' : '直接选择左侧工具'}</strong><p>拖动平移，滚轮缩放。擦除与恢复用于局部修补；取色清除可一次清理相似颜色。</p><button onClick={() => chooseTool('color-erase')}><Pipette size={16} />取色清除</button></div>}
            {tool === 'move' && <p className="cutout-hint">先框选或套索选择像素，再拖动到目标位置。</p>}
            {['color-erase', 'background-clear'].includes(tool) && <>
              <p className="cutout-hint">{tool === 'background-clear' ? '按背景色清除当前结果，默认白色。点击画布可改取背景色；自动处理方案在主页面选择。' : '点击要清除的颜色；调整范围后应用。透明区域不会取色。'}</p>
              {tool === 'background-clear' ? <label className="cutout-field"><span>背景色</span><input type="color" aria-label="手动去背景颜色" value={toHex(backgroundColor)} onChange={e => { setBackgroundColor(fromHex(e.target.value)); setClearTarget({ color: fromHex(e.target.value), background: true, autoApply: false }); setViewMode('result') }} /></label> : <div className="cutout-picked-color"><i style={{ background: clearTarget ? toHex(clearTarget.color) : 'transparent' }} /><div><strong>{clearTarget ? toHex(clearTarget.color).toUpperCase() : '等待在画布取色'}</strong><small>{clearTarget?.point ? `位置 ${clearTarget.point.x}, ${clearTarget.point.y}` : '点击有颜色的像素'}</small></div></div>}
              <ParameterControls specs={[{ key: 'tolerance', label: '颜色容差', kind: 'number', minimum: 0, maximum: 442, step: 1, description: '值越大，清除的相似颜色越多' }, { key: 'softness', label: '边缘柔化', kind: 'number', minimum: 0, maximum: 100, step: 1, description: '在容差外逐渐保留透明度，0为硬边' }]} values={{ tolerance, softness }} onChange={(key, value) => key === 'tolerance' ? setTolerance(Number(value)) : setSoftness(Number(value))} />
              {tool === 'color-erase' && <div className="cutout-clear-scope" role="group" aria-label="颜色清除范围"><button aria-pressed={connected} onClick={() => setConnected(true)}>连通区域</button><button aria-pressed={!connected} onClick={() => setConnected(false)}>全图相似色</button></div>}
              <label className="cutout-checkbox"><input type="checkbox" checked={limitSelection && !!selectedMask} disabled={!selectedMask} onChange={event => setLimitSelection(event.target.checked)} />仅限当前选区</label>
              {clearActive ? <div className="cutout-clear-apply"><output>{clearBusy || !clearReady ? '正在更新范围…' : `${clearPreview!.changedPixels.toLocaleString()} 个像素将改变`}</output><button className="cutout-primary" disabled={!clearReady || clearBusy || !!clearTarget?.autoApply} onClick={applyClear}><Check size={16} />应用清除</button><small>取消清除预览或按 Esc，保留当前像素。</small></div> : tool === 'background-clear' && <button className="cutout-primary cutout-full-width" disabled={!ready || processing || saving} onClick={removeBackground}>按背景色一键清除</button>}
            </>}
            {(['rect', 'lasso', 'move'].includes(tool) || !!selectedMask) && <div className="cutout-section"><h2>选区</h2><label className="cutout-field"><span>选区组合</span><select aria-label="选区组合" value={selectionOperation} disabled={clearActive} onChange={e => setSelectionOperation(e.target.value as SelectionOperation)}><option value="replace">替换</option><option value="add">添加</option><option value="subtract">减去</option><option value="intersect">相交</option></select></label><label className="cutout-checkbox"><input type="checkbox" checked={showSelection} onChange={event => setShowSelection(event.target.checked)} />显示选区</label><button disabled={!selection.length || clearActive} onClick={() => { setSelection([]); setDirty(true) }}>取消选区</button><p className="cutout-hint">{selectedMask ? '已有选区：笔刷只影响选区内像素；取色清除可独立选择范围。' : 'Shift 添加，Alt 减去。无选区时作用于整图。'}</p></div>}
            {!componentEditing && <button className="cutout-full-width" disabled={!selectedMask || !ready || processing || saving || clearActive} onClick={() => void adopt(false, true)}>保存选区为组件</button>}

          </>}
        </fieldset>
      </aside>
    </div>
    {historyOpen && <Modal title="工作版本" onClose={() => { if (!saving) setHistoryOpen(false) }}><p>{componentEditing ? "切换时先保留当前修复。组件工作版本只影响当前组件。" : "切换时将先保留当前未采用的修复为工作版本。每个版本恢复自己的拆分现场。"}</p><div className="cutout-version-list">{versions.map((version, index) => <button key={version.workingVersionId} disabled={saving || !ready || version.workingVersionId === document?.adoptedWorkingVersionId} onClick={() => void restoreVersion(version)}><span>版本 {versions.length - index} · {new Date(version.createdAt).toLocaleString('zh-CN')}</span><small>{version.width} × {version.height}{version.workingVersionId === document?.adoptedWorkingVersionId ? ' · 当前采用' : ''}</small></button>)}{!versions.length && <p>尚无已采用工作版本。</p>}</div><button disabled={saving} onClick={() => setHistoryOpen(false)}>关闭</button></Modal>}
    {pendingBranch && <Modal title="保留当前手工修复" onClose={() => { if (!saving) setPendingBranch(null) }}><p>当前包含颜色修复或像素移动。重新去背前，将当前结果保存为工作版本，再从原图建立新分支。</p><button disabled={saving} onClick={() => void (async () => { if (!rgba || !ready || !documentRef.current) return; const proposed = pendingBranch, frozen = { ...metadata(), rgba: rgba.slice() }; setSaving(true); try { await pendingWrite.current; const doc = documentRef.current; const result = await adoptCutoutWorkingVersion(doc.documentId, frozen, { expectedDocumentRevision: doc.revision, expectedProjectRevision: projectRevision.current, bindSplitSource: bindAutomaticSource, operationId: `cutout-branch:${crypto.randomUUID()}` }); useDocument(result.document); projectRevision.current = result.project.revision; setAdoptedHash(result.workingVersion.pixelHash); setCommands([]); redoCommands.current = []; pixelHistory.current.clear(); stable.current = null; setConfig(proposed.config); setEngineId(proposed.engineId); setReady(false); setDirty(true); setPendingBranch(null); setRequest(n => n + 1); onSaved(); } catch (reason) { setError(message(reason)); } finally { setSaving(false); } })()}>保存当前版本并重新去背</button><button disabled={saving} onClick={() => setPendingBranch(null)}>继续当前修复</button></Modal>}
    {closing && <Modal title="保存当前工作稿" onClose={() => { if (!saving) setClosing(false) }}><p>{clearActive ? "颜色清除预览尚未应用，返回时会取消预览。" : componentEditing ? "工作稿保存当前组件的像素与参数；保存组件新版本后会出现在素材库。" : "工作稿保存精修像素与参数。采用后才会将结果交给组件拆分。"}</p><button disabled={saving || processing || (!ready && dirty)} onClick={() => void closeWithDraft()}>保存工作稿并返回</button><button disabled={saving} onClick={() => { cancel(); onClose() }}>返回已保存现场</button><button onClick={() => setClosing(false)}>继续编辑</button></Modal>}
  </div>
}
