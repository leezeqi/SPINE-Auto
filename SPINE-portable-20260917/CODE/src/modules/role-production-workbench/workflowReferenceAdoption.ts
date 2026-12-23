import type { PreparedImageInput } from '../image-processing/workSource.ts';
import { projectDb } from './projectDb.ts';
import { savePreparedImage } from './projectRepository.ts';
import { requireWritableWorkflow, updateWorkflow } from './workflowRepository.ts';

/** One accepted reference and its form binding commit together. Replaced source pixels remain historical inputs. */
export async function adoptWorkflowReference(projectId: string, prepared: PreparedImageInput, options: { purpose: 'reference' | 'weapon'; referencePurpose?: string; replaceImageId?: string }) {
  if (prepared.kind !== 'ready') throw new Error('请先准备可读的工作 PNG。');
  return projectDb.transaction('rw', [projectDb.projects, projectDb.images, projectDb.imageBlobs], async () => {
    const project = await requireWritableWorkflow(projectId);
    const ids = (project.workflow.forms.referenceIds ?? []) as string[];
    if (options.replaceImageId && !ids.includes(options.replaceImageId)) throw new Error('要替换的参考已变化，请关闭后重新选择。');
    const saved = await savePreparedImage(projectId, prepared, { expectedRevision: project.revision, importId: `image-${crypto.randomUUID()}` });
    const current = await requireWritableWorkflow(projectId);
    const forms = current.workflow.forms;
    const patch = options.purpose === 'weapon' ? { weaponImageId: saved.image.imageId } : {
      referenceIds: options.replaceImageId ? ids.map(id => id === options.replaceImageId ? saved.image.imageId : id) : [...ids, saved.image.imageId],
      referencePurposes: { ...(forms.referencePurposes as Record<string, string> ?? {}), [saved.image.imageId]: options.referencePurpose || '角色内容' },
    };
    await updateWorkflow(projectId, { forms: { ...forms, ...patch } }, current.revision);
    return saved.image;
  });
}
