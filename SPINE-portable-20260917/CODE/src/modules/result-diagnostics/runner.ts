import { ComponentRequirementSelectionService } from '../component-revisions/requirement-selection.ts';
import { decodeStrictRgbaPng } from '../image-processing/pngCodec.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { readCurrentRoleProductionRecord } from '../workspace-records/roleProductionRecords.ts';
import { ComponentDiagnosticService } from './service.ts';

export function runAutomaticComponentDiagnostics(input: { kernel: WorkspaceKernel; draftId: string; now?: string }) {
  if (!readCurrentRoleProductionRecord(input.kernel, { entityType: 'ProductionDraft', entityId: input.draftId, scopeId: input.draftId })) return [];
  const selections = new ComponentRequirementSelectionService(input.kernel).list(input.draftId);
  const diagnostics = new ComponentDiagnosticService(input.kernel);
  return selections.map((row) => {
    const readable = row.status === 'available' && row.current?.png;
    let opaquePixelCount = 0;
    let touchesCanvas = false;
    let resultPresent = false;
    if (readable) {
      try {
        const decoded = decodeStrictRgbaPng(input.kernel.readPinnedArtifact(row.current.png), { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
        resultPresent = true;
        for (let y = 0; y < decoded.height; y += 1) for (let x = 0; x < decoded.width; x += 1) {
          const opaque = decoded.rgba[(y * decoded.width + x) * 4 + 3] > 0;
          if (!opaque) continue;
          opaquePixelCount += 1;
          if (x === 0 || y === 0 || x === decoded.width - 1 || y === decoded.height - 1) touchesCanvas = true;
        }
      } catch {
        resultPresent = false;
      }
    }
    return diagnostics.evaluate({
      draftId: input.draftId,
      requirementId: row.requirement.requirementId,
      requirementRevision: row.requirement.revision,
      resultRevision: resultPresent ? row.current!.revision : null,
      styleLockRevision: row.selection.inputPins.styleLockRevision,
      measurements: {
        resultPresent,
        opaquePixelCount,
        touchesCanvas,
        touchAllowed: false,
        sourceMarginPixels: null,
        boundaryConfidence: row.sourceBindingStatus === 'frame-linked' ? 0.9 : null,
        ownerScore: null,
        competingOwnerScore: null,
        connectedForeignShare: null,
        structureDeviation: null,
        comparableStyleAreaPixels: 0,
        lineWidthDeltaRatio: null,
        edgeHardnessDeltaRatio: null,
        shadowLevelDelta: null,
        colorDeltaRatio: null,
      },
      evidenceRefs: [`requirement:${row.requirement.revision}`, resultPresent ? `result:${row.current!.revision}` : `selection:${row.selection.revision}`],
      now: input.now,
    });
  });
}
