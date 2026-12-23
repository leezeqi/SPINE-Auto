import Dexie from 'dexie';
import { canonicalJson, sha256Bytes } from '../contracts/canonical.ts';
import { prepareImageInput } from '../image-processing/browserImageInput.ts';
import type { FrameCaptureWithSnapshot } from '../frame-capture/contracts.ts';
import type { StaticTemplate } from '../template-index/staticTemplateContracts.ts';

import { MAX_WORKING_PIXELS, type PreparedImageInput } from '../image-processing/workSource.ts';
import {
  projectDb,
  type ImageBlobRecord,
  type FrameSourceDetails,
  type ImageKind,
  type ImageRecord,
  type NeedsCopyImageRecord,
  type ProjectRecord,
  type ReadyImageRecord,
  type WorkingImageNormalization,
} from './projectDb.ts';

export type {
  ImageBlobRecord,
  ImageBlobRole,
  ImageKind,
  ImageLifecycle,
  ImageRecord,
  NeedsCopyImageRecord,
  ProjectMode,
  ProjectRecord,
  ReadyImageRecord,
  WorkingImageConversion,
  WorkingImageNormalization,
} from './projectDb.ts';

export interface SavePreparedImageOptions {
  expectedRevision: number;
  importId: string;
  parentImageId?: string;
}

export interface ListProjectsOptions {
  offset?: number;
  limit?: number;
  search?: string;
}

export type ProjectImageSource = 'all' | 'upload' | 'frame' | 'generation' | 'manual';

export type ProjectImageCursor = {
  createdAt: number;
  imageId: string;
};

export interface ListProjectImagesPageOptions {
  limit?: number;
  cursor?: ProjectImageCursor | null;
  direction?: 'oldest-first' | 'newest-first';
  search?: string;
  kind?: ImageKind | 'all';
  characterVersionId?: string;
  fromDate?: number;
  toDate?: number;
  source?: ProjectImageSource;
}

export interface ImageRelations {
  parent: ImageRecord | null;
  children: ImageRecord[];
  related: ImageRecord[];
}

export type ProjectRepositoryErrorCode =
  | 'invalid-input'
  | 'not-found'
  | 'revision-conflict'
  | 'idempotency-conflict'
  | 'storage-quota'
  | 'storage-failure';

export class ProjectRepositoryError extends Error {
  readonly code: ProjectRepositoryErrorCode;

  constructor(code: ProjectRepositoryErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ProjectRepositoryError';
    this.code = code;
  }
}

const SHA256_PATTERN = /^sha256-[0-9a-f]{64}$/;
const IMAGE_KINDS: readonly ImageKind[] = [
  'layout-reference',
  'source-frame',
  'uploaded-reference',
  'character',
  'three-view',
  'character-slice',
  'export-components',
  'weapon-reference',
  'weapon',
  'whole-image-version',
  'component-output',
];
const IMAGE_SOURCES: readonly ProjectImageSource[] = ['all', 'upload', 'frame', 'generation', 'manual'];
const GENERATION_IMAGE_KINDS: readonly ImageKind[] = [
  'character', 'three-view', 'character-slice', 'export-components', 'weapon',
];

function fail(code: ProjectRepositoryErrorCode, message: string): never {
  throw new ProjectRepositoryError(code, message);
}

function normalizedProjectName(name: string): string {
  if (typeof name !== 'string' || !name.trim()) fail('invalid-input', 'Project name cannot be empty.');
  if (name.trim().length > 120) fail('invalid-input', '项目名称不能超过120个字符。');
  return name.trim();
}

function requiredId(value: string, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    fail('invalid-input', `${label} must be a non-empty identifier.`);
  }
  return value;
}

function validRevision(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    fail('invalid-input', 'expectedRevision must be a positive integer.');
  }
  return value;
}

function validListInteger(value: number | undefined, fallback: number, label: string, minimum: number): number {
  const candidate = value ?? fallback;
  if (!Number.isSafeInteger(candidate) || candidate < minimum) {
    fail('invalid-input', `${label} must be an integer greater than or equal to ${minimum}.`);
  }
  return candidate;
}

function validTimestamp(value: number | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 0) fail('invalid-input', `${label} must be a non-negative safe integer.`);
  return value;
}

function validDimension(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) fail('invalid-input', `${label} must be a positive integer.`);
  return value;
}

function validHash(value: string, label: string): string {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    fail('invalid-input', `${label} must use the sha256- prefix followed by 64 lowercase hexadecimal characters.`);
  }
  return value;
}

function validBlob(value: Blob, label: string): Blob {
  if (!(value instanceof Blob) || value.size < 1) fail('invalid-input', `${label} must be a non-empty Blob.`);
  return value;
}

function validText(value: string, label: string): string {
  if (typeof value !== 'string' || !value.trim()) fail('invalid-input', `${label} cannot be empty.`);
  return value;
}

function copyNormalization(value: WorkingImageNormalization): WorkingImageNormalization {
  if (
    !value
    || typeof value !== 'object'
    || (value.orientation !== 'unchanged' && value.orientation !== 'from-image')
    || (value.colorSpace !== 'unchanged' && value.colorSpace !== 'browser-default')
  ) {
    fail('invalid-input', 'Working image normalization is invalid.');
  }
  return { orientation: value.orientation, colorSpace: value.colorSpace };
}

function newId(prefix: string): string {
  const uuid = typeof globalThis.crypto.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${uuid}`;
}

function nextUpdatedAt(previous: number): number {
  return Math.max(Date.now(), previous + 1);
}

function storageError(error: unknown, action: string): ProjectRepositoryError {
  if (error instanceof ProjectRepositoryError) return error;
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : String(error);
  if (name === 'QuotaExceededError' || /quota/i.test(message)) {
    return new ProjectRepositoryError(
      'storage-quota',
      `${action} failed because browser storage is full. Existing project data is unchanged; free storage and retry.`,
      { cause: error },
    );
  }
  return new ProjectRepositoryError(
    'storage-failure',
    `${action} failed in browser storage. Existing project data is unchanged; retry the storage operation.`,
    { cause: error },
  );
}

function requireProject(record: ProjectRecord | undefined, projectId: string): ProjectRecord {
  if (!record) fail('not-found', `Project ${projectId} was not found.`);
  return record;
}

function requireExpectedRevision(project: ProjectRecord, expectedRevision: number): void {
  if (project.revision !== expectedRevision) {
    fail(
      'revision-conflict',
      `Project revision conflict: expected ${expectedRevision}, current revision is ${project.revision}. Reload the project and retry.`,
    );
  }
}

function validatePreparedImage(input: PreparedImageInput): void {
  if (!input || typeof input !== 'object' || (input.kind !== 'ready' && input.kind !== 'needs-copy')) {
    fail('invalid-input', 'Prepared image input is invalid.');
  }
  validText(input.fileName, 'File name');
  validText(input.mime, 'MIME type');
  validBlob(input.originalBlob, 'Original image');
  validHash(input.fileHash, 'File hash');
  if (!input.originalSize || typeof input.originalSize !== 'object') {
    fail('invalid-input', 'Original image dimensions are required.');
  }
  validDimension(input.originalSize.width, 'Original width');
  validDimension(input.originalSize.height, 'Original height');

  if (input.kind === 'ready') {
    if (!input.working || typeof input.working !== 'object') fail('invalid-input', 'Working image is required.');
    validBlob(input.working.png, 'Working PNG');
    validBlob(input.working.thumbnail, 'Thumbnail');
    validHash(input.working.pixelHash, 'Pixel hash');
    const width = validDimension(input.working.width, 'Working width');
    const height = validDimension(input.working.height, 'Working height');
    if (width * height > MAX_WORKING_PIXELS) {
      fail('invalid-input', `Working image exceeds the ${MAX_WORKING_PIXELS.toLocaleString()} pixel limit.`);
    }
    if (!['strict-png', 'browser-decoded', 'resized'].includes(input.working.conversion)) {
      fail('invalid-input', 'Working image conversion is invalid.');
    }
    copyNormalization(input.working.normalization);
  }
}

export function snapshotPreparedImage(input: PreparedImageInput): PreparedImageInput {
  validatePreparedImage(input);
  const original = {
    fileName: input.fileName,
    mime: input.mime,
    originalBlob: input.originalBlob,
    fileHash: input.fileHash,
    originalSize: { width: input.originalSize.width, height: input.originalSize.height },
  };
  if (input.kind === 'needs-copy') return { ...original, kind: 'needs-copy' };
  return {
    ...original,
    kind: 'ready',
    working: {
      png: input.working.png,
      pixelHash: input.working.pixelHash,
      thumbnail: input.working.thumbnail,
      width: input.working.width,
      height: input.working.height,
      conversion: input.working.conversion,
      normalization: copyNormalization(input.working.normalization),
    },
  };
}

function validateIdempotentImage(
  existing: ImageRecord,
  projectId: string,
  input: PreparedImageInput,
  parentImageId: string | null,
): void {
  const commonMatches = existing.projectId === projectId
    && existing.fileHash === input.fileHash
    && existing.parentImageId === parentImageId
    && existing.fileName === input.fileName
    && existing.mime === input.mime
    && existing.originalWidth === input.originalSize.width
    && existing.originalHeight === input.originalSize.height;
  const workingMatches = input.kind === 'ready'
    ? existing.workingStatus === 'ready'
      && existing.pixelHash === input.working.pixelHash
      && existing.width === input.working.width
      && existing.height === input.working.height
      && existing.conversion === input.working.conversion
      && existing.normalization.orientation === input.working.normalization.orientation
      && existing.normalization.colorSpace === input.working.normalization.colorSpace
    : existing.workingStatus === 'needs-copy';

  if (!commonMatches || !workingMatches) {
    fail('idempotency-conflict', `Import ID ${existing.imageId} is already associated with a different import payload.`);
  }
}

export async function createProject(name: string, binding?: { template: StaticTemplate; runtimeSetId: string }): Promise<ProjectRecord> {
  const storedName = normalizedProjectName(name);
  if (binding && (binding.template.status !== 'ready' || !binding.template.runtimeSets.some(runtime => runtime.runtimeSetId === binding.runtimeSetId && runtime.status === 'ready' && runtime.animations.length > 0))) {
    fail('invalid-input', '请选择资源完整且有可用动作的模板。');
  }
  const now = Date.now();
  const project: ProjectRecord = {
    projectId: newId('project'),
    name: storedName,
    mode: binding ? 'template' : 'new-character',
    templateId: binding ? requiredId(binding.template.templateId, 'Template ID') : null,
    templateVersion: binding ? validHash(binding.template.version, 'Template version') : null,
    runtimeSetId: binding ? requiredId(binding.runtimeSetId, 'Runtime set ID') : null,
    selectedFrameIds: [],
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await projectDb.transaction('rw', projectDb.projects, async () => {
      await projectDb.projects.add(project);
    });
    return project;
  } catch (error) {
    throw storageError(error, 'Creating the project');
  }
}

export async function listProjects(options: ListProjectsOptions = {}): Promise<ProjectRecord[]> {
  const offset = validListInteger(options.offset, 0, 'Project offset', 0);
  const limit = validListInteger(options.limit, 20, 'Project limit', 1);
  const search = options.search?.trim().toLocaleLowerCase() ?? '';
  let collection = projectDb.projects.orderBy('updatedAt').reverse();
  if (search) collection = collection.filter((project) => project.name.toLocaleLowerCase().includes(search));
  return collection.offset(offset).limit(limit).toArray();
}

export async function getProject(projectId: string): Promise<ProjectRecord | null> {
  const record = await projectDb.projects.get(requiredId(projectId, 'Project ID'));
  return record ?? null;
}

export async function renameProject(
  projectId: string,
  name: string,
  expectedRevision: number,
): Promise<ProjectRecord> {
  const storedProjectId = requiredId(projectId, 'Project ID');
  const storedName = normalizedProjectName(name);
  const revision = validRevision(expectedRevision);

  try {
    return await projectDb.transaction('rw', projectDb.projects, async () => {
      const project = requireProject(await projectDb.projects.get(storedProjectId), storedProjectId);
      requireExpectedRevision(project, revision);
      if (project.name === storedName) return project;
      const updated: ProjectRecord = {
        ...project,
        projectId: project.projectId,
        name: storedName,
        mode: project.mode,
        templateId: project.templateId,
        templateVersion: project.templateVersion,
        revision: project.revision + 1,
        createdAt: project.createdAt,
        updatedAt: nextUpdatedAt(project.updatedAt),
      };
      await projectDb.projects.put(updated);
      return updated;
    });
  } catch (error) {
    throw storageError(error, 'Renaming the project');
  }
}

export async function listProjectImages(projectId: string): Promise<ImageRecord[]> {
  const storedProjectId = requiredId(projectId, 'Project ID');
  return projectDb.images
    .where('[projectId+lifecycle+createdAt+imageId]')
    .between(
      [storedProjectId, 'active', Dexie.minKey, Dexie.minKey],
      [storedProjectId, 'active', Dexie.maxKey, Dexie.maxKey],
    )
    .toArray();
}

export async function listProjectImagesPage(
  projectId: string,
  options: ListProjectImagesPageOptions = {},
): Promise<{ images: ImageRecord[]; nextCursor: ProjectImageCursor | null }> {
  const storedProjectId = requiredId(projectId, 'Project ID');
  if (!options || typeof options !== 'object') fail('invalid-input', 'Image page options are invalid.');
  const limit = validListInteger(options.limit, 50, 'Image page limit', 1);
  if (limit === Number.MAX_SAFE_INTEGER) fail('invalid-input', 'Image page limit is too large.');
  const kind = options.kind ?? 'all';
  if (kind !== 'all' && !IMAGE_KINDS.includes(kind)) fail('invalid-input', 'Image kind filter is invalid.');
  const source = options.source ?? 'all';
  if (!IMAGE_SOURCES.includes(source)) fail('invalid-input', 'Image source filter is invalid.');
  const direction = options.direction ?? 'newest-first';
  if (direction !== 'oldest-first' && direction !== 'newest-first') {
    fail('invalid-input', 'Image page direction is invalid.');
  }
  if (options.search !== undefined && typeof options.search !== 'string') fail('invalid-input', 'Image search must be text.');
  const search = options.search?.trim().toLocaleLowerCase() ?? '';
  const characterVersionId = options.characterVersionId === undefined
    ? undefined
    : requiredId(options.characterVersionId, 'Character version ID');
  const fromDate = validTimestamp(options.fromDate, 'Image fromDate');
  const toDate = validTimestamp(options.toDate, 'Image toDate');
  if (fromDate !== undefined && toDate !== undefined && fromDate > toDate) {
    fail('invalid-input', 'Image fromDate cannot be later than toDate.');
  }
  let cursor: ProjectImageCursor | null = null;
  if (options.cursor !== undefined && options.cursor !== null) {
    if (!options.cursor || typeof options.cursor !== 'object') fail('invalid-input', 'Image cursor is invalid.');
    const createdAt = validTimestamp(options.cursor.createdAt, 'Image cursor createdAt');
    cursor = { createdAt: createdAt!, imageId: requiredId(options.cursor.imageId, 'Image cursor ID') };
  }

  const index = kind === 'all'
    ? '[projectId+lifecycle+createdAt+imageId]'
    : '[projectId+lifecycle+kind+createdAt+imageId]';
  const minimum = kind === 'all'
    ? [storedProjectId, 'active', Dexie.minKey, Dexie.minKey]
    : [storedProjectId, 'active', kind, Dexie.minKey, Dexie.minKey];
  const maximum = kind === 'all'
    ? [storedProjectId, 'active', Dexie.maxKey, Dexie.maxKey]
    : [storedProjectId, 'active', kind, Dexie.maxKey, Dexie.maxKey];
  const cursorKey = cursor
    ? kind === 'all'
      ? [storedProjectId, 'active', cursor.createdAt, cursor.imageId]
      : [storedProjectId, 'active', kind, cursor.createdAt, cursor.imageId]
    : null;
  const lower = direction === 'oldest-first' && cursorKey ? cursorKey : minimum;
  const upper = direction === 'newest-first' && cursorKey ? cursorKey : maximum;
  let collection = projectDb.images
    .where(index)
    .between(lower, upper, !(direction === 'oldest-first' && cursorKey), !(direction === 'newest-first' && cursorKey));
  if (direction === 'newest-first') collection = collection.reverse();
  if (search || characterVersionId !== undefined || fromDate !== undefined || toDate !== undefined || source !== 'all') {
    collection = collection.filter((image) => {
      if (search && !image.fileName.toLocaleLowerCase().includes(search)) return false;
      if (characterVersionId !== undefined && image.characterVersionId !== characterVersionId) return false;
      if (fromDate !== undefined && image.createdAt < fromDate) return false;
      if (toDate !== undefined && image.createdAt > toDate) return false;
      return source === 'all' || imageSource(image) === source;
    });
  }
  const selected = await collection.limit(limit + 1).toArray();
  const images = selected.slice(0, limit);
  const last = images.at(-1);
  return {
    images,
    nextCursor: selected.length > limit && last ? { createdAt: last.createdAt, imageId: last.imageId } : null,
  };
}

export async function listImageCharacterVersions(projectId: string): Promise<string[]> {
  const storedProjectId = requiredId(projectId, 'Project ID');
  const records = await projectDb.images
    .where('[projectId+lifecycle+characterVersionId+createdAt+imageId]')
    .between(
      [storedProjectId, 'active', Dexie.minKey, Dexie.minKey, Dexie.minKey],
      [storedProjectId, 'active', Dexie.maxKey, Dexie.maxKey, Dexie.maxKey],
    )
    .toArray();
  return [...new Set(records.flatMap((image) => image.characterVersionId ? [image.characterVersionId] : []))].sort();
}

export async function getImageRelations(projectId: string, imageId: string): Promise<ImageRelations> {
  const storedProjectId = requiredId(projectId, 'Project ID');
  const storedImageId = requiredId(imageId, 'Image ID');
  const image = await projectDb.images.get(storedImageId);
  if (!image || image.projectId !== storedProjectId || image.lifecycle !== 'active') {
    fail('not-found', `Active image ${storedImageId} was not found in project ${storedProjectId}.`);
  }

  const [storedParent, children, sameRoot, sameCharacterVersion] = await Promise.all([
    image.parentImageId ? projectDb.images.get(image.parentImageId) : Promise.resolve(undefined),
    projectDb.images
      .where('[projectId+lifecycle+parentImageId+createdAt+imageId]')
      .between(
        [storedProjectId, 'active', image.imageId, Dexie.minKey, Dexie.minKey],
        [storedProjectId, 'active', image.imageId, Dexie.maxKey, Dexie.maxKey],
      )
      .reverse()
      .toArray(),
    projectDb.images
      .where('[projectId+lifecycle+rootImageId+createdAt+imageId]')
      .between(
        [storedProjectId, 'active', image.rootImageId, Dexie.minKey, Dexie.minKey],
        [storedProjectId, 'active', image.rootImageId, Dexie.maxKey, Dexie.maxKey],
      )
      .reverse()
      .toArray(),
    image.characterVersionId
      ? projectDb.images
        .where('[projectId+lifecycle+characterVersionId+createdAt+imageId]')
        .between(
          [storedProjectId, 'active', image.characterVersionId, Dexie.minKey, Dexie.minKey],
          [storedProjectId, 'active', image.characterVersionId, Dexie.maxKey, Dexie.maxKey],
        )
        .reverse()
        .toArray()
      : Promise.resolve([]),
  ]);
  const parent = storedParent?.projectId === storedProjectId && storedParent.lifecycle === 'active'
    ? storedParent
    : null;
  const directIds = new Set([image.imageId, parent?.imageId, ...children.map((child) => child.imageId)]);
  const relatedById = new Map<string, ImageRecord>();
  for (const candidate of [...sameRoot, ...sameCharacterVersion]) {
    if (!directIds.has(candidate.imageId)) relatedById.set(candidate.imageId, candidate);
  }
  return {
    parent,
    children: children.sort(compareImagesNewestFirst),
    related: [...relatedById.values()].sort(compareImagesNewestFirst),
  };
}

export function imageSource(image: ImageRecord): Exclude<ProjectImageSource, 'all'> | null {
  if (image.cutOperationId !== null
    || image.kind === 'whole-image-version'
    || image.kind === 'layout-reference'
    || image.kind === 'component-output') return 'manual';
  if (image.kind === 'source-frame') return 'frame';
  if (image.generationId !== null || GENERATION_IMAGE_KINDS.includes(image.kind)) return 'generation';
  if (image.sourceFrameId !== null) return 'frame';
  if (image.kind === 'uploaded-reference' || image.kind === 'weapon-reference') return 'upload';
  return null;
}

function compareImagesNewestFirst(left: ImageRecord, right: ImageRecord): number {
  if (left.createdAt !== right.createdAt) return right.createdAt - left.createdAt;
  if (left.imageId === right.imageId) return 0;
  return left.imageId < right.imageId ? 1 : -1;
}

export async function getImage(imageId: string): Promise<ImageRecord | null> {
  const record = await projectDb.images.get(requiredId(imageId, 'Image ID'));
  return record ?? null;
}

export async function readImageBlob(blobId: string): Promise<Blob> {
  const storedBlobId = requiredId(blobId, 'Blob ID');
  const record = await projectDb.imageBlobs.get(storedBlobId);
  if (!record) fail('not-found', `Image Blob ${storedBlobId} was not found.`);
  if (!(record.blob instanceof Blob) || record.blob.size !== record.byteLength) {
    fail('storage-failure', `Image Blob ${storedBlobId} is damaged or incomplete.`);
  }
  return record.blob;
}

export async function savePreparedImage(
  projectId: string,
  prepared: PreparedImageInput,
  options: SavePreparedImageOptions,
): Promise<{ project: ProjectRecord; image: ImageRecord }> {
  const storedProjectId = requiredId(projectId, 'Project ID');
  const imageId = requiredId(options.importId, 'Import ID');
  const expectedRevision = validRevision(options.expectedRevision);
  const parentImageId = options.parentImageId === undefined
    ? null
    : requiredId(options.parentImageId, 'Parent image ID');
  // Capture all caller-owned metadata before opening/awaiting the transaction.
  // Blob bytes are immutable; nested metadata objects need private copies.
  const input = snapshotPreparedImage(prepared);

  const originalBlobId = newId('blob-original');
  const workingBlobId = input.kind === 'ready' ? newId('blob-working') : null;
  const thumbnailBlobId = input.kind === 'ready' ? newId('blob-thumbnail') : null;

  try {
    return await projectDb.transaction(
      'rw',
      projectDb.projects,
      projectDb.imageBlobs,
      projectDb.images,
      async () => {
        const existing = await projectDb.images.get(imageId);
        if (existing) {
          validateIdempotentImage(existing, storedProjectId, input, parentImageId);
          return {
            project: requireProject(await projectDb.projects.get(storedProjectId), storedProjectId),
            image: existing,
          };
        }

        const project = requireProject(await projectDb.projects.get(storedProjectId), storedProjectId);
        requireExpectedRevision(project, expectedRevision);
        const createdAt = nextUpdatedAt(project.updatedAt);

        let rootImageId = imageId;
        if (parentImageId !== null) {
          const parent = await projectDb.images.get(parentImageId);
          if (!parent) fail('not-found', `Parent image ${parentImageId} was not found.`);
          if (parent.projectId !== storedProjectId) {
            fail('invalid-input', 'Parent image must belong to the same project.');
          }
          if (parent.fileHash !== input.fileHash) {
            fail('invalid-input', 'A working copy must retain its parent image original file hash.');
          }
          rootImageId = parent.rootImageId;
        }

        const originalBlob: ImageBlobRecord = {
          blobId: originalBlobId,
          imageId,
          role: 'original',
          blob: input.originalBlob,
          byteLength: input.originalBlob.size,
          createdAt,
        };
        await projectDb.imageBlobs.add(originalBlob);

        let image: ImageRecord;
        if (input.kind === 'ready') {
          const source = {
            imageId,
            pixelHash: input.working.pixelHash,
            width: input.working.width,
            height: input.working.height,
          };
          const workingBlob: ImageBlobRecord = {
            blobId: workingBlobId!,
            imageId,
            role: 'working',
            blob: input.working.png,
            byteLength: input.working.png.size,
            createdAt,
          };
          const thumbnailBlob: ImageBlobRecord = {
            blobId: thumbnailBlobId!,
            imageId,
            role: 'thumbnail',
            blob: input.working.thumbnail,
            byteLength: input.working.thumbnail.size,
            createdAt,
          };
          await projectDb.imageBlobs.bulkAdd([workingBlob, thumbnailBlob]);
          const ready: ReadyImageRecord = {
            imageId,
            projectId: storedProjectId,
            fileName: input.fileName,
            mime: input.mime,
            kind: 'uploaded-reference',
            lifecycle: 'active',
            trashedAt: null,
            originalBlobId,
            fileHash: input.fileHash,
            originalWidth: input.originalSize.width,
            originalHeight: input.originalSize.height,
            workingStatus: 'ready',
            blobId: workingBlobId!,
            source,
            pixelHash: input.working.pixelHash,
            width: input.working.width,
            height: input.working.height,
            thumbnailBlobId: thumbnailBlobId!,
            conversion: input.working.conversion,
            normalization: copyNormalization(input.working.normalization),
            parentImageId,
            sourceImageId: parentImageId,
            rootImageId,
            generationId: null,
            sourceFrameId: null,
            characterVersionId: null,
            templateId: null,
            templateVersion: null,
            cutOperationId: null,
            cutOperationHash: null,
            cutDraftId: null,
            cutMaskBlobId: null,
            cutGeometryMaskBlobId: null,
            cutBaselineMaskBlobId: null,
            createdAt,
          };
          image = ready;
        } else {
          const needsCopy: NeedsCopyImageRecord = {
            imageId,
            projectId: storedProjectId,
            fileName: input.fileName,
            mime: input.mime,
            kind: 'uploaded-reference',
            lifecycle: 'active',
            trashedAt: null,
            originalBlobId,
            fileHash: input.fileHash,
            originalWidth: input.originalSize.width,
            originalHeight: input.originalSize.height,
            workingStatus: 'needs-copy',
            blobId: null,
            source: null,
            pixelHash: null,
            width: null,
            height: null,
            thumbnailBlobId: null,
            conversion: null,
            normalization: null,
            parentImageId,
            sourceImageId: parentImageId,
            rootImageId,
            generationId: null,
            sourceFrameId: null,
            characterVersionId: null,
            templateId: null,
            templateVersion: null,
            cutOperationId: null,
            cutOperationHash: null,
            cutDraftId: null,
            cutMaskBlobId: null,
            cutGeometryMaskBlobId: null,
            cutBaselineMaskBlobId: null,
            createdAt,
          };
          image = needsCopy;
        }

        await projectDb.images.add(image);
        const updatedProject: ProjectRecord = {
          ...project,
          projectId: project.projectId,
          name: project.name,
          mode: project.mode,
          templateId: project.templateId,
          templateVersion: project.templateVersion,
          revision: project.revision + 1,
          createdAt: project.createdAt,
          updatedAt: createdAt,
        };
        await projectDb.projects.put(updatedProject);
        return { project: updatedProject, image };
      },
    );
  } catch (error) {
    throw storageError(error, 'Saving the image');
  }
}

/** Decode/hash before the short transaction; the nested image save joins this same atomic write. */
export async function saveCapturedFrame(
  projectId: string,
  result: FrameCaptureWithSnapshot,
  options: { expectedRevision: number; captureId: string; binding: { templateId: string; templateVersion: string; runtimeSetId: string }; signal?: AbortSignal; selectAsReference?: boolean },
): Promise<{ project: ProjectRecord; image: ReadyImageRecord }> {
  const ownerId = requiredId(projectId, 'Project ID');
  const imageId = requiredId(options.captureId, 'Capture ID');
  const revision = validRevision(options.expectedRevision);
  const binding = { templateId: requiredId(options.binding.templateId, 'Template ID'),
    templateVersion: validHash(options.binding.templateVersion, 'Template version'), runtimeSetId: requiredId(options.binding.runtimeSetId, 'Runtime set ID') };
  const signal = options.signal;
  signal?.throwIfAborted();
  const frozen = structuredClone(result);
  const { capture, snapshot } = frozen;
  if (capture.schemaVersion !== 'frame-capture-result-1' || snapshot.schemaVersion !== 'frame-pose-snapshot-1'
    || capture.slotId !== null || capture.spec.includeSlotIdMap || capture.spec.hiddenSlotIndices.length !== 0
    || capture.spec.loop || capture.spec.requestedTimeMicros !== capture.spec.effectiveTimeMicros) {
    fail('invalid-input', '截图必须包含同一时刻的完整角色与帧资料。');
  }
  const matrix = snapshot.worldToImageMatrix;
  if (matrix.length !== 6 || !matrix.every(Number.isFinite) || matrix[0] * matrix[3] - matrix[1] * matrix[2] === 0
    || !Object.values(snapshot.captureRect).every(Number.isFinite) || snapshot.captureRect.width <= 0 || snapshot.captureRect.height <= 0) {
    fail('invalid-input', '截图坐标矩阵或捕获范围无效。');
  }
  const artifact = ({ mimeType, byteLength, sha256 }: typeof capture.color) => ({ mimeType, byteLength, sha256 });
  const { captureHash, color, alpha, ...rest } = capture;
  const evidence = { ...rest, color: artifact(color), alpha: artifact(alpha), slotId: null };
  if (await sha256Bytes(new TextEncoder().encode(canonicalJson(evidence))) !== captureHash
    || color.bytes.byteLength !== color.byteLength || await sha256Bytes(color.bytes) !== color.sha256
    || alpha.bytes.byteLength !== alpha.byteLength || await sha256Bytes(alpha.bytes) !== alpha.sha256) {
    fail('invalid-input', '截图文件与帧资料校验不一致。');
  }
  const filename = `${capture.spec.animationName}-${capture.spec.effectiveTimeMicros}us.png`;
  const prepared = await prepareImageInput(new Blob([new Uint8Array(color.bytes).buffer], { type: 'image/png' }), filename);
  signal?.throwIfAborted();
  if (prepared.kind !== 'ready' || prepared.working.conversion !== 'strict-png'
    || prepared.working.pixelHash !== capture.pixelEvidence.rgbaSha256
    || prepared.working.width !== capture.spec.canvas.width || prepared.working.height !== capture.spec.canvas.height) {
    fail('invalid-input', '截图 PNG 像素与捕获记录不一致，未保存此帧。');
  }
  try {
    return await projectDb.transaction('rw', projectDb.projects, projectDb.images, projectDb.imageBlobs, async () => {
      signal?.throwIfAborted();
      const project = requireProject(await projectDb.projects.get(ownerId), ownerId);
      if (project.mode !== 'template' || project.templateId !== capture.spec.templateId || project.templateId !== binding.templateId
        || project.templateVersion !== binding.templateVersion || project.runtimeSetId !== binding.runtimeSetId) {
        fail('invalid-input', '截图来源与项目固定的模板不一致。');
      }
      const details: FrameSourceDetails = { kind: 'frame', ...binding, capture: { ...evidence, captureHash }, snapshot };
      const existing = await projectDb.images.get(imageId);
      if (existing) {
        if (existing.projectId !== ownerId || existing.kind !== 'source-frame' || existing.workingStatus !== 'ready'
          || existing.fileHash !== prepared.fileHash || canonicalJson(existing.sourceDetails ?? null) !== canonicalJson(details)) {
          fail('idempotency-conflict', '此截图编号已经用于其它内容。');
        }
        return { project, image: existing };
      }
      requireExpectedRevision(project, revision);
      const saved = await savePreparedImage(ownerId, prepared, { expectedRevision: revision, importId: imageId });
      const image: ReadyImageRecord = { ...saved.image as ReadyImageRecord, kind: 'source-frame', sourceFrameId: imageId,
        templateId: project.templateId, templateVersion: project.templateVersion, sourceDetails: details };
      await projectDb.images.put(image);
      // The workflow's “加入当前帧” saves pixels and selection in the same transaction.
      // Navigation must never leave a committed capture outside the selected-frame list.
      const selectedFrameIds = [...new Set([...(project.workflow?.orderedFrameIds ?? project.selectedFrameIds ?? []), imageId])];
      const updatedProject = options.selectAsReference ? { ...saved.project, selectedFrameIds,
        ...(saved.project.workflow ? { workflow: { ...saved.project.workflow, orderedFrameIds: selectedFrameIds } } : {}) } : saved.project;
      if (options.selectAsReference) await projectDb.projects.put(updatedProject);
      signal?.throwIfAborted();
      return { project: updatedProject, image };
    });
  } catch (error) { signal?.throwIfAborted(); if (error instanceof DOMException && error.name === 'AbortError') throw error; throw storageError(error, 'Saving the captured frame'); }
}

export async function listSavedFrames(projectId: string): Promise<ReadyImageRecord[]> {
  const images = await listProjectImages(requiredId(projectId, 'Project ID'));
  return images.filter((image): image is ReadyImageRecord => image.kind === 'source-frame' && image.workingStatus === 'ready' && image.sourceDetails?.kind === 'frame');
}

export async function setFrameReferences(projectId: string, frameImageIds: string[], expectedRevision: number): Promise<ProjectRecord> {
  const ownerId = requiredId(projectId, 'Project ID');
  const revision = validRevision(expectedRevision);
  const ids = frameImageIds.map(id => requiredId(id, 'Frame image ID'));
  if (new Set(ids).size !== ids.length) fail('invalid-input', '参考帧不能重复选择。');
  try {
    return await projectDb.transaction('rw', projectDb.projects, projectDb.images, async () => {
      const project = requireProject(await projectDb.projects.get(ownerId), ownerId);
      requireExpectedRevision(project, revision);
      if (project.mode !== 'template') fail('invalid-input', '新角色项目不使用模板动作帧。');
      for (const id of ids) {
        const image = await projectDb.images.get(id);
        if (!image || image.projectId !== ownerId || image.lifecycle !== 'active' || image.kind !== 'source-frame'
          || image.workingStatus !== 'ready' || image.templateId !== project.templateId || image.templateVersion !== project.templateVersion
          || image.sourceDetails?.runtimeSetId !== project.runtimeSetId) fail('invalid-input', '所选帧已不可用或不属于此模板项目。');
      }
      if (canonicalJson(ids) === canonicalJson(project.selectedFrameIds ?? [])) return project;
      const updated: ProjectRecord = { ...project, selectedFrameIds: ids, ...(project.workflow ? { workflow: { ...project.workflow, orderedFrameIds: ids } } : {}), revision: project.revision + 1, updatedAt: nextUpdatedAt(project.updatedAt) };
      await projectDb.projects.put(updated);
      return updated;
    });
  } catch (error) { throw storageError(error, 'Selecting reference frames'); }
}

export { projectDb } from './projectDb.ts';
