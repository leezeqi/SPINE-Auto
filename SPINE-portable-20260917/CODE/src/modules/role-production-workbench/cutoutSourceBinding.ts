import { projectDb } from './projectDb'
import { ProjectRepositoryError } from './projectRepository'
import { requireWritableWorkflow } from './workflowRepository'
import { resolveStoredSource, workingVersionSource } from './sourceResolver'
import type { SourceKey } from '../image-processing/workSource'

/** Selecting a root restores its adopted pixels; it never rewrites that root's unadopted draft. */
export async function bindCutoutSplitSource(projectId: string, imageId: string, expectedRevision: number) {
  return projectDb.transaction('rw', projectDb.tables, async () => {
    const project = await requireWritableWorkflow(projectId)
    if (project.revision !== expectedRevision) throw new ProjectRepositoryError('revision-conflict', '工作流已更新，请重新载入后选择拆分来源。')
    let sourceRef: SourceKey | undefined
    if (imageId) {
      const image = await projectDb.images.get(imageId)
      if (!image || image.projectId !== projectId || image.workingStatus !== 'ready' || image.lifecycle !== 'active') throw new ProjectRepositoryError('invalid-input', '拆分源图不可用。')
      const document = await projectDb.cutoutDocuments.where('[projectId+sourceImageId+sourcePixelHash]').equals([projectId, imageId, image.pixelHash]).first()
      if (document?.adoptedWorkingVersionId) {
        const version = await projectDb.cutoutWorkingVersions.get(document.adoptedWorkingVersionId)
        if (!version || version.documentId !== document.documentId) throw new ProjectRepositoryError('storage-failure', '已采用的精修来源缺失。')
        sourceRef = workingVersionSource(version)
        await resolveStoredSource(projectId, sourceRef)
      }
    }
    const updated = { ...project, revision: project.revision + 1, updatedAt: Math.max(Date.now(), project.updatedAt + 1), workflow: { ...project.workflow, forms: { ...project.workflow.forms, splitSourceImageId: imageId, splitSourceRef: sourceRef } } }
    await projectDb.projects.put(updated)
    return updated
  })
}
