// One reskin run in four confirmed steps (parts sheets → generation → preview → done), with every
// step persisted so a closed tab can resume receiving. Only generateReskinRun and
// repaintReskinParts send requests, and only when the user asked; resuming never sends.
// Public facade preserving all exported types, constants, and functions across modular subfiles.

export {
  CURRENT_OUTPUT_RULES,
  MAX_REFERENCE_BYTES,
  MAX_REFERENCE_SIDE,
  MAX_UPLOAD_SIDE,
  defaultReskinDeps,
  type ActiveRibbonStrategy,
  type PoseAuditReport,
  type ReskinExplodedView,
  type ReskinModelChoice,
  type ReskinMultiViewPosePanelView,
  type ReskinPartExpansion,
  type ReskinPartView,
  type ReskinPasteTargetInfo,
  type ReskinProgress,
  type ReskinQaReport,
  type ReskinRunView,
  type ReskinServiceDeps,
  type ReskinStage,
  type ReskinTemplateViewGroupSummary,
  type SlotPoseDeviation,
  type UploadNote,
  type WeaponSlotInfo,
} from './runner/types.ts';

export type { SheetSlotBoxExpansion } from './core/contracts.ts';
export { isReskinModel, normalizeReferenceImage } from './runner/state.ts';
export { capturePoseFrame } from './runner/capture.ts';
export { widenChoiceOf } from './runner/widen.ts';

export {
  acceptDesign,
  acceptPose,
  backToDesign,
  backToPose,
  deleteReskinRun,
  discardPreparedRun,
  drawPose,
  generateDesign,
  generateExplodedSheet,
  generateReskinRun,
  loadReskinSheetPartBaseline,
  loadReskinSheetPartOverride,
  prepareReskinRun,
  redrawDesign,
  repaintReskinParts,
  repeatFromDesign,
  rerunReskinVlmSlotAlignment,
  resetReskinSheetPartOverride,
  saveReskinSheetPartOverride,
  setReskinCheckpoint,
  setReskinMultiViewPoseMode,
  setReskinPartMode,
  setReskinSlotLabel,
  setReskinWiden,
  turnPoseHead,
  updateReskinSlotAlignment,
  uploadDesignSheet,
  uploadExplodedSheet,
  uploadPoseImage,
} from './runner/generation.ts';

export {
  buildExplodedPiecesZip,
  cancelReskinRun,
  chooseReskinPartVersion,
  decodeExplodedSheet,
  getReskinPasteTarget,
  headPlacesOf,
  hideReskinPart,
  pasteExplodedPart,
  reskinPartPicture,
  resumePendingRuns,
  savePoseVisualAudit,
  type ResumePendingRunHooks,
  setReskinHead,
  setReskinHiddenWeaponSlots,
  setReskinMeta,
  setReskinPartWiden,
  setReskinPoseOptions,
  setReskinSharp,
  setReskinWeapon,
  undoReskinRepaint,
  uploadReskinPart,
  uploadReskinSheet,
  weaponPlacesOf,
} from './runner/editing.ts';

export { loadReskinRunView, upgradeReskinRunOutput } from './runner/viewModel.ts';

export {
  exportReskinBatchZip,
  exportReskinRunZip,
  isRunExportable,
  reskinExportBaseName,
  reskinZipFilename,
} from './runner/exporter.ts';
