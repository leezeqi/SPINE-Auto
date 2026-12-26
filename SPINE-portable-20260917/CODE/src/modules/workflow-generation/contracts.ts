import type { ImageQuality, ImageResolution } from '../../domain/api-settings/imageDetail';
import type { GenerationProviderSelection } from '../component-editor/generationModelChoices';

export type WorkflowOutputKind = 'character' | 'character-slice' | 'weapon' | 'export-components' | 'reskin-sheet' | 'reskin-sheet-free' | 'reskin-weapon' | 'reskin-design' | 'reskin-pose' | 'reskin-pose-master' | 'reskin-appendages' | 'reskin-paperdoll' | 'reskin-exploded';
export type SplitRichness = 'basic' | 'standard' | 'detailed' | 'strong';
export type ReferenceRole = 'generated-character' | 'template-pose' | 'uploaded-reference' | 'weapon-reference' | 'template-export-layout' | 'parent-image'
  | 'reskin-parts-sheet' | 'reskin-target-character' | 'reskin-assembly-guide' | 'reskin-mannequin-guide' | 'reskin-style-anchor' | 'reskin-weapon-canvas'
  | 'reskin-design-sheet' | 'reskin-target-weapon' | 'reskin-target-companion' | 'reskin-pose-image' | 'reskin-part-reference';
export type WorkflowCapabilities = { maxReferenceCount: number; supportedSizes: string[]; supportsAlpha: boolean | null; maxBatchCount: number; /** 画质 the Host can ask this model for; a Host from before does not say. */ resolutions?: ImageResolution[]; qualities?: ImageQuality[] };
export type WorkflowReference = {
  imageId: string; version: string; sha256: string; roles: ReferenceRole[];
  artifactRef: string; sourceKind: 'generated' | 'imported-character' | 'uploaded' | 'template' | 'composed';
  templateId?: string; templateResourceId?: string; purpose?: string;
  frame?: { animationName: string; timeSeconds: number; frameIndex: number; fps: number; resourceHash: string };
};
export type WorkflowReferenceInput = Omit<WorkflowReference, 'artifactRef'> & { artifactRef?: string; blob?: Blob };
export type FrozenWorkflowGeneration = {
  schemaVersion: 'workflow-generation-1'; operationId: string; projectId: string;
  outputKind: WorkflowOutputKind; intent: 'new' | 'again' | 'correct';
  userPrompt: string; correctionPrompt: string; finalPrompt: string;
  /** Optional user-edited final prompt override for reskin requests; validated identically on browser and Host. */
  customFinalPrompt?: string | null;
  /** Optional structured art-style & proportion lock block injected into reskin requests; validated identically on browser and Host. */
  reskinStylePrompt?: string | null;
  styleLockPrompt: string; styleLockVersion: string; styleLockHash: string; styleLockSent: boolean;
  splitRuleId: string | null; richness: SplitRichness; handheldScope: 'include' | 'separate';
  ruleVersion: string; ruleHash: string; promptLanguage: 'en' | 'mixed';
  model: GenerationProviderSelection; capabilities: WorkflowCapabilities;
  parameters: { size: string; background: 'white' | 'transparent' | 'solid'; backgroundColor?: string; resolution?: ImageResolution; quality: ImageQuality };
  references: WorkflowReference[]; parentImageId: string | null;
};
export type PrepareWorkflowGenerationInput = {
  operationId?: string; projectId: string; outputKind: WorkflowOutputKind;
  intent?: 'new' | 'again' | 'correct'; userPrompt: string; correctionPrompt?: string;
  customFinalPrompt?: string | null;
  reskinStylePrompt?: string | null;
  richness?: SplitRichness; handheldScope?: 'include' | 'separate';
  model: GenerationProviderSelection; capabilities: WorkflowCapabilities;
  parameters: FrozenWorkflowGeneration['parameters']; references: WorkflowReferenceInput[];
  parent?: { image: WorkflowReferenceInput | { imageId: string }; request: FrozenWorkflowGeneration | null };
};
export type WorkflowGenerationOutput = { outputIndex: number; artifactRef: string; sha256: string; width: number; height: number; mediaType: 'image/png'; acknowledged: boolean; available: boolean };
export type WorkflowGenerationReceipt = {
  schemaVersion: 'workflow-generation-receipt-1'; generationId: string; projectId: string;
  request: FrozenWorkflowGeneration; status: 'queued' | 'generating' | 'receiving' | 'complete' | 'failed' | 'unknown' | 'cancelled';
  providerIssued: boolean; cancelled: boolean; outputs: WorkflowGenerationOutput[]; errorCode: string | null;
};
export type SaveWorkflowGenerationOutput = (input: {
  request: FrozenWorkflowGeneration; generationId: string; outputIndex: number;
  sha256: string; width: number; height: number; blob: Blob;
}) => Promise<void>;
