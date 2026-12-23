import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import { parseDeliveryScopeOverlay, parseProductionDraft, type DeliveryScopeOverlay, type ProductionDraft } from './contracts/production.ts';
import { assertWorkflowTransition } from './contracts/transitions.ts';
import type { ProductionProjectCommit, ProductionProjectRepository, StoredProductionProject } from './project-repository.ts';

export type ProjectProfileBinding = {
  templateId: string;
  displayName: string;
  profileRevision: string;
  assetFingerprint: string;
  status: 'ready';
};

export type FoundationProfilePin = { templateId: string; profileRevision: string; assetFingerprint: string };

export type ProductionProjectBinding = {
  status: 'current' | 'stale';
  pinnedProfileRevision: string;
  currentProfileRevision: string | null;
  assetFingerprint: string | null;
  reasonCodes: string[];
};

export type ProductionProjectView = {
  draft: ProductionDraft;
  binding: ProductionProjectBinding;
  recordRevisionId: string;
  recordSha256: string;
  workspaceRootRevisionId: string;
  workspaceRootSha256: string;
  replayed: boolean;
  workspaceCommits: 0 | 1;
};

export class ProductionProjectError extends Error {
  readonly code: string;
  constructor(code: string, detail: string) { super(`${code}:${detail}`); this.name = 'ProductionProjectError'; this.code = code; }
}

export class ProjectProfileRegistry {
  private readonly byTemplate = new Map<string, ProjectProfileBinding>();
  readonly foundation: { status: 'current' | 'stale'; gateRevision: string };
  private readonly verifyFoundationCurrent: () => boolean;

  constructor(foundation: { status: 'current' | 'stale'; gateRevision: string; profilePins: readonly FoundationProfilePin[]; verifyCurrent: () => boolean }, bindings: readonly ProjectProfileBinding[], expectedTemplateCount = 16) {
    this.foundation = { status: foundation.status, gateRevision: foundation.gateRevision };
    this.verifyFoundationCurrent = foundation.verifyCurrent;
    if (typeof foundation.verifyCurrent !== 'function') fail('FOUNDATION_GATE_VERIFIER_REQUIRED', foundation.gateRevision);
    hash(foundation.gateRevision, 'FOUNDATION_GATE_REVISION_INVALID');
    if (bindings.length !== expectedTemplateCount) fail('PROJECT_PROFILE_SET_INVALID', String(bindings.length));
    if (foundation.profilePins.length !== expectedTemplateCount) fail('FOUNDATION_PROFILE_PIN_SET_INVALID', String(foundation.profilePins.length));
    const pins = new Map<string, FoundationProfilePin>();
    for (const pin of foundation.profilePins) {
      hash(pin.profileRevision, 'FOUNDATION_PROFILE_PIN_INVALID');
      hash(pin.assetFingerprint, 'FOUNDATION_PROFILE_PIN_INVALID');
      if (!pin.templateId || pins.has(pin.templateId)) fail('FOUNDATION_PROFILE_PIN_DUPLICATE', pin.templateId);
      pins.set(pin.templateId, pin);
    }
    for (const binding of bindings) {
      if (!binding.templateId || !binding.displayName || binding.status !== 'ready') fail('PROJECT_PROFILE_NOT_READY', binding.templateId);
      hash(binding.profileRevision, 'PROJECT_PROFILE_REVISION_INVALID');
      hash(binding.assetFingerprint, 'PROJECT_ASSET_FINGERPRINT_INVALID');
      if (this.byTemplate.has(binding.templateId)) fail('PROJECT_PROFILE_DUPLICATE', binding.templateId);
      const pin = pins.get(binding.templateId);
      if (!pin) fail('PROJECT_PROFILE_GATE_BINDING_MISSING', binding.templateId);
      if (foundation.status === 'current' && (pin.profileRevision !== binding.profileRevision || pin.assetFingerprint !== binding.assetFingerprint)) fail('PROJECT_PROFILE_GATE_BINDING_INVALID', binding.templateId);
      this.byTemplate.set(binding.templateId, Object.freeze({ ...binding }));
    }
  }

  listReady(): ProjectProfileBinding[] {
    return [...this.byTemplate.values()].sort((left, right) => compareUnicodeCodePoints(left.templateId, right.templateId));
  }

  get(templateId: string): ProjectProfileBinding | null {
    return this.byTemplate.get(templateId) ?? null;
  }

  assertCreationAllowed(): void {
    if (!this.isFoundationCurrent()) fail('FOUNDATION_GATE_STALE', this.foundation.gateRevision);
  }

  isFoundationCurrent(): boolean {
    if (this.foundation.status !== 'current') return false;
    try { return this.verifyFoundationCurrent() === true; } catch { return false; }
  }
}

export class RoleProductionProjectService {
  private readonly repository: ProductionProjectRepository;
  private readonly profiles: ProjectProfileRegistry;
  constructor(repository: ProductionProjectRepository, profiles: ProjectProfileRegistry) { this.repository = repository; this.profiles = profiles; }

  listReadyTemplates(): ProjectProfileBinding[] {
    this.profiles.assertCreationAllowed();
    return this.profiles.listReady();
  }

  readCatalogProjects(projectIds: readonly string[]) {
    const foundationCurrent = this.profiles.isFoundationCurrent();
    if (!foundationCurrent) fail('FOUNDATION_GATE_STALE', this.profiles.foundation.gateRevision);
    return {
      templates: this.profiles.listReady(),
      projects: projectIds.map((projectId) => this.view(this.requireProject(projectId), false, 0, foundationCurrent)),
    };
  }

  createProject(input: { commandId: string; templateId: string; mode: 'automatic' | 'step'; now?: string }): ProductionProjectView {
    command(input.commandId);
    const projectId = projectIdFor(input.commandId);
    const existing = this.repository.read(projectId);
    if (existing) {
      const initial = this.repository.readInitialDraft(projectId);
      if (!initial || initial.templateId !== input.templateId || initial.mode !== input.mode) fail('PROJECT_COMMAND_COLLISION', input.commandId);
      return this.view(existing, true, 0);
    }
    this.profiles.assertCreationAllowed();
    const binding = this.profiles.get(input.templateId);
    if (!binding) fail('PROJECT_TEMPLATE_NOT_READY', input.templateId);
    const draft = parseProductionDraft({
      schemaVersion: 'production-draft-1',
      draftId: projectId,
      templateId: binding.templateId,
      profileRevision: binding.profileRevision,
      mode: input.mode,
      currentStage: 'created',
      identityMasterHead: null,
      overlayHead: null,
      planHead: null,
      status: 'active',
      workspaceRevision: this.repository.currentWorkspaceSha256(projectId),
    });
    return this.viewCommit(this.repository.commitDraft({ commandId: input.commandId, draft, now: input.now }));
  }

  openProject(projectId: string): ProductionProjectView {
    const stored = this.repository.read(projectId);
    if (!stored) fail('PROJECT_NOT_FOUND', projectId);
    return this.view(stored, false, 0);
  }

  setMode(input: { commandId: string; projectId: string; mode: 'automatic' | 'step'; now?: string }): ProductionProjectView {
    return this.updateDraft(input.commandId, input.projectId, input.now, (draft) => ({ ...draft, mode: input.mode }));
  }

  controlProject(input: { commandId: string; projectId: string; action: 'pause' | 'resume' | 'cancel'; now?: string }): ProductionProjectView {
    return this.updateDraft(input.commandId, input.projectId, input.now, (draft) => {
      if (input.action === 'pause' && draft.status === 'active') return { ...draft, status: 'paused' as const };
      if (input.action === 'resume' && draft.status === 'paused') return { ...draft, status: 'active' as const };
      if (input.action === 'cancel' && ['active', 'paused', 'blocked'].includes(draft.status)) return { ...draft, status: 'cancelled' as const, currentStage: 'cancelled' as const };
      fail('PROJECT_CONTROL_INVALID', `${draft.status}:${input.action}`);
    });
  }

  updateOverlay(input: { commandId: string; projectId: string; addedComponentIds: string[]; enabledComponentIds: string[]; disabledComponentIds: string[]; variantIds: string[]; reason: string; source: 'user' | 'automatic-policy' | 'migration'; now?: string }): ProductionProjectView {
    command(input.commandId);
    const stored = this.requireProject(input.projectId);
    const overlayCore = {
      addedComponentIds: sortedUnique(input.addedComponentIds),
      enabledComponentIds: sortedUnique(input.enabledComponentIds),
      disabledComponentIds: sortedUnique(input.disabledComponentIds),
      variantIds: sortedUnique(input.variantIds),
      reason: input.reason,
      source: input.source,
      legalityResult: 'valid' as const,
    };
    const overlay: DeliveryScopeOverlay = parseDeliveryScopeOverlay({ schemaVersion: 'delivery-scope-overlay-1', overlayRevision: workspaceHash(overlayCore), ...overlayCore });
    const draft = parseProductionDraft({ ...stored.draft, workspaceRevision: stored.snapshot.current.workspaceRootSha256 });
    return this.viewCommit(this.repository.commitDraftWithOverlay({ commandId: input.commandId, draft, overlay, now: input.now }));
  }

  reopenProject(input: { commandId: string; projectId: string; now?: string }): ProductionProjectView {
    return this.updateDraft(input.commandId, input.projectId, input.now, (draft) => {
      if (draft.status !== 'exported' || draft.currentStage !== 'exported') fail('PROJECT_REOPEN_INVALID', `${draft.status}:${draft.currentStage}`);
      return { ...draft, status: 'active' as const, currentStage: 'export-preparable' as const };
    });
  }

  recoverProfileBinding(input: { commandId: string; projectId: string; now?: string }): ProductionProjectView {
    command(input.commandId);
    this.profiles.assertCreationAllowed();
    const stored = this.requireProject(input.projectId);
    const current = this.profiles.get(stored.draft.templateId);
    if (!current) fail('PROJECT_TEMPLATE_NOT_READY', stored.draft.templateId);
    if (current.profileRevision === stored.draft.profileRevision) {
      if (stored.draft.planHead === null && ['created', 'identity-resolved'].includes(stored.draft.currentStage)) return this.view(stored, true, 0);
      fail('PROJECT_PROFILE_BINDING_CURRENT', input.projectId);
    }
    const targetStage = stored.draft.identityMasterHead ? 'identity-resolved' as const : 'created' as const;
    assertWorkflowTransition('WFT-12', stored.draft.currentStage, targetStage);
    const draft = parseProductionDraft({
      ...stored.draft,
      profileRevision: current.profileRevision,
      planHead: null,
      currentStage: targetStage,
      status: 'active',
      workspaceRevision: stored.snapshot.current.workspaceRootSha256,
    });
    return this.viewCommit(this.repository.commitDraft({ commandId: input.commandId, draft, now: input.now }));
  }

  private updateDraft(commandId: string, projectId: string, now: string | undefined, mutate: (draft: ProductionDraft) => ProductionDraft): ProductionProjectView {
    command(commandId);
    const stored = this.requireProject(projectId);
    const draft = parseProductionDraft({ ...mutate(structuredClone(stored.draft)), workspaceRevision: stored.snapshot.current.workspaceRootSha256 });
    return this.viewCommit(this.repository.commitDraft({ commandId, draft, now }));
  }

  private requireProject(projectId: string): StoredProductionProject {
    const stored = this.repository.read(projectId);
    if (!stored) fail('PROJECT_NOT_FOUND', projectId);
    return stored;
  }

  private viewCommit(commitResult: ProductionProjectCommit): ProductionProjectView {
    return this.view(commitResult, commitResult.replayed, commitResult.workspaceCommits);
  }

  private view(stored: StoredProductionProject, replayed: boolean, workspaceCommits: 0 | 1, foundationCurrent = this.profiles.isFoundationCurrent()): ProductionProjectView {
    const current = this.profiles.get(stored.draft.templateId);
    const reasonCodes = [];
    if (!foundationCurrent) reasonCodes.push('FOUNDATION_GATE_STALE');
    if (!current) reasonCodes.push('PROFILE_NOT_FOUND');
    else if (current.profileRevision !== stored.draft.profileRevision) reasonCodes.push('PROFILE_REVISION_STALE');
    return {
      draft: structuredClone(stored.draft),
      binding: {
        status: reasonCodes.length === 0 ? 'current' : 'stale',
        pinnedProfileRevision: stored.draft.profileRevision,
        currentProfileRevision: current?.profileRevision ?? null,
        assetFingerprint: current?.assetFingerprint ?? null,
        reasonCodes,
      },
      recordRevisionId: stored.record.revisionId,
      recordSha256: stored.record.sha256,
      workspaceRootRevisionId: stored.snapshot.current.workspaceRootRevisionId,
      workspaceRootSha256: stored.snapshot.current.workspaceRootSha256,
      replayed,
      workspaceCommits,
    };
  }
}

function projectIdFor(commandId: string): string {
  return `production-${workspaceHash({ schemaVersion: 'production-project-id-1', commandId }).slice('sha256-'.length, 'sha256-'.length + 32)}`;
}

function sortedUnique(values: string[]): string[] {
  if (!Array.isArray(values) || values.some((value) => typeof value !== 'string' || value.length < 1)) fail('PROJECT_OVERLAY_ID_INVALID', canonicalJson(values));
  const result = [...values].sort(compareUnicodeCodePoints);
  if (new Set(result).size !== result.length) fail('PROJECT_OVERLAY_ID_DUPLICATE', canonicalJson(values));
  return result;
}

function command(value: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,160}$/u.test(value)) fail('PROJECT_COMMAND_ID_INVALID', value);
}

function hash(value: string, code: string): void {
  if (!/^sha256-[a-f0-9]{64}$/u.test(value)) fail(code, value);
}

function fail(code: string, detail: string): never {
  throw new ProductionProjectError(code, detail);
}
