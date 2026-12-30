import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { Check, Crosshair, FolderOpen, RefreshCw, Sparkles, Upload } from 'lucide-react';
import { buildCalibrationContactSheets } from '../../modules/reskin/core/calibrationSheet.ts';
import { classifyParts } from '../../modules/reskin/core/classify.ts';
import type { WeaponTargetResult } from '../../modules/reskin/core/contracts.ts';
import { anatomicalHintsFromFrame } from '../../modules/reskin/core/growth.ts';
import { PART_KINDS } from '../../modules/reskin/core/partKinds.ts';
import type { PoseFrame } from '../../modules/reskin/core/poseGeometry.ts';
import { buildTemplateRigProfile, projectRulesFromRigProfile, type VlmRigCalibrationPatch } from '../../modules/reskin/core/rigProfiler.ts';
import { analyzeTemplateViewGroups, attachViewGroupsToRigProfile, renderViewGroupContactStrip } from '../../modules/reskin/core/viewGroups.ts';
import { auditTemplateParts, buildSlotLabels, sanitizeSlotLabel, slotLabelOf, type AnatomicalHint, type PartAuditIssue } from '../../modules/reskin/core/slotLabels.ts';
import { applyTemplateDnaOverrides, buildTemplateDna, type BuildTemplateDnaOptions, type TemplateDnaUserOverrides } from '../../modules/reskin/core/templateDna.ts';
import { weaponSlots } from '../../modules/reskin/core/weaponSkeleton.ts';
import { capturePoseFrame } from '../../modules/reskin/runner';
import { readSkel, type SkelDoc } from '../../modules/reskin/skel/codec.ts';
import { loadTemplateSpineFiles } from '../../modules/reskin/templateFiles';
import { discardDraft, inspectTemplateFiles, saveTemplate, templateErrorText, TemplateLibraryError, updateTemplate, weaponWith, type TemplateRules, type UploadFile } from '../../modules/reskin/templateLibrary';
import { listVlmModelChoices, requestVlmTemplateCalibration, type VlmModelChoice } from '../../modules/reskin/vlmClient';
import { VlmModelSourceSelect } from './ModelSourceSelect';
import type { CustomTemplateInfo, StaticTemplate, TemplatePartKind, TemplateRigArchetype, TemplateRigProfile } from '../../modules/template-index/staticTemplateContracts';
import { partsText, TemplateWindow, weaponText } from './TemplateDialog';
import { hasActiveDnaOverrides, TemplateDnaPanel } from './TemplateDnaPanel';
import { KIND_TEXT, TemplateParts, TemplateStage, usePartPictures } from './TemplateParts';

type CustomInfoWithDna = CustomTemplateInfo & {
  templateDnaOverrides?: TemplateDnaUserOverrides;
};
type TemplateRulesWithDna = TemplateRules & {
  templateDnaOverrides?: TemplateDnaUserOverrides;
};

type Props = {
  /** The uploaded template to change; without one, a new one is uploaded. */
  template: StaticTemplate | null;
  onSaved: (template: StaticTemplate) => void;
  onClose: () => void;
};

/** Everything that was dropped, files inside folders included. */
async function droppedFiles(transfer: DataTransfer): Promise<UploadFile[]> {
  const entries = [...transfer.items].flatMap((item) => { const entry = item.kind === 'file' ? item.webkitGetAsEntry?.() : null; return entry ? [entry] : []; });
  if (!entries.length) return [...transfer.files].map((file) => ({ path: file.name, file }));
  const found: UploadFile[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (found.length >= 5000) return;
    if (entry.isFile) {
      const file = await new Promise<File | null>((resolve) => (entry as FileSystemFileEntry).file(resolve, () => resolve(null)));
      if (file) found.push({ path: entry.fullPath.replace(/^\//u, ''), file });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const some = await new Promise<FileSystemEntry[]>((resolve) => reader.readEntries(resolve, () => resolve([])));
      if (!some.length) return;
      for (const inside of some) await walk(inside);
    }
  };
  for (const entry of entries) await walk(entry);
  return found;
}
const chosenFiles = (list: FileList | null): UploadFile[] => [...list ?? []].map((file) => ({ path: file.webkitRelativePath || file.name, file }));

/** 上传模板: the files, then what their parts are. 修改 begins at the second. */
export function TemplateEditor({ template, onSaved, onClose }: Props) {
  const [draft, setDraft] = useState<StaticTemplate | null>(template);
  const [checking, setChecking] = useState(false), [dragging, setDragging] = useState(false), [problem, setProblem] = useState('');
  const closed = useRef(false), files = useRef<HTMLInputElement>(null), folder = useRef<HTMLInputElement>(null);
  useEffect(() => { closed.current = false; return () => { closed.current = true; }; }, []);
  // React has no property for it.
  useEffect(() => { folder.current?.setAttribute('webkitdirectory', ''); }, [draft]);

  async function check(reading: Promise<UploadFile[]> | UploadFile[]) {
    if (checking) return;
    setChecking(true); setProblem('');
    try {
      const list = await reading;
      if (!list.length) return;
      const made = await inspectTemplateFiles(list);
      if (closed.current) void discardDraft(made).catch(() => undefined); else setDraft(made);
    } catch (reason) { setProblem(templateErrorText(reason)); }
    finally { setChecking(false); if (files.current) files.current.value = ''; if (folder.current) folder.current.value = ''; }
  }
  function drop(event: DragEvent) { event.preventDefault(); event.stopPropagation(); setDragging(false); if (!checking) void check(droppedFiles(event.dataTransfer)); }

  if (draft) return <TemplateReview draft={draft} isNew={!template} onSaved={onSaved} onClose={() => { if (!template) void discardDraft(draft).catch(() => undefined); onClose(); }} />;
  return <TemplateWindow label="上传模板" title="上传模板" onClose={onClose}>
    <div className="rs-upload" data-reskin-upload-drop data-dragging={dragging || undefined} onDragOver={(event) => { event.preventDefault(); if (!checking) setDragging(true); }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }} onDrop={drop}>
      <Upload size={26} aria-hidden="true" />
      <h3>{checking ? '正在检查并自动标定骨骼…' : '把 Spine 导出的文件拖到这里'}</h3>
      <p>需要三个文件：骨骼（.skel）、图集（.atlas）、贴图（.png）。拖整个文件夹也行，只会取需要的。</p>
      <div className="rs-upload-buttons">
        <button type="button" className="rs-send" disabled={checking} onClick={() => files.current?.click()}><Upload size={15} />选择文件</button>
        <button type="button" className="rs-quiet" disabled={checking} onClick={() => folder.current?.click()}><FolderOpen size={15} />选择文件夹</button>
      </div>
      <input ref={files} className="rs-file" type="file" multiple accept=".skel,.bytes,.atlas,.txt,.png,.json" tabIndex={-1} aria-label="选择模板文件" data-reskin-template-files onChange={(event) => void check(chosenFiles(event.target.files))} />
      <input ref={folder} className="rs-file" type="file" multiple tabIndex={-1} aria-label="选择模板文件夹" onChange={(event) => void check(chosenFiles(event.target.files))} />
      {problem && <p className="rs-window-problem" role="alert">{problem}</p>}
      <ul>
        <li>Spine 版本 3.8.75，导出「二进制」，勾上「打包图集」和「预乘 Alpha」</li>
        <li>导入时自动完成骨架拓扑、死片剔除、朝向与柔体骨链预标定（约 30 秒即可核对归档）</li>
        <li>上传不花生图请求，保存之前别人看不到</li>
      </ul>
    </div>
  </TemplateWindow>;
}

function labelsSignature(labels: Record<string, string> | undefined): string {
  const entries = Object.entries(labels ?? {})
    .flatMap(([key, value]): Array<[string, string]> => {
      const cleaned = sanitizeSlotLabel(value);
      return cleaned ? [[key, cleaned]] : [];
    })
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify(entries);
}

function worldToGuidePoint(w2i: readonly [number, number, number, number, number, number], wx: number, wy: number): [number, number] {
  return [w2i[0] * wx + w2i[2] * wy + w2i[4], w2i[1] * wx + w2i[3] * wy + w2i[5]];
}

function guideToWorldPoint(w2i: readonly [number, number, number, number, number, number], gx: number, gy: number): [number, number] {
  const [a, b, c, d, tx, ty] = w2i;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-9) return [gx, gy];
  const rx = gx - tx, ry = gy - ty;
  return [(rx * d - ry * c) / det, (ry * a - rx * b) / det];
}

type AnchorPickMode = 'none' | 'neck' | 'ground';

/** Visual 30-second rig anchor calibration overlay over the captured `t_ref` reference frame. */
function RigCalibrationOverlay({
  frame,
  rigProfile,
  pickMode,
  onPickAnchor,
}: {
  frame: PoseFrame;
  rigProfile: TemplateRigProfile | undefined;
  pickMode: AnchorPickMode;
  onPickAnchor: (worldPt: [number, number]) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = frame.guide.width;
    canvas.height = frame.guide.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const tmp = document.createElement('canvas');
    tmp.width = frame.guide.width;
    tmp.height = frame.guide.height;
    tmp.getContext('2d')?.putImageData(
      new ImageData(new Uint8ClampedArray(frame.guide.rgba), frame.guide.width, frame.guide.height),
      0,
      0,
    );
    ctx.drawImage(tmp, 0, 0);

    if (!rigProfile) return;
    const w2i = frame.worldToImage;

    // 1. Ground line (`groundWorldY`)
    if (rigProfile.anchors.groundWorldY !== undefined) {
      const [, gy] = worldToGuidePoint(w2i, 0, rigProfile.anchors.groundWorldY);
      ctx.save();
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 8]);
      ctx.beginPath();
      ctx.moveTo(24, gy);
      ctx.lineTo(canvas.width - 24, gy);
      ctx.stroke();
      ctx.fillStyle = '#fbbf24';
      ctx.font = 'bold 22px sans-serif';
      ctx.fillText('地面防穿模线 groundY', 32, Math.max(28, gy - 10));
      ctx.restore();
    }

    // 2. Enabled Soft Chains (`hair` / `cape` / `cloth`)
    for (const sc of rigProfile.softChains) {
      if (!sc.enabled || sc.bones.length < 2) continue;
      ctx.save();
      ctx.strokeStyle = sc.kind === 'hair' ? '#38bdf8' : sc.kind === 'cape' ? '#c084fc' : '#34d399';
      ctx.lineWidth = 4;
      ctx.beginPath();
      sc.bones.forEach((bIdx, i) => {
        const bw = frame.bones[bIdx];
        if (!bw) return;
        const [gx, gy] = worldToGuidePoint(w2i, bw.worldX, bw.worldY);
        if (i === 0) ctx.moveTo(gx, gy);
        else ctx.lineTo(gx, gy);
      });
      ctx.stroke();
      ctx.restore();
    }

    // 3. Weapon grip & shaft axis
    for (const wg of rigProfile.anchors.weaponGroups ?? []) {
      const [gx, gy] = worldToGuidePoint(w2i, wg.gripWorld[0], wg.gripWorld[1]);
      const rad = (wg.axisAngleDeg * Math.PI) / 180;
      const [tx, ty] = worldToGuidePoint(w2i, wg.gripWorld[0] + Math.cos(rad) * 70, wg.gripWorld[1] + Math.sin(rad) * 70);
      ctx.save();
      ctx.strokeStyle = '#f43f5e';
      ctx.fillStyle = '#f43f5e';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(gx, gy, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 4. Neck/chin anchor (`neckChinWorld`)
    if (rigProfile.anchors.neckChinWorld) {
      const [nx, ny] = worldToGuidePoint(w2i, rigProfile.anchors.neckChinWorld[0], rigProfile.anchors.neckChinWorld[1]);
      ctx.save();
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(nx, ny, 14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(nx - 22, ny);
      ctx.lineTo(nx + 22, ny);
      ctx.moveTo(nx, ny - 22);
      ctx.lineTo(nx, ny + 22);
      ctx.stroke();
      ctx.restore();
    }
  }, [frame, rigProfile]);

  function handleClick(e: MouseEvent<HTMLCanvasElement>) {
    if (pickMode === 'none' || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const gx = ((e.clientX - rect.left) / rect.width) * frame.guide.width;
    const gy = ((e.clientY - rect.top) / rect.height) * frame.guide.height;
    const [wx, wy] = guideToWorldPoint(frame.worldToImage, gx, gy);
    onPickAnchor([Math.round(wx * 100) / 100, Math.round(wy * 100) / 100]);
  }

  return (
    <div className="rs-rig-canvas-wrap" data-pick-mode={pickMode !== 'none' ? pickMode : undefined}>
      <canvas
        ref={canvasRef}
        className="rs-rig-canvas"
        aria-label="骨架标定基准帧画布"
        onClick={handleClick}
      />
      <div className="rs-rig-legend">
        <span><i style={{ background: '#22d3ee' }} />颈部接点</span>
        <span><i style={{ background: '#fbbf24' }} />地面线</span>
        <span><i style={{ background: '#f43f5e' }} />武器握持轴</span>
        <span><i style={{ background: '#34d399' }} />柔体骨链</span>
      </div>
    </div>
  );
}

/** 核对: the name, the pose, the kind, visual rig anchors, and free-mode label of every part. */
function TemplateReview({ draft, isNew, onSaved, onClose }: { draft: StaticTemplate; isNew: boolean; onSaved: (template: StaticTemplate) => void; onClose: () => void }) {
  const custom = draft.custom! as CustomInfoWithDna, { pictures, failed } = usePartPictures(draft);
  const [rules, setRules] = useState<TemplateRulesWithDna>(() => ({
    name: custom.name,
    code: custom.code,
    kinds: { ...custom.kinds },
    labels: custom.labels ? { ...custom.labels } : {},
    idleAnimation: custom.idleAnimation,
    idleReferenceTime: custom.idleReferenceTime ?? custom.rigProfile?.idleReferenceTime ?? 0,
    faces: custom.faces,
    rigProfile: custom.rigProfile ? structuredClone(custom.rigProfile) : undefined,
    templateDnaOverrides: custom.templateDnaOverrides ? structuredClone(custom.templateDnaOverrides) : undefined,
  }));
  const [animation, setAnimation] = useState(custom.idleAnimation);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState(false), [leaving, setLeaving] = useState(false), [problem, setProblem] = useState('');
  const [weapon, setWeapon] = useState<WeaponTargetResult | null>(null);
  const [skelDoc, setSkelDoc] = useState<SkelDoc | null>(null);
  const [poseData, setPoseData] = useState<{ animation: string; refTime: number; doc: SkelDoc; frame: PoseFrame } | null>(null);
  const [auditState, setAuditState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [pickMode, setPickMode] = useState<AnchorPickMode>('none');
  const [showAnchorCanvas, setShowAnchorCanvas] = useState(false);
  const [vlmChoices, setVlmChoices] = useState<VlmModelChoice[]>([]);
  const [selectedVlmId, setSelectedVlmId] = useState('');
  const [vlmBusy, setVlmBusy] = useState(false);
  const [vlmNotice, setVlmNotice] = useState('');
  const [onlyIssues, setOnlyIssues] = useState(false);

  const idleAnimEntry = draft.runtimeSets[0].animations.find((a) => a.name === rules.idleAnimation);
  const idleMaxSeconds = Math.max(0, Math.round(((idleAnimEntry?.durationMicros ?? 0) / 1e6) * 100) / 100);

  const baseChanged = rules.name !== custom.name
    || rules.code !== custom.code
    || rules.idleAnimation !== custom.idleAnimation
    || (rules.idleReferenceTime ?? 0) !== (custom.idleReferenceTime ?? custom.rigProfile?.idleReferenceTime ?? 0)
    || rules.faces !== custom.faces
    || JSON.stringify(rules.kinds) !== JSON.stringify(custom.kinds)
    || JSON.stringify(rules.rigProfile ?? null) !== JSON.stringify(custom.rigProfile ?? null)
    || JSON.stringify(rules.templateDnaOverrides ?? null) !== JSON.stringify(custom.templateDnaOverrides ?? null);
  const labelsChanged = labelsSignature(rules.labels) !== labelsSignature(custom.labels)
    || Object.values(rules.labels ?? {}).some((value) => value.trim() !== '' && !sanitizeSlotLabel(value));
  const changed = isNew || baseChanged || labelsChanged;
  const change = (part: Partial<TemplateRulesWithDna>) => { setRules((now) => ({ ...now, ...part })); setLeaving(false); };
  const heads = Object.values(rules.kinds).filter((kind) => kind === 'head').length;

  useEffect(() => {
    let cancelled = false;
    listVlmModelChoices().then((list) => {
      if (cancelled) return;
      setVlmChoices(list);
      if (list.length > 0) setSelectedVlmId((prev) => prev || list[0].id);
    }, () => undefined);
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let late = false;
    weaponWith(draft, rules.kinds).then((found) => { if (!late) setWeapon(found); }, () => { if (!late) setWeapon(null); });
    return () => { late = true; };
  }, [draft, rules.kinds]);

  useEffect(() => {
    let cancelled = false;
    loadTemplateSpineFiles(draft)
      .then((files) => {
        if (!cancelled) setSkelDoc(readSkel(files.skeletonBytes));
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [draft]);

  useEffect(() => {
    if (!pictures) return;
    let cancelled = false;
    setAuditState('loading');
    const refTime = rules.idleReferenceTime ?? 0;
    (async () => {
      const files = await loadTemplateSpineFiles(draft);
      const doc = readSkel(files.skeletonBytes);
      if (!cancelled) setSkelDoc((prev) => prev ?? doc);
      const probe: StaticTemplate = {
        ...draft,
        custom: {
          ...custom,
          idleAnimation: rules.idleAnimation,
          idleReferenceTime: refTime,
          rigProfile: rules.rigProfile
            ? { ...rules.rigProfile, idleAnimation: rules.idleAnimation, idleReferenceTime: refTime }
            : undefined,
        },
      };
      const frame = await capturePoseFrame(probe, weaponSlots(probe, doc));
      if (!cancelled) {
        setPoseData({ animation: rules.idleAnimation, refTime, doc, frame });
        setAuditState('ready');
        // Auto-initialize `rigProfile` in memory when opening a legacy uncalibrated custom template so anchors are ready to view!
        setRules((curr) => {
          if (curr.rigProfile) return curr;
          const built = buildTemplateRigProfile({
            template: { ...draft, custom: { ...custom, kinds: curr.kinds, labels: curr.labels, idleAnimation: curr.idleAnimation, faces: curr.faces } },
            doc,
            idleAnimation: curr.idleAnimation,
            idleReferenceTime: curr.idleReferenceTime ?? 0,
          });
          return { ...curr, rigProfile: built };
        });
      }
    })().catch(() => {
      if (!cancelled) { setPoseData(null); setAuditState('failed'); }
    });
    return () => { cancelled = true; };
  }, [draft, pictures, rules.idleAnimation, rules.idleReferenceTime]); // eslint-disable-line react-hooks/exhaustive-deps

  const syncedRigProfile = useMemo<TemplateRigProfile | undefined>(
    () => (rules.rigProfile
      ? {
          ...rules.rigProfile,
          idleAnimation: rules.idleAnimation,
          idleReferenceTime: rules.idleReferenceTime ?? 0,
          facing: rules.faces === 'other' ? 'front' : rules.faces,
        }
      : undefined),
    [rules.rigProfile, rules.idleAnimation, rules.idleReferenceTime, rules.faces],
  );
  const effectiveTemplate = useMemo(
    () => ({
      ...draft,
      custom: {
        ...custom,
        kinds: rules.kinds,
        idleAnimation: rules.idleAnimation,
        idleReferenceTime: rules.idleReferenceTime ?? 0,
        faces: rules.faces,
        rigProfile: syncedRigProfile,
        labels: undefined,
      },
    }),
    [draft, custom, rules.kinds, rules.idleAnimation, rules.idleReferenceTime, rules.faces, syncedRigProfile],
  );
  const activeSkelDoc = skelDoc ?? poseData?.doc ?? null;
  const allRegionNames = useMemo(
    () => draft.runtimeSets[0].parts.map((p) => p.regionName),
    [draft],
  );
  const effectiveTemplateDna = useMemo(() => {
    if (!activeSkelDoc) return null;
    try {
      const dnaOpts: BuildTemplateDnaOptions = {
        rigProfile: syncedRigProfile,
        idleAnimation: rules.idleAnimation,
        idleReferenceTime: rules.idleReferenceTime ?? 0,
        overrides: rules.templateDnaOverrides ?? null,
      };
      const built = buildTemplateDna(effectiveTemplate, activeSkelDoc, dnaOpts);
      return rules.templateDnaOverrides && !built.overrides
        ? applyTemplateDnaOverrides(built, rules.templateDnaOverrides)
        : built;
    } catch {
      return null;
    }
  }, [effectiveTemplate, activeSkelDoc, syncedRigProfile, rules.idleAnimation, rules.idleReferenceTime, rules.templateDnaOverrides]);
  const hints = useMemo(() => {
    if (!poseData || !pictures || poseData.animation !== rules.idleAnimation) return new Map<string, AnatomicalHint>();
    return anatomicalHintsFromFrame(effectiveTemplate, poseData.doc, poseData.frame, pictures);
  }, [poseData, pictures, effectiveTemplate, rules.idleAnimation]);
  const defaultLabels = useMemo(() => {
    const disambiguated = buildSlotLabels(effectiveTemplate, classifyParts(effectiveTemplate), hints.size ? hints : undefined);
    const map = new Map<string, string>(disambiguated);
    for (const { regionName } of draft.runtimeSets[0].parts) {
      if (map.has(regionName)) continue;
      const kind = rules.kinds[regionName];
      map.set(regionName, slotLabelOf(effectiveTemplate, regionName, kind === 'weapon' ? 'weapon' : 'character', hints.get(regionName)));
    }
    return map;
  }, [draft, effectiveTemplate, rules.kinds, hints]);
  const auditIssues = useMemo(
    () => (hints.size ? auditTemplateParts(effectiveTemplate, rules.kinds, hints, rules.labels) : []),
    [effectiveTemplate, rules.kinds, hints, rules.labels],
  );
  const issueMap = useMemo(() => new Map(auditIssues.map((item) => [item.regionName, item])), [auditIssues]);
  const warnCount = auditIssues.filter((item) => item.severity === 'warn').length;
  const infoCount = auditIssues.length - warnCount;
  useEffect(() => {
    if (auditIssues.length === 0 && onlyIssues) setOnlyIssues(false);
  }, [auditIssues.length, onlyIssues]);

  function runAutoCalibrate(
    vlmPatch?: VlmRigCalibrationPatch | null,
    precomputedViewGroups?: ReturnType<typeof analyzeTemplateViewGroups> | null,
  ) {
    if (!poseData) return;
    const baseTemplate: StaticTemplate = {
      ...draft,
      custom: { ...custom, faces: 'other', rigProfile: undefined },
    };
    let nextProfile = buildTemplateRigProfile({
      template: baseTemplate,
      doc: poseData.doc,
      idleAnimation: rules.idleAnimation,
      idleReferenceTime: rules.idleReferenceTime ?? 0,
      vlmPatch: vlmPatch ?? null,
    });
    const vgAnalysis = precomputedViewGroups ?? analyzeTemplateViewGroups({
      template: { ...baseTemplate, custom: { ...baseTemplate.custom!, rigProfile: nextProfile } },
      doc: poseData.doc,
      originals: pictures ?? undefined,
      rigProfile: nextProfile,
      sampleHz: 10,
    });
    nextProfile = attachViewGroupsToRigProfile(nextProfile, vgAnalysis, { overwriteCalibrated: true });
    if (vlmPatch?.viewGroups?.length || vlmPatch?.partRoles) {
      nextProfile = buildTemplateRigProfile({
        template: { ...baseTemplate, custom: { ...baseTemplate.custom!, rigProfile: nextProfile } },
        doc: poseData.doc,
        idleAnimation: rules.idleAnimation,
        idleReferenceTime: rules.idleReferenceTime ?? 0,
        vlmPatch,
      });
    }
    nextProfile.calibratedBy = vlmPatch ? 'vlm-assisted' : 'user-calibrated';
    const projected = projectRulesFromRigProfile(draft, nextProfile);
    change({
      kinds: projected.kinds,
      labels: projected.labels,
      faces: projected.faces,
      idleAnimation: projected.idleAnimation,
      idleReferenceTime: projected.idleReferenceTime,
      rigProfile: nextProfile,
    });
  }

  async function runVlmAssistedCalibrate() {
    if (!poseData || vlmBusy) return;
    setVlmBusy(true);
    setVlmNotice('');
    try {
      const currentProfile = rules.rigProfile ?? buildTemplateRigProfile({
        template: draft,
        doc: poseData.doc,
        idleAnimation: rules.idleAnimation,
        idleReferenceTime: rules.idleReferenceTime ?? 0,
      });
      const vgAnalysis = analyzeTemplateViewGroups({
        template: effectiveTemplate,
        doc: poseData.doc,
        originals: pictures ?? undefined,
        rigProfile: currentProfile,
        sampleHz: 10,
      });
      const viewStrip = pictures && vgAnalysis.majorViewGroups.length > 0
        ? renderViewGroupContactStrip({
          doc: poseData.doc,
          rigProfile: currentProfile,
          viewGroups: vgAnalysis.viewGroups,
          protagonistSlotIndices: vgAnalysis.protagonistSlotIndices,
          originals: pictures,
          cellSize: 320,
        })
        : null;
      const viewGroupsSummary = viewStrip?.tags.map((t) => {
        const g = vgAnalysis.viewGroups.find((item) => item.id === t.viewGroupId);
        return {
          tag: t.tag,
          viewGroupId: t.viewGroupId,
          view: t.view,
          animation: t.animation,
          timeSeconds: t.timeSeconds,
          partCount: g?.coveredRegions.length ?? 0,
        };
      });
      const contact = pictures
        ? buildCalibrationContactSheets({
          template: effectiveTemplate,
          doc: poseData.doc,
          rigProfile: currentProfile,
          pictures,
          kinds: rules.kinds,
          labels: rules.labels,
        })
        : null;
      const fallbackSummary = draft.runtimeSets[0].parts
        .filter((p) => p.attachmentUses.length > 0 && !p.regionName.includes('/'))
        .map((p) => {
          const r = currentProfile.partRoles[p.regionName];
          return {
            regionName: p.regionName,
            kind: rules.kinds[p.regionName] ?? r?.kind ?? 'body',
            anatomyRole: r?.anatomyRole ?? 'torso',
            label: rules.labels?.[p.regionName] ?? r?.label ?? '',
          };
        });
      const res = await requestVlmTemplateCalibration({
        modelId: selectedVlmId || undefined,
        poseGuideImage: poseData.frame.guide,
        viewStripImage: viewStrip?.image ?? null,
        viewGroupsSummary,
        contactSheetImages: contact?.sheets,
        partsSummary: contact?.items.length ? contact.items : fallbackSummary,
        validRegionNames: draft.runtimeSets[0].parts.map((p) => p.regionName),
      });
      if (!res.ok) {
        setVlmNotice(
          res.code === 'VLM_NOT_CONFIGURED'
            ? `尚未在「API 与模型」中启用视觉分析模型（VLM），已使用本地骨骼拓扑+关键帧共现聚类完成标定（识别出 ${vgAnalysis.majorViewGroups.length} 个主视角）。`
            : `VLM 请求未返回结果（${res.code}），已保留本地拓扑与多视角聚类标定（识别出 ${vgAnalysis.majorViewGroups.length} 个主视角）。`,
        );
        runAutoCalibrate(null, vgAnalysis);
        return;
      }
      runAutoCalibrate(res.patch, vgAnalysis);
      const patchedCount = Object.keys(res.patch.partRoles ?? {}).length;
      const viewCount = vgAnalysis.majorViewGroups.length;
      const sheetNote = contact?.sheets.length
        ? `（已对照 ${viewCount} 个主视角关键帧 + ${contact.sheets.length} 张编号部件拼图，核验修正 ${patchedCount} 个部件）`
        : '';
      setVlmNotice(`已结合 ${res.modelLabel || 'VLM'} 完成视觉识件与多视角骨架标定${sheetNote}。`);
    } finally {
      setVlmBusy(false);
    }
  }

  function updateRigArchetype(archetype: TemplateRigArchetype) {
    if (!rules.rigProfile) return;
    change({ rigProfile: { ...rules.rigProfile, archetype, calibratedBy: 'user-calibrated' } });
  }

  function updateFacing(faces: 'right' | 'left' | 'other') {
    const facing = faces === 'other' ? 'front' : faces;
    change({
      faces,
      ...(rules.rigProfile ? { rigProfile: { ...rules.rigProfile, facing, calibratedBy: 'user-calibrated' } } : {}),
    });
  }

  function toggleSoftChain(chainId: string) {
    if (!rules.rigProfile) return;
    const softChains = rules.rigProfile.softChains.map((sc) => (
      sc.id === chainId ? { ...sc, enabled: !sc.enabled } : sc
    ));
    change({ rigProfile: { ...rules.rigProfile, softChains, calibratedBy: 'user-calibrated' } });
  }

  function handlePickAnchor(worldPt: [number, number]) {
    if (!rules.rigProfile || pickMode === 'none') return;
    const nextAnchors = { ...rules.rigProfile.anchors };
    if (pickMode === 'neck') nextAnchors.neckChinWorld = worldPt;
    else if (pickMode === 'ground') nextAnchors.groundWorldY = worldPt[1];
    change({ rigProfile: { ...rules.rigProfile, anchors: nextAnchors, calibratedBy: 'user-calibrated' } });
    setPickMode('none');
  }

  const toggle = (name: string) => setSelected((now) => { const next = new Set(now); if (next.has(name)) next.delete(name); else next.add(name); return next; });
  const side = useRef<HTMLDivElement>(null), moved = useRef('');
  useLayoutEffect(() => {
    if (!moved.current) return;
    side.current?.querySelector<HTMLElement>(`[data-reskin-kind-part="${CSS.escape(moved.current)}"]`)?.focus({ preventScroll: true }); moved.current = '';
  }, [rules.kinds]);
  function give(kind: TemplatePartKind) {
    moved.current = [...selected][0] ?? '';
    const nextKinds = { ...rules.kinds, ...Object.fromEntries([...selected].map((name) => [name, kind])) };
    let nextProfile = rules.rigProfile;
    if (nextProfile) {
      const nextRoles = { ...nextProfile.partRoles };
      for (const name of selected) {
        if (nextRoles[name]) nextRoles[name] = { ...nextRoles[name], kind };
      }
      nextProfile = { ...nextProfile, partRoles: nextRoles, calibratedBy: 'user-calibrated' };
    }
    change({ kinds: nextKinds, ...(nextProfile ? { rigProfile: nextProfile } : {}) });
    setSelected(new Set());
  }
  function setLabel(regionName: string, value: string) {
    const nextLabels = { ...(rules.labels ?? {}) };
    if (value) nextLabels[regionName] = value; else delete nextLabels[regionName];
    change({ labels: nextLabels });
  }
  function applyIssue(issue: PartAuditIssue) {
    const nextLabels = { ...(rules.labels ?? {}), [issue.regionName]: issue.suggestedLabel };
    const nextKinds = issue.suggestedKind ? { ...rules.kinds, [issue.regionName]: issue.suggestedKind } : rules.kinds;
    change({ labels: nextLabels, kinds: nextKinds });
  }
  function applyAllIssues() {
    const nextLabels = { ...(rules.labels ?? {}) };
    const nextKinds = { ...rules.kinds };
    let kindChanged = false;
    for (const issue of auditIssues) {
      nextLabels[issue.regionName] = issue.suggestedLabel;
      if (issue.suggestedKind) { nextKinds[issue.regionName] = issue.suggestedKind; kindChanged = true; }
    }
    change({ labels: nextLabels, ...(kindChanged ? { kinds: nextKinds } : {}) });
  }
  async function save() {
    if (saving) return;
    const cleanLabels: Record<string, string> = {};
    for (const [key, value] of Object.entries(rules.labels ?? {})) {
      if (!value.trim()) continue;
      const cleaned = sanitizeSlotLabel(value);
      if (!cleaned) { setProblem(templateErrorText(new TemplateLibraryError('TEMPLATE_LABELS_INVALID'))); return; }
      cleanLabels[key] = cleaned;
    }
    const payload: TemplateRulesWithDna = {
      name: rules.name,
      code: rules.code,
      kinds: rules.kinds,
      idleAnimation: rules.idleAnimation,
      ...(rules.idleReferenceTime && rules.idleReferenceTime > 0 ? { idleReferenceTime: rules.idleReferenceTime } : {}),
      faces: rules.faces,
      ...(Object.keys(cleanLabels).length ? { labels: cleanLabels } : {}),
      ...(rules.rigProfile ? { rigProfile: rules.rigProfile } : {}),
      ...(hasActiveDnaOverrides(rules.templateDnaOverrides)
        ? { templateDnaOverrides: rules.templateDnaOverrides }
        : (!isNew && custom.templateDnaOverrides ? { templateDnaOverrides: {} } : {})),
    };
    setSaving(true); setProblem('');
    try { onSaved(await (isNew ? saveTemplate : updateTemplate)(draft, payload as TemplateRules)); }
    catch (reason) { setProblem(templateErrorText(reason)); setSaving(false); }
  }
  const close = () => { if (saving) return; if (changed) setLeaving(true); else onClose(); };

  const unusedCount = rules.rigProfile
    ? Object.values(rules.rigProfile.partRoles).filter((r) => r.isUnused).length
    : 0;

  return <TemplateWindow label={isNew ? '核对模板' : `修改 ${custom.name}`} title={isNew ? '核对与标定模板' : `修改「${custom.name}」`} onClose={close}>
    <div className="rs-window-body" data-reskin-template-review={draft.templateId}>
      <div className="rs-review-left">
        <TemplateStage template={draft} animation={animation} onAnimation={setAnimation} />
        <label className="rs-field"><span>待机动作</span><select aria-label="待机动作" value={rules.idleAnimation} disabled={saving} onChange={(event) => {
          const nextAnim = event.target.value;
          change({
            idleAnimation: nextAnim,
            idleReferenceTime: 0,
            ...(rules.rigProfile ? { rigProfile: { ...rules.rigProfile, idleAnimation: nextAnim, idleReferenceTime: 0 } } : {}),
          });
          setAnimation(nextAnim);
        }}>{draft.runtimeSets[0].animations.map(({ name }) => <option key={name} value={name}>{name}</option>)}</select>
          <small>换皮时照该动作的基准帧摆姿势</small></label>
        {idleMaxSeconds > 0 && (
          <label className="rs-field">
            <span>基准帧 t</span>
            <div className="rs-tref-row">
              <input
                type="range"
                aria-label="待机基准帧时间"
                min={0}
                max={idleMaxSeconds}
                step={0.033}
                disabled={saving}
                value={rules.idleReferenceTime ?? 0}
                onChange={(e) => {
                  const nextRefTime = Math.round(Number(e.target.value) * 1000) / 1000;
                  change({
                    idleReferenceTime: nextRefTime,
                    ...(rules.rigProfile ? { rigProfile: { ...rules.rigProfile, idleAnimation: rules.idleAnimation, idleReferenceTime: nextRefTime } } : {}),
                  });
                }}
              />
              <code>{(rules.idleReferenceTime ?? 0).toFixed(2)}s</code>
            </div>
            <small>若第 0 帧恰好闭眼或被光效挡住，可拖动选一帧最干净的待机姿态</small>
          </label>
        )}
        <div className="rs-field"><span>骨架原型</span><select aria-label="骨架原型" value={rules.rigProfile?.archetype ?? 'humanoid'} disabled={saving || !rules.rigProfile} onChange={(e) => updateRigArchetype(e.target.value as TemplateRigArchetype)}>
          <option value="humanoid">标准人形（humanoid）</option>
          <option value="mounted_composite">骑乘复合（骑手 + 坐骑）</option>
          <option value="quadruped_creature">四足坐骑 / 异兽</option>
        </select></div>
        <div className="rs-field"><span>脸的朝向</span><div className="rs-segment" role="group" aria-label="脸的朝向">
          <button type="button" aria-pressed={rules.faces === 'right'} disabled={saving} onClick={() => updateFacing('right')}>朝右</button>
          <button type="button" aria-pressed={rules.faces === 'left'} disabled={saving} onClick={() => updateFacing('left')}>朝左</button>
          <button type="button" aria-pressed={rules.faces === 'other'} disabled={saving} onClick={() => updateFacing('other')}>正面/对称</button>
        </div><small>{rules.faces === 'right' ? '按朝右模板对齐头的大小与下巴接点' : rules.faces === 'left' ? '按朝左模板对齐头的大小与下巴接点' : '正面或对称角色，不强制单侧朝向'}</small></div>

        {poseData && (
          <div className="rs-rig-panel">
            <div className="rs-rig-panel-head">
              <strong>骨架锚点与柔体链</strong>
              <button type="button" className="rs-quiet" onClick={() => setShowAnchorCanvas((v) => !v)}>
                {showAnchorCanvas ? '收起锚点图' : '展开锚点校对'}
              </button>
            </div>
            {showAnchorCanvas && (
              <>
                <RigCalibrationOverlay
                  frame={poseData.frame}
                  rigProfile={rules.rigProfile}
                  pickMode={pickMode}
                  onPickAnchor={handlePickAnchor}
                />
                <div className="rs-rig-pick-bar">
                  <button
                    type="button"
                    className="rs-quiet"
                    aria-pressed={pickMode === 'neck'}
                    onClick={() => setPickMode((m) => (m === 'neck' ? 'none' : 'neck'))}
                  >
                    <Crosshair size={13} />{pickMode === 'neck' ? '请在图中点击颈部接点…' : '点选颈部接点'}
                  </button>
                  <button
                    type="button"
                    className="rs-quiet"
                    aria-pressed={pickMode === 'ground'}
                    onClick={() => setPickMode((m) => (m === 'ground' ? 'none' : 'ground'))}
                  >
                    <Crosshair size={13} />{pickMode === 'ground' ? '请在图中点击脚底地面线…' : '点选地面线'}
                  </button>
                </div>
              </>
            )}
            {rules.rigProfile && rules.rigProfile.softChains.length > 0 && (
              <div className="rs-soft-chains">
                <small>内置真柔体骨链（勾选后可在换皮时优先复用原骨骼物理链）：</small>
                <div className="rs-soft-chain-list">
                  {rules.rigProfile.softChains.map((sc) => (
                    <label key={sc.id} className="rs-soft-chain-chip">
                      <input
                        type="checkbox"
                        checked={sc.enabled}
                        disabled={saving}
                        onChange={() => toggleSoftChain(sc.id)}
                      />
                      <span>{sc.kind === 'hair' ? '发链' : sc.kind === 'cape' ? '披风链' : '衣摆链'} · {sc.regions.join('/')} ({sc.bones.length}骨)</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      <div ref={side} className="rs-window-side">
        <div className="rs-review-label">
          <label className="rs-field"><span>名字</span><input value={rules.name} maxLength={20} disabled={saving} aria-label="模板名字" placeholder="比如：赵云" onChange={(event) => change({ name: event.target.value })} /></label>
          <label className="rs-field"><span>编号（可不填）</span><input value={rules.code} maxLength={12} disabled={saving} aria-label="模板编号" placeholder="比如：301" onChange={(event) => change({ code: event.target.value })} /></label>
        </div>

        <div className="rs-calibrate-toolbar" data-reskin-calibrate-toolbar>
          <button
            type="button"
            className="rs-quiet"
            disabled={saving || !poseData}
            onClick={() => runAutoCalibrate(null)}
            title="根据骨骼树拓扑、约束世界坐标与图层混合模式一键重新标定全部部件与锚点（0 消耗）"
          >
            <RefreshCw size={14} />一键拓扑智能标定
          </button>
          {vlmChoices.length > 1 && (
            <VlmModelSourceSelect
              choices={vlmChoices}
              selectedId={selectedVlmId}
              ariaLabel="选择视觉分析模型"
              className="rs-vlm-select"
              disabled={saving || vlmBusy}
              showSingleTag={false}
              onSelect={(val) => setSelectedVlmId(val)}
            />
          )}
          <button
            type="button"
            className="rs-quiet"
            disabled={saving || vlmBusy || !poseData}
            onClick={() => void runVlmAssistedCalibrate()}
            title="调用 API 设置中配置的视觉分析模型（VLM）看图复核朝向与疑难部件语义"
          >
            <Sparkles size={14} />{vlmBusy ? 'VLM 识件中…' : 'AI 视觉辅助识件'}
          </button>
          {unusedCount > 0 && <small className="rs-unused-pill">已自动隔离 {unusedCount} 张图集未引用废切片</small>}
        </div>
        {vlmNotice && <p className="rs-audit-note">{vlmNotice}</p>}

        {effectiveTemplateDna && (
          <TemplateDnaPanel
            dna={effectiveTemplateDna}
            overrides={rules.templateDnaOverrides}
            animations={draft.runtimeSets[0].animations}
            doc={activeSkelDoc}
            allRegionNames={allRegionNames}
            disabled={saving}
            onChangeOverrides={(next) => change({ templateDnaOverrides: next })}
          />
        )}

        <p>核对每个部件是什么。点选部件可批量改类别；输入框是分层生图时使用的英文部位语义标签。</p>
        {failed && <p className="rs-notice">部件图没有读出来，换皮时多半也读不出来。关掉窗口再来一次试试。</p>}
        {!failed && auditState === 'loading' && <p className="rs-audit-note">正在按待机基准帧校验骨骼拓扑与部件空间位置（不消耗生图）…</p>}
        {!failed && auditState === 'failed' && <p className="rs-audit-note">待机姿势位置校验未运行，仍可按命名手动修改部位标签。</p>}
        {auditIssues.length > 0 && <div className={warnCount ? 'rs-audit-banner rs-audit-warn' : 'rs-audit-banner'} role="status" data-reskin-audit-banner>
          <span>自动校验发现 {auditIssues.length} 个待核对部件（{warnCount > 0 ? `${warnCount} 个疑似命名与位置不符` : ''}{warnCount > 0 && infoCount > 0 ? '，' : ''}{infoCount > 0 ? `${infoCount} 个按位置预填或左右待确认` : ''}）。本地检查，不花生图请求。</span>
          <div className="rs-audit-actions">
            <button type="button" className="rs-quiet" aria-pressed={onlyIssues} onClick={() => setOnlyIssues((v) => !v)}>{onlyIssues ? '显示全部部件' : `仅看待核对 (${auditIssues.length})`}</button>
            <button type="button" className="rs-quiet" disabled={saving} data-reskin-apply-all-audit onClick={applyAllIssues}>一键采用全部建议</button>
          </div>
        </div>}
        {auditState === 'ready' && auditIssues.length === 0 && hints.size > 0 && <p className="rs-audit-note rs-audit-ok">已按待机基准帧完成拓扑与空间核对，未发现命名与位置冲突。</p>}
        <TemplateParts
          kinds={rules.kinds}
          pictures={pictures}
          selected={selected}
          onToggle={saving ? undefined : toggle}
          labels={rules.labels}
          defaultLabels={defaultLabels}
          issues={issueMap}
          onlyIssues={onlyIssues}
          onLabelChange={saving ? undefined : setLabel}
          onApplyIssue={saving ? undefined : applyIssue}
        />
      </div>
    </div>
    <footer className="rs-window-foot">
      {selected.size > 0 && <div className="rs-give" role="group" aria-label="改成哪一类"><span>把选中的 {selected.size} 个改成</span>
        {PART_KINDS.map((kind) => <button key={kind} type="button" data-reskin-give={kind} title={KIND_TEXT[kind].hint} disabled={saving} onClick={() => give(kind)}>{KIND_TEXT[kind].name}</button>)}
        <button type="button" className="rs-give-none" onClick={() => setSelected(new Set())}>取消选择</button></div>}
      {problem && <p className="rs-window-problem" role="alert">{problem}</p>}
      {leaving ? <>
        <p role="alert">{isNew ? '还没保存，关掉后要重新上传。' : '改动还没保存，关掉就没了。'}</p>
        <button type="button" className="rs-quiet rs-danger" data-reskin-leave onClick={onClose}>不保存，关掉</button>
        <button type="button" className="rs-send" onClick={() => setLeaving(false)}>继续编辑</button>
      </> : <>
        <p className="rs-cost">{partsText(rules.kinds)}{weapon && weaponText(weapon)}{heads === 0 && '没有标出头，换皮后头会沿用模板的轮廓。'}{!rules.name.trim() && <strong>填好名字就能保存。</strong>}</p>
        <button type="button" className="rs-send" data-reskin-save-template disabled={saving || !rules.name.trim() || !changed} onClick={() => void save()}><Check size={16} />{saving ? '正在保存…' : isNew ? '保存模板与标定' : '保存修改'}</button>
      </>}
    </footer>
  </TemplateWindow>;
}
