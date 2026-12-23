import type {BackgroundDocumentV2} from '../background-v2/documentTypes.ts';
import type {BackgroundHistoryState} from '../background-v2/backgroundHistory.ts';
import type {InputClassification} from '../background-v2/inputClassification.ts';
import type {Raster,PixelPoint} from '../cutout-processing/types.ts';
import type {SourceKey} from '../image-processing/workSource.ts';
import type {BackgroundSaveAction} from '../background-v2/backgroundStorageTypes.ts';
import type {ManualReturnBase,ManualReturnPayload,ManualReturnResult} from '../background-v2/manualReturn.ts';
import type {WorkspaceRepairApi} from './repairContracts.ts';
import type {ProfessionalScopeKind} from './professionalOperations.ts';

export type WorkspaceSnapshot={
 history:BackgroundHistoryState;source:Raster;classification:InputClassification;
 workerRuns:number;workerCreations:number;dirty:boolean;saving:boolean;inactive:boolean;disposed:boolean;
 documentRevision:number;projectRevision:number;savedVersions:number;error:string|null;
};
export type DocumentMutation=(document:BackgroundDocumentV2)=>void;
export interface BackgroundWorkspaceSession extends WorkspaceRepairApi {
 getState():WorkspaceSnapshot;
 subscribe(listener:(state:WorkspaceSnapshot)=>void):()=>void;
 edit(label:string,mutate:DocumentMutation):Promise<void>;
 beginGesture(label:string):Promise<void>;
 updateGesture(mutate:DocumentMutation):Promise<void>;
 commitGesture():Promise<void>;
 cancelGesture():Promise<void>;
 undo():Promise<void>;
 redo():Promise<void>;
  setView(view:Partial<BackgroundDocumentV2['view']>):Promise<void>;
  /** Draws one professional scope (roi/keep/remove) and commits mask plus document in one edit. */
  drawProfessionalScope(which:ProfessionalScopeKind,request:{points:PixelPoint[];brush:BackgroundDocumentV2['repairs']['brush']}):Promise<void>;
  /** Stores an imported PNG as a project reference image and binds its real source key. */
  importSecondSource(request:{projectId:string;fileName:string;bytes:Uint8Array}):Promise<SourceKey>;
  pickBackground(point:PixelPoint):Promise<void>;
 resetBackground():Promise<void>;
 addSeed(point:PixelPoint):Promise<void>;
 /** F12 entry: the persisted working draft the manual editor starts from; fails while newer pixels are unsaved. */
 readManualReturnBase():Promise<ManualReturnBase>;
 /** F12 return: protection-only mask update, or a baked-RGBA branch that keeps the parent recipe as a version. */
 returnManualEdit(payload:ManualReturnPayload):Promise<ManualReturnResult>;
 whenIdle():Promise<WorkspaceSnapshot>;
 save(action:BackgroundSaveAction):Promise<void>;
 setInactive(inactive:boolean):void;
 dispose():void;
}
export type BackgroundWorkspaceProps={
 session:BackgroundWorkspaceSession;projectId:string;imageName:string;returnLabel?:string;closeRequest?:number;inactive?:boolean;
 onClose:()=>void;onSaved:()=>void;
 /** F12 baked return opened a new branch source; the host switches to that image's background workspace. */
 onBranchCreated?:(imageId:string)=>void;
};
