import { canonicalJson } from '../contracts/canonical.ts';
import { parseProjectFrameCaptureRevisionV2, parseTemplateFrameCaptureRevisionV2, type FrameCaptureRevisionV2 } from '../frame-capture/persistenceContracts.ts';
import { decodeStrictRgbaPng } from '../image-processing/pngCodec.ts';
import { templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import type { ExactFrameInput } from '../role-production/contracts/frame-input.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import type { ProductionPlan } from './contracts.ts';

export function resolvePlanFrameInput(plan: ProductionPlan, taskId: string): ExactFrameInput | null {
  if (plan.schemaVersion === 'production-plan-2') return null;
  const byId = new Map(plan.tasks.map((entry) => [entry.task.taskId, entry]));
  const visited = new Set<string>();
  const presets = new Set<string>();
  let explicitWeapon = false;
  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const entry = byId.get(id);
    if (!entry) throw frameError('PLAN_FRAME_TASK_UNKNOWN');
    if (entry.imageTaskSpec?.outputScope?.kind === 'full-weapon') explicitWeapon = true;
    if (entry.task.kind === 'frame-capture') {
      const refs = entry.task.inputRefs.filter((ref) => ref.startsWith('preset:'));
      if (refs.length !== 1) throw frameError('PLAN_FRAME_TASK_BINDING_INVALID');
      presets.add(refs[0].slice('preset:'.length));
    }
    for (const dependencyId of entry.task.dependencyIds) visit(dependencyId);
  };
  visit(taskId);
  if (presets.size === 0 && explicitWeapon) return null;
  if (presets.size !== 1) throw frameError('PLAN_FRAME_LINEAGE_AMBIGUOUS');
  const binding = plan.frameInputs?.find((entry) => entry.framePresetId === [...presets][0]);
  if (!binding) throw frameError('PLAN_EXACT_FRAME_INPUT_REQUIRED');
  return binding;
}

export function readFrameCaptureRevision(kernel: WorkspaceKernel, input: { projectId: string; templateId: string; revision: string }): FrameCaptureRevisionV2 {
  for (const owner of ['production', 'template'] as const) {
    const scopeId = owner === 'production' ? input.projectId : templateProductionProfileScopeId(input.templateId);
    const entityType = owner === 'production' ? 'ProjectFrameCaptureRevision' : 'TemplateFrameCaptureRevision';
    const snapshot = kernel.read(owner, roleProductionAggregateId(owner, scopeId));
    for (const ref of snapshot.index?.recordRefs ?? []) {
      if (ref.entityType !== entityType) continue;
      const payload = kernel.readRecord(ref).payload as { revision?: string };
      if (payload.revision !== input.revision) continue;
      const capture = owner === 'production' ? parseProjectFrameCaptureRevisionV2(payload) : parseTemplateFrameCaptureRevisionV2(payload);
      if (capture.captureSpec.templateId !== input.templateId || (owner === 'production' && capture.scopeId !== input.projectId)) throw frameError('PLAN_FRAME_SCOPE_MISMATCH');
      return capture;
    }
  }
  throw frameError('PLAN_FRAME_CAPTURE_RECORD_MISSING');
}

export function readPlanFrameCapture(kernel: WorkspaceKernel, plan: ProductionPlan, taskId: string): FrameCaptureRevisionV2 {
  const binding = resolvePlanFrameInput(plan, taskId);
  if (!binding) throw frameError('PLAN_EXACT_FRAME_INPUT_REQUIRED');
  const capture = readFrameCaptureRevision(kernel, { projectId: plan.projectId, templateId: plan.templateId, revision: binding.capture.revision });
  if (canonicalJson(capture) !== canonicalJson(binding.capture)) throw frameError('PLAN_FRAME_CAPTURE_PIN_MISMATCH');
  const decoded = decodeStrictRgbaPng(kernel.readPinnedArtifact(capture.artifacts.color), { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  // Browser captures hash renderer readback before Canvas PNG encoding. Its RGB
  // can round during the premultiplied Canvas round-trip; that hash is not the
  // decoded PNG hash. readPinnedArtifact verifies the exact saved PNG bytes.
  let alphaPixels = 0;
  for (let offset = 3; offset < decoded.rgba.length; offset += 4) if (decoded.rgba[offset] > 0) alphaPixels += 1;
  if (decoded.width !== capture.captureSpec.canvas.width || decoded.height !== capture.captureSpec.canvas.height || alphaPixels < 1 || alphaPixels !== capture.pixelEvidence.alphaPixels) throw frameError('PLAN_FRAME_PIXELS_MISMATCH');
  return capture;
}

function frameError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
