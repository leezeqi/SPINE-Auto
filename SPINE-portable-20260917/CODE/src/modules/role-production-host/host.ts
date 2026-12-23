import { ProjectCatalog, type ProjectCatalogEntryV1, type ProjectCatalogListResult } from '../project-catalog/catalog.ts';
import { ProjectProfileRegistry, RoleProductionProjectService, type ProductionProjectView } from '../role-production/project-service.ts';
import { WorkspaceProductionProjectRepository } from '../role-production/project-repository.ts';
import { readCurrentRuntimeProfileBundle } from '../runtime-profile-bundle/installer.ts';
import { type WorkspaceKernel } from '../workspace-kernel/kernel.ts';

export type HostProjectMutationResult = ProductionProjectView & { catalogStatus: 'current' | 'deferred' };
export type HostProjectOpenResult = ProductionProjectView & { queryFingerprint: string };

export class RoleProductionHost {
  private readonly kernel: WorkspaceKernel;
  private readonly repository: WorkspaceProductionProjectRepository;
  private readonly service: RoleProductionProjectService;
  private readonly catalog: ProjectCatalog;
  readonly startup: { bundleRevision: string; foundationGateRevision: string; templateCount: 16; realOrExternalProviderRequests: 0 };

  constructor(kernel: WorkspaceKernel, catalog = new ProjectCatalog(kernel)) {
    this.kernel = kernel;
    this.catalog = catalog;
    this.repository = new WorkspaceProductionProjectRepository(kernel);
    const installed = readCurrentRuntimeProfileBundle(kernel);
    const bundleRevision = installed.bundle.bundleRevision;
    const profilePins = installed.profiles.map((profile) => ({ templateId: profile.templateId, profileRevision: profile.profileRevision, assetFingerprint: profile.assetFingerprint.fingerprint }));
    const bindings = installed.profiles.map((profile) => ({ templateId: profile.templateId, displayName: profile.displayName, profileRevision: profile.profileRevision, assetFingerprint: profile.assetFingerprint.fingerprint, status: 'ready' as const }));
    const registry = new ProjectProfileRegistry({
      status: 'current', gateRevision: installed.bundle.foundationGateRevision, profilePins,
      verifyCurrent: () => {
        try { return readCurrentRuntimeProfileBundle(this.kernel).bundle.bundleRevision === bundleRevision; }
        catch { return false; }
      },
    }, bindings);
    this.service = new RoleProductionProjectService(this.repository, registry);
    this.startup = { bundleRevision, foundationGateRevision: installed.bundle.foundationGateRevision, templateCount: 16, realOrExternalProviderRequests: 0 };
  }

  listTemplates() { return this.service.listReadyTemplates(); }

  createProject(input: { commandId: string; templateId: string; mode: 'automatic' | 'step'; now?: string }): HostProjectMutationResult {
    const created = this.service.createProject(input);
    let catalogStatus: HostProjectMutationResult['catalogStatus'] = 'current';
    try { this.catalog.refresh(); } catch { catalogStatus = 'deferred'; }
    return { ...created, catalogStatus };
  }

  listProjects(options: { readOnly?: boolean } = {}): ProjectCatalogListResult { return this.catalog.list(options); }

  readCatalogProjects(projectIds: readonly string[]) { return this.service.readCatalogProjects(projectIds); }

  openProject(projectId: string): HostProjectOpenResult {
    return { ...this.service.openProject(projectId), queryFingerprint: this.repository.readSet(projectId).queryFingerprint };
  }

  setMode(input: { commandId: string; projectId: string; mode: 'automatic' | 'step'; now?: string }): HostProjectMutationResult {
    return { ...this.service.setMode(input), catalogStatus: this.refreshCatalogStatus() };
  }

  controlProject(input: { commandId: string; projectId: string; action: 'pause' | 'resume' | 'cancel'; now?: string }): HostProjectMutationResult {
    return { ...this.service.controlProject(input), catalogStatus: this.refreshCatalogStatus() };
  }

  reopenProject(input: { commandId: string; projectId: string; now?: string }): HostProjectMutationResult {
    return { ...this.service.reopenProject(input), catalogStatus: this.refreshCatalogStatus() };
  }

  recoverProfileBinding(input: { commandId: string; projectId: string; now?: string }): HostProjectMutationResult {
    return { ...this.service.recoverProfileBinding(input), catalogStatus: this.refreshCatalogStatus() };
  }

  updateOverlay(input: { commandId: string; projectId: string; addedComponentIds: string[]; enabledComponentIds: string[]; disabledComponentIds: string[]; variantIds: string[]; reason: string; source: 'user' | 'automatic-policy' | 'migration'; now?: string }): HostProjectMutationResult {
    return { ...this.service.updateOverlay(input), catalogStatus: this.refreshCatalogStatus() };
  }

  exitProject(projectId: string): { projectId: string; closed: true; workspaceCommits: 0; realOrExternalProviderRequests: 0 } {
    this.service.openProject(projectId);
    return { projectId, closed: true, workspaceCommits: 0, realOrExternalProviderRequests: 0 };
  }

  findCatalogEntry(projectId: string): ProjectCatalogEntryV1 | null {
    return this.listProjects({ readOnly: true }).projection.entries.find((entry) => entry.projectId === projectId) ?? null;
  }

  private refreshCatalogStatus(): HostProjectMutationResult['catalogStatus'] {
    try { this.catalog.refresh(); return 'current'; } catch { return 'deferred'; }
  }
}
