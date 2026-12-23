import type {BackgroundDocumentV2} from './documentTypes.ts';
import type {HistoryResourceBundle} from './historyResources.ts';
import type {PipelineResult} from './pipelineTypes.ts';
import type {StoredByteTree} from './storedContribution.ts';

/** F14 row revision is separate from the configuration revision restored by Undo. */
export type StoredBackgroundV2 = {
  version:'stored-background-v2';
  document:BackgroundDocumentV2;
  payload:StoredByteTree;
  /** Explicit physical references remain visible to existing backup/reference scanners. */
  resources:Array<{logicalBlobId:string;blobId:string;sha256:string;byteLength:number}>;
  resultPngBlobId:string;
  resultPngSha256:string;
  manifestHash:string;
};
export type BackgroundSaveInput = {
  document:BackgroundDocumentV2;
  resources:HistoryResourceBundle;
  pipeline:PipelineResult;
  generation:number;
};
export type BackgroundStoredPayload = {resources:HistoryResourceBundle;pipeline:PipelineResult};
export type BackgroundSaveAction = 'draft'|'version'|'adopt';
export type BackgroundReturnAction = 'return-protection'|'return-baked';
export type BackgroundOperationReceipt = {
  operationId:string;operationHash:string;action:BackgroundSaveAction|'adopt-existing'|BackgroundReturnAction;
  documentRevision:number;projectRevision:number;workingVersionId:string|null;
  manifestHash:string;
};
