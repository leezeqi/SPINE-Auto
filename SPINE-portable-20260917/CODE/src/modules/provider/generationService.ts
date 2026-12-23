import path from 'node:path';
import type { ArtifactPointer } from '../contracts/domain.ts';
import type { WorkspaceJobV1 } from '../jobs/contracts.ts';
import { JOB_EXECUTION_LIMITS, JobExecutor } from '../jobs/executor.ts';
import { JobRepository } from '../jobs/repository.ts';
import { GeneratedMaterialLibrary, type GeneratedMaterialEntryV1 } from '../material-library/store.ts';
import { DraftArtifactStore } from '../skin-drafts/artifactStore.ts';
import { LocalComponentActions } from '../skin-drafts/localActions.ts';
import { ComponentRevisionStore } from '../skin-drafts/revisions.ts';
import { DraftRepository } from '../skin-drafts/repository.ts';
import type { GenerationRequestEvidence, ProviderOperationProfile } from './contracts.ts';
import { GenerationEvidenceStore } from './evidence.ts';
import type { DecodedProviderResult } from './resultCodec.ts';

export type ProviderImageAdapter = { execute(input: { profile: ProviderOperationProfile; evidence: GenerationRequestEvidence; credential: string; resolveArtifact: (artifactRef: string) => { bytes: Uint8Array; mediaType: string }; signal?: AbortSignal }): Promise<DecodedProviderResult> };
export type ProviderGenerationOutput = {
  kind: 'generated-master' | 'generated-component';
  completedEvidenceRef: string;
  revisionId: string | null;
  masterId: string | null;
  outputArtifact: ArtifactPointer;
  materialEntry: GeneratedMaterialEntryV1 | null;
  warningCode: string | null;
};
export type ProviderGenerationExecution = { job: WorkspaceJobV1; idempotent: boolean; output: ProviderGenerationOutput | null; draftHeadHash: string };

export class ProviderGenerationService {
  readonly drafts: DraftRepository; readonly evidence: GenerationEvidenceStore; readonly jobs: JobRepository; readonly executor: JobExecutor; readonly materials: GeneratedMaterialLibrary; readonly adapter: ProviderImageAdapter; readonly profiles: readonly ProviderOperationProfile[]; readonly localActions: LocalComponentActions; readonly revisions: ComponentRevisionStore;
  constructor(input: { drafts: DraftRepository; evidence: GenerationEvidenceStore; jobs: JobRepository; executor: JobExecutor; materials: GeneratedMaterialLibrary; adapter: ProviderImageAdapter; profiles: readonly ProviderOperationProfile[] }) { this.drafts = input.drafts; this.evidence = input.evidence; this.jobs = input.jobs; this.executor = input.executor; this.materials = input.materials; this.adapter = input.adapter; this.profiles = input.profiles; this.localActions = new LocalComponentActions(input.drafts); this.revisions = new ComponentRevisionStore(input.drafts); }

  async executePrepared(input: { draftId: string; evidenceRef: string; profile?: ProviderOperationProfile; credential: string; expectedCurrentRevisionId?: string | null; addToLibrary: boolean; owner: string }): Promise<ProviderGenerationExecution> {
    const prepared = this.evidence.read(input.draftId, input.evidenceRef);
    if (prepared.status !== 'prepared') throw new ProviderGenerationServiceError('generation evidence is not prepared', 'provider-generation-evidence-state-invalid');
    const profile = input.profile ?? this.profiles.find((entry) => entry.profileId === prepared.operationProfileId);
    if (!profile) throw new ProviderGenerationServiceError('generation profile is unavailable', 'provider-generation-profile-not-found');
    if (profile.profileId !== prepared.operationProfileId) throw new ProviderGenerationServiceError('generation profile does not match prepared evidence', 'provider-generation-profile-evidence-mismatch');
    if ((prepared.componentId === null) !== (profile.operation === 'text-to-image')) throw new ProviderGenerationServiceError('generation profile target mismatch', 'provider-generation-profile-target-mismatch');
    const evidenceHash = input.evidenceRef.replace(/^generation-evidence:/u, '');
    const created = this.jobs.create({
      jobType: prepared.componentId === null ? 'generate-master' : 'generate-component', draftId: input.draftId, componentId: prepared.componentId,
      idempotencyKey: `provider:${prepared.requestId}`, inputHashes: [evidenceHash], executionKind: 'provider',
      lockClaims: [`draft-provider:${input.draftId}`, ...(prepared.componentId ? [`component-provider:${prepared.componentId}`] : [])], timeoutMs: JOB_EXECUTION_LIMITS.providerTotalTimeoutMs,
    });
    if (created.idempotent && created.job.state === 'succeeded') return { job: created.job, idempotent: true, output: this.findExistingOutput(input.draftId, prepared), draftHeadHash: this.drafts.loadDraft(input.draftId).head.current.sha256 };
    if (created.idempotent) return { job: created.job, idempotent: true, output: null, draftHeadHash: this.drafts.loadDraft(input.draftId).head.current.sha256 };
    let output: ProviderGenerationOutput | null = null;
    const job = await this.executor.execute(created.job.jobId, input.owner, async (context) => {
      context.markProviderIssued();
      let providerResult: DecodedProviderResult;
      try {
        const artifacts = this.artifacts(input.draftId);
        providerResult = await this.adapter.execute({ profile, evidence: prepared, credential: input.credential, resolveArtifact: (artifactRef) => { const artifact = artifacts.read(artifactRef); return { bytes: artifact.bytes, mediaType: artifact.pointer.mediaType }; }, signal: context.signal });
      } catch (error) {
        const known = typeof (error as { code?: unknown })?.code === 'string' && /^(?:provider-http|provider-result)/u.test(String((error as { code: string }).code));
        try { this.evidence.recordOutcome(input.draftId, input.evidenceRef, { status: known ? 'failed' : 'unknown', sanitizedResponse: { schemaVersion: 'provider-failure-summary-1', code: safeCode(error) } }); } catch { /* The job state remains the authoritative recovery signal when evidence completion itself fails. */ }
        if (known && error && typeof error === 'object') Object.assign(error, { providerOutcomeKnown: true });
        throw error;
      }
      const artifacts = this.artifacts(input.draftId); const storedOutputs = providerResult.outputs.map((entry) => artifacts.put(entry.outputBytes, 'image/png')); const stored = storedOutputs[0]!;
      const completed = this.evidence.recordOutcome(input.draftId, input.evidenceRef, { status: 'succeeded', responseCodecId: profile.resultCodecId, sanitizedResponse: providerResult.sanitizedResponse, outputArtifactRefs: storedOutputs.map((entry) => entry.artifactRef) });
      const common = { userPrompt: prepared.userPrompt, generationEvidenceRef: completed.evidenceRef };
      let revisionId: string | null = null; let masterId: string | null = null;
      if (prepared.componentId) { const result = this.localActions.model(input.draftId, prepared.componentId, { generatedPngBytes: providerResult.outputBytes, ...common, expectedCurrentRevisionId: input.expectedCurrentRevisionId }); revisionId = result.revision.revisionId; }
      else { const result = this.drafts.importGeneratedDesignMaster(input.draftId, { pngBytes: providerResult.outputBytes, ...common }); masterId = result.master.masterId; }
      let materialEntry: GeneratedMaterialEntryV1 | null = null; let warningCode: string | null = null;
      if (input.addToLibrary) {
        try { materialEntry = this.materials.add({ pngBytes: providerResult.outputBytes, userPrompt: prepared.userPrompt, source: { kind: prepared.componentId ? 'generated-component' : 'generated-master', draftId: input.draftId, componentId: prepared.componentId, revisionId, masterId, generationEvidenceRef: completed.evidenceRef } }).entry; }
        catch { warningCode = 'MATERIAL_LIBRARY_ADD_FAILED'; }
      }
      const { artifactRef, sha256, mediaType, byteLength } = stored; const outputArtifact = { artifactRef, sha256, mediaType, byteLength };
      output = { kind: prepared.componentId ? 'generated-component' : 'generated-master', completedEvidenceRef: completed.evidenceRef, revisionId, masterId, outputArtifact, materialEntry, warningCode };
      return { outputArtifacts: storedOutputs.map(({ artifactRef, sha256, mediaType, byteLength }) => ({ artifactRef, sha256, mediaType, byteLength })) };
    });
    return { job, idempotent: false, output, draftHeadHash: this.drafts.loadDraft(input.draftId).head.current.sha256 };
  }

  async deliverPreparedResult(input: { draftId: string; evidenceRef: string; profile: ProviderOperationProfile; providerResult?: DecodedProviderResult | null; expectedCurrentRevisionId?: string | null; addToLibrary: boolean; owner: string }): Promise<ProviderGenerationExecution> {
    const prepared = this.evidence.read(input.draftId, input.evidenceRef);
    if (prepared.status !== 'prepared') throw new ProviderGenerationServiceError('generation evidence is not prepared', 'provider-generation-evidence-state-invalid');
    if (input.profile.profileId !== prepared.operationProfileId) throw new ProviderGenerationServiceError('generation profile does not match prepared evidence', 'provider-generation-profile-evidence-mismatch');
    const evidenceHash = input.evidenceRef.replace(/^generation-evidence:/u, '');
    const created = this.jobs.create({
      jobType: prepared.componentId === null ? 'generate-master' : 'generate-component',
      draftId: input.draftId,
      componentId: prepared.componentId,
      idempotencyKey: `provider-delivery:${prepared.requestId}`,
      inputHashes: [evidenceHash],
      executionKind: 'local',
      lockClaims: [`draft-provider-delivery:${input.draftId}`, ...(prepared.componentId ? [`component-provider-delivery:${prepared.componentId}`] : [])],
      timeoutMs: 120_000,
    });
    if (created.idempotent && created.job.state === 'succeeded') return { job: created.job, idempotent: true, output: this.findExistingOutput(input.draftId, prepared), draftHeadHash: this.drafts.loadDraft(input.draftId).head.current.sha256 };
    if (created.idempotent) return { job: created.job, idempotent: true, output: null, draftHeadHash: this.drafts.loadDraft(input.draftId).head.current.sha256 };
    if (!input.providerResult) throw new ProviderGenerationServiceError('provider result is required for a new delivery', 'provider-generation-result-required');
    const providerResult = input.providerResult;
    let output: ProviderGenerationOutput | null = null;
    const job = await this.executor.execute(created.job.jobId, input.owner, async () => {
      const artifacts = this.artifacts(input.draftId);
      const storedOutputs = providerResult.outputs.map((entry) => artifacts.put(entry.outputBytes, 'image/png'));
      const stored = storedOutputs[0]!;
      const completed = this.evidence.recordOutcome(input.draftId, input.evidenceRef, { status: 'succeeded', responseCodecId: input.profile.resultCodecId, sanitizedResponse: providerResult.sanitizedResponse, outputArtifactRefs: storedOutputs.map((entry) => entry.artifactRef) });
      const common = { userPrompt: prepared.userPrompt, generationEvidenceRef: completed.evidenceRef };
      let revisionId: string | null = null;
      let masterId: string | null = null;
      if (prepared.componentId) revisionId = this.localActions.model(input.draftId, prepared.componentId, { generatedPngBytes: providerResult.outputBytes, ...common, expectedCurrentRevisionId: input.expectedCurrentRevisionId }).revision.revisionId;
      else masterId = this.drafts.importGeneratedDesignMaster(input.draftId, { pngBytes: providerResult.outputBytes, ...common }).master.masterId;
      let materialEntry: GeneratedMaterialEntryV1 | null = null;
      let warningCode: string | null = null;
      if (input.addToLibrary) {
        try { materialEntry = this.materials.add({ pngBytes: providerResult.outputBytes, userPrompt: prepared.userPrompt, source: { kind: prepared.componentId ? 'generated-component' : 'generated-master', draftId: input.draftId, componentId: prepared.componentId, revisionId, masterId, generationEvidenceRef: completed.evidenceRef } }).entry; }
        catch { warningCode = 'MATERIAL_LIBRARY_ADD_FAILED'; }
      }
      const { artifactRef, sha256, mediaType, byteLength } = stored;
      output = { kind: prepared.componentId ? 'generated-component' : 'generated-master', completedEvidenceRef: completed.evidenceRef, revisionId, masterId, outputArtifact: { artifactRef, sha256, mediaType, byteLength }, materialEntry, warningCode };
      return { outputArtifacts: storedOutputs.map(({ artifactRef, sha256, mediaType, byteLength }) => ({ artifactRef, sha256, mediaType, byteLength })) };
    });
    return { job, idempotent: false, output, draftHeadHash: this.drafts.loadDraft(input.draftId).head.current.sha256 };
  }

  private findExistingOutput(draftId: string, prepared: GenerationRequestEvidence): ProviderGenerationOutput | null {
    const draft = this.drafts.loadDraft(draftId).draft; let completedRef: string | null = null; let outputArtifact: ArtifactPointer | null = null;
    for (const ref of [...draft.generationEvidenceRefs].reverse()) { try { const candidate = this.evidence.read(draftId, ref); if (candidate.requestId === prepared.requestId && candidate.status === 'succeeded') { completedRef = ref; const artifact = this.artifacts(draftId).read(candidate.outputArtifacts[0]!.artifactRef).pointer; outputArtifact = { artifactRef: artifact.artifactRef, sha256: artifact.sha256, mediaType: artifact.mediaType, byteLength: artifact.byteLength }; break; } } catch { /* Skip unrelated damaged historical evidence. */ } }
    if (!completedRef || !outputArtifact) return null;
    let revisionId: string | null = null; let masterId: string | null = null;
    if (prepared.componentId) revisionId = this.revisions.listComponentRevisions(draftId, prepared.componentId).find((entry) => entry.revision.generationEvidenceRef === completedRef)?.revision.revisionId ?? null;
    else masterId = draft.designMasters.find((entry) => entry.generationRequestRef === completedRef)?.masterId ?? null;
    if ((prepared.componentId && !revisionId) || (!prepared.componentId && !masterId)) return null;
    const materialEntry = this.materials.list().find((entry) => entry.source.generationEvidenceRef === completedRef) ?? null;
    return { kind: prepared.componentId ? 'generated-component' : 'generated-master', completedEvidenceRef: completedRef, revisionId, masterId, outputArtifact, materialEntry, warningCode: null };
  }
  private artifacts(draftId: string) { return new DraftArtifactStore(path.join(this.drafts.root, draftId, 'artifacts')); }
}

function safeCode(error: unknown) { const code = (error as { code?: unknown })?.code; return typeof code === 'string' && /^[a-z0-9_-]{3,120}$/iu.test(code) ? code : 'provider-request-failed'; }
export class ProviderGenerationServiceError extends Error { readonly code: string; constructor(message: string, code: string) { super(message); this.code = code; } }
