import type {PixelPoint,RGB} from '../cutout-processing/types.ts';
import type {BackgroundDocumentV2,Scope} from '../background-v2/documentTypes.ts';

export type WorkspaceBrush=BackgroundDocumentV2['repairs']['brush'];
export type ProtectionOperation='replace'|'add'|'subtract'|'intersect';
export type WorkspaceStrokeRequest={
 kind:'restore'|'protect';points:PixelPoint[];brush:WorkspaceBrush;operation?:ProtectionOperation;
};
export type WorkspaceRecoveryRequest={
 assignments:Array<{restoreStrokeId:string;matteBindingId:string;backgroundRgb:RGB}>;
 /** Omitted on an edit retains each existing row's effective scope. */
 scope?:Scope|'selected-strokes';strengthPct:number;boundaryRadius:number;replaceUndoGroupId?:string;
 /** Edit one saved contribution in place without flattening its undo group. */
 replaceRecoveryId?:string;
};
export interface WorkspaceRepairApi {
 stroke(request:WorkspaceStrokeRequest):Promise<void>;
 clearProtection():Promise<void>;
 setStrokeEnabled(id:string,enabled:boolean):Promise<void>;
 removeStroke(id:string):Promise<void>;
 recover(request:WorkspaceRecoveryRequest):Promise<void>;
 setRecoveryEnabled(undoGroupId:string,enabled:boolean):Promise<void>;
 removeRecovery(undoGroupId:string):Promise<void>;
 readProtectionMask():Promise<Uint8Array|null>;
 /** Reads a fixed source, never the displayed checkerboard or mixed result. */
 pickRecoveryBackground(sourceSnapshotId:string,point:PixelPoint):Promise<RGB>;
}
