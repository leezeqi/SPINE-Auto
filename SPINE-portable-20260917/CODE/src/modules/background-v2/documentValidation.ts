import type { BackgroundDocumentV2, Snapshot, StageSetting } from './documentTypes.ts';
import type { PixelPoint } from '../cutout-processing/types.ts';
import { DocumentResources, sourceKeyIdentity, validateBlobRef, validateMaskRef, validateScopeShape, validateSourceKey, type DocumentResourceResolver } from './documentResources.ts';
import { hashBytes } from './snapshots.ts';
import { getCutoutModelRegistration } from '../cutout-models/registry.ts';
import { validateModelConfig } from './modelValidation.ts';
import { validateLegacyProfessional, requireLegacyReady } from './legacyExecution.ts';
import { validateRecipe, validateStage, validateManualCommands } from './recipeValidation.ts';
import * as v from './validationPrimitives.ts';
export const CLEANUP_STAGE_ORDER = ['layered-edge-erosion', 'edge-color-to-alpha', 'chroma-edge-despill', 'low-alpha-cleanup', 'line-alpha-cutoff', 'island-cleanup'] as const;
export const ENHANCEMENT_STAGE_ORDER = ['residual-desaturate', 'line-sharpen', 'edge-sharpen', 'color-adjustments', 'color-quantize', 'residual-to-black', 'semi-transparent-to-black', 'alpha-overlay', 'semi-transparent-solidify', 'inner-stroke'] as const;
export interface ValidatedBackgroundDocument {
    document: BackgroundDocumentV2;
    resources: DocumentResources;
    unavailableImplementations: string[];
}
const unique = (values: string[], path: string) => { if (new Set(values).size !== values.length)
    v.invalid('BG_DUPLICATE_ID', path); };
const id = (value: unknown, path: string) => v.text(value, path);
function point(value: unknown, path: string, width: number, height: number, integer = true): asserts value is PixelPoint {
    const p = v.object(value, path, ['x', 'y']);
    const check = integer ? v.integer : v.number;
    check(p.x, path + '.x', 0, integer ? width - 1 : width);
    check(p.y, path + '.y', 0, integer ? height - 1 : height);
}
// UI percentages use .01; imported byte-normalized coverage may use n/255 without lossy rounding.
function opacity(value: unknown, path: string) { const n = v.number(value, path, 0, 1); if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-7 && Math.abs(n * 255 - Math.round(n * 255)) > 1e-7)
    v.invalid('BG_NUMBER_STEP', path); }
function brush(value: unknown, path: string) { const b = v.object(value, path, ['sourceSnapshotId', 'radius', 'hardness', 'opacity']); id(b.sourceSnapshotId, path + '.sourceSnapshotId'); v.number(b.radius, path + '.radius', .5, 150, .5); v.number(b.hardness, path + '.hardness', 0, 1, .01); opacity(b.opacity, path + '.opacity'); }
function snapshotShape(value: unknown, path: string): asserts value is Snapshot {
    const s = v.object(value, path, ['snapshotId', 'coordinateFrameId', 'rootSourceKey', 'rgba', 'pngSha256', 'width', 'height', 'pixelFormat', 'alphaSemantics', 'rgbSemantics', 'recoveryRecords']);
    id(s.snapshotId, path + '.snapshotId');
    id(s.coordinateFrameId, path + '.coordinateFrameId');
    validateSourceKey(s.rootSourceKey, path + '.rootSourceKey');
    validateBlobRef(s.rgba, path + '.rgba');
    v.hash(s.pngSha256, path + '.pngSha256');
    const width = v.integer(s.width, path + '.width', 1, 16000000), height = v.integer(s.height, path + '.height', 1, 16000000);
    if (width * height > 16000000)
        v.invalid('BG_PIXEL_BUDGET', path);
    if (width !== s.rootSourceKey.width || height !== s.rootSourceKey.height)
        v.invalid('BG_SNAPSHOT_ROOT_DIMENSIONS', path);
    if (s.rgba.byteLength !== width * height * 4)
        v.invalid('BG_SNAPSHOT_RGBA_LENGTH', path + '.rgba');
    v.enumeration(s.pixelFormat, path + '.pixelFormat', ['straight-alpha-rgba8']);
    v.enumeration(s.alphaSemantics, path + '.alphaSemantics', ['authored', 'composited-on-known-background', 'unknown']);
    v.enumeration(s.rgbSemantics, path + '.rgbSemantics', ['foreground', 'composited-known-background', 'unknown']);
    v.array(s.recoveryRecords, path + '.recoveryRecords');
}
function settingShape(value: unknown, path: string, order: readonly string[], width: number, height: number): asserts value is StageSetting {
    const row = v.object(value, path, ['implementation', 'algorithmVersion', 'stage']);
    v.enumeration(row.implementation, path + '.implementation', ['legacy-1', 'background-2']);
    id(row.algorithmVersion, path + '.algorithmVersion');
    validateStage(row.stage, { width, height }, path + '.stage');
    const stage = row.stage as StageSetting['stage'];
    if (!order.includes(stage.id))
        v.invalid('BG_STAGE_LOCATION', path);
    if (stage.id === 'edge-sharpen')
        v.number(stage.factor, path + '.stage.factor', 0, 10, .1);
}
function settings(value: unknown, path: string, order: readonly string[], width: number, height: number): StageSetting[] {
    const list = v.array(value, path);
    list.forEach((row, i) => settingShape(row, `${path}[${i}]`, order, width, height));
    const typed = list as StageSetting[], ids = typed.map(row => row.stage.id);
    unique(ids, path);
    let previous = -1;
    for (const stageId of ids) {
        const at = order.indexOf(stageId);
        if (at <= previous)
            v.invalid('BG_STAGE_ORDER', path);
        previous = at;
    }
    return typed;
}
function overrideShape(value: unknown, path: string, pixels: number) {
    const keys = ['tolerance', 'antiAlias', 'gaussianSigma', 'boundaryBand', 'edgeShrink', 'feather', 'edgeColorStrength', 'edgeColorRadius', 'lowAlphaThreshold', 'islandArea', 'islandAlphaThreshold'];
    const all = v.object(value, path, keys);
    const ranges: Record<string, readonly [
        number,
        number,
        number
    ]> = { tolerance: [0, 100, 1], gaussianSigma: [0, 3, .1], boundaryBand: [1, 8, .5], edgeShrink: [0, 20, .5], feather: [0, 20, .5], edgeColorStrength: [0, 100, 1], edgeColorRadius: [1, 16, 1], lowAlphaThreshold: [0, 255, 1], islandArea: [0, pixels, 1], islandAlphaThreshold: [0, 255, 1] };
    for (const key of keys) {
        const p = path + '.' + key, raw = all[key];
        if (!raw || typeof raw !== 'object')
            v.invalid('BG_AUTO_VALUE_INVALID', p);
        const mode = (raw as {
            mode?: unknown;
        }).mode;
        const item = v.object(raw, p, mode === 'manual' ? ['mode', 'value'] : ['mode']);
        v.enumeration(mode, p + '.mode', ['auto', 'manual']);
        if (mode === 'auto')
            continue;
        if (key === 'antiAlias')
            v.bool(item.value, p + '.value');
        else if (key === 'islandArea' && item.value === 'reference-by-image-size')
            continue;
        else
            v.number(item.value, p + '.value', ...ranges[key]!);
    }
}
function canonical(value: unknown): string { if (Array.isArray(value))
    return '[' + value.map(canonical).join(',') + ']'; if (value && typeof value === 'object')
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical((value as Record<string, unknown>)[k])).join(',') + '}'; return JSON.stringify(value); }
function freeze<T>(value: T, seen = new WeakSet<object>()): T { if (value && typeof value === 'object' && !seen.has(value)) {
    seen.add(value);
    for (const child of Object.values(value))
        freeze(child, seen);
    Object.freeze(value);
} return value; }
export async function validateBackgroundDocument(input: unknown, resolver: DocumentResourceResolver, options: {
    purpose?: 'view' | 'recompute';
} = {}): Promise<ValidatedBackgroundDocument> {
    const operation = v.object(options, '$options', [], ['purpose']);
    const purpose = v.enumeration(operation.purpose ?? 'view', '$options.purpose', ['view', 'recompute']);
    let copy: unknown;
    try {
        copy = structuredClone(input);
    }
    catch {
        v.invalid('BG_DOCUMENT_NOT_CLONEABLE', '$');
    }
    const root = v.object(copy, '$', ['schemaVersion', 'planVersion', 'documentId', 'revision', 'sourceSnapshotId', 'baseSnapshotId', 'snapshots', 'matteBindings', 'cleanup', 'enhancements', 'models', 'professional', 'repairs', 'result', 'view']);
    v.enumeration(root.schemaVersion, '$.schemaVersion', ['spine-background-document-2']);
    v.enumeration(root.planVersion, '$.planVersion', ['1.2']);
    id(root.documentId, '$.documentId');
    v.integer(root.revision, '$.revision');
    id(root.sourceSnapshotId, '$.sourceSnapshotId');
    id(root.baseSnapshotId, '$.baseSnapshotId');
    const snapshotList = v.array(root.snapshots, '$.snapshots', 1);
    snapshotList.forEach((s, i) => snapshotShape(s, `$.snapshots[${i}]`));
    const snapshots = snapshotList as Snapshot[], resources = new DocumentResources(snapshots, resolver);
    const source = resources.snapshot(root.sourceSnapshotId as string, '$.sourceSnapshotId'), base = resources.snapshot(root.baseSnapshotId as string, '$.baseSnapshotId');
    resources.assertSameFrame([source.snapshotId, base.snapshotId], '$.baseSnapshotId');
    const frameRoots = new Map<string, string>();
    for (const s of snapshots) {
        const rootKey = sourceKeyIdentity(s.rootSourceKey), previous = frameRoots.get(s.coordinateFrameId);
        if (previous && previous !== rootKey)
            v.invalid('BG_FRAME_ROOT_CONFLICT', '$.snapshots');
        frameRoots.set(s.coordinateFrameId, rootKey);
        await resources.verifySnapshot(s.snapshotId, '$.snapshots.' + s.snapshotId);
    }
    const size = { width: source.width, height: source.height };
    const cleanup = v.object(root.cleanup, '$.cleanup', ['scheme', 'strength', 'overrides', 'specialStages', 'algorithmVersion', 'background']);
    v.enumeration(cleanup.scheme, '$.cleanup.scheme', ['standard', 'detail', 'strong']);
    v.integer(cleanup.strength, '$.cleanup.strength', 0, 100);
    id(cleanup.algorithmVersion, '$.cleanup.algorithmVersion');
    overrideShape(cleanup.overrides, '$.cleanup.overrides', size.width * size.height);
    const cleanupStages = settings(cleanup.specialStages, '$.cleanup.specialStages', CLEANUP_STAGE_ORDER, size.width, size.height);
    const enhancement = v.object(root.enhancements, '$.enhancements', ['stages']);
    const enhancementStages = settings(enhancement.stages, '$.enhancements.stages', ENHANCEMENT_STAGE_ORDER, size.width, size.height);
    const background = cleanup.background;
    if (!background || typeof background !== 'object')
        v.invalid('BG_BACKGROUND_INVALID', '$.cleanup.background');
    if ((background as {
        mode?: unknown;
    }).mode === 'auto') {
        const b = v.object(background, '$.cleanup.background', ['mode', 'resolvedRgb', 'confidence']);
        v.enumeration(b.confidence, '$.cleanup.background.confidence', ['trusted', 'uncertain']);
        if (b.resolvedRgb !== null)
            v.rgb(b.resolvedRgb, '$.cleanup.background.resolvedRgb');
        if ((b.confidence === 'trusted') !== (b.resolvedRgb !== null))
            v.invalid('BG_BACKGROUND_CONFIDENCE', '$.cleanup.background');
    }
    else {
        const b = v.object(background, '$.cleanup.background', ['mode', 'rgb', 'sourceSnapshotId', 'point']);
        v.enumeration(b.mode, '$.cleanup.background.mode', ['picked']);
        v.rgb(b.rgb, '$.cleanup.background.rgb');
        id(b.sourceSnapshotId, '$.cleanup.background.sourceSnapshotId');
        resources.assertSameFrame([source.snapshotId, b.sourceSnapshotId as string], '$.cleanup.background');
        if (b.point !== null) {
            const r = await resources.raster(b.sourceSnapshotId as string);
            point(b.point, '$.cleanup.background.point', r.width, r.height);
            const offset = (b.point.y * r.width + b.point.x) * 4;
            for (let c = 0; c < 3; c++)
                if ((b.rgb as number[])[c] !== r.rgba[offset + c])
                    v.invalid('BG_PICKED_COLOR_SOURCE_MISMATCH', '$.cleanup.background.rgb');
        }
    }
    const models = v.object(root.models, '$.models', ['foreground', 'preSmoothing']);
    validateModelConfig(models.foreground, { legacy: false, slot: 'foreground' }, '$.models.foreground');
    validateModelConfig(models.preSmoothing, { legacy: false, slot: 'preSmoothing' }, '$.models.preSmoothing');
    const unavailable: string[] = [];
    const professional = v.object(root.professional, '$.professional', ['active', 'config']);
    v.bool(professional.active, '$.professional.active');
    if (professional.active && professional.config === null)
        v.invalid('BG_PROFESSIONAL_CONFIG_REQUIRED', '$.professional.config');
    if (professional.config !== null) {
        const p = v.object(professional.config, '$.professional.config', ['algorithmVersion', 'recipe', 'secondSourceKey', 'roi', 'keep', 'remove', 'legacyStages', 'legacyModels', 'legacyManual'], ['execution', 'legacyEdgeBackgroundColor']);
        validateLegacyProfessional(p, size, '$.professional.config');
        id(p.algorithmVersion, '$.professional.config.algorithmVersion');
        if (professional.active && p.algorithmVersion !== '1.0.0')
            unavailable.push('professional/' + p.algorithmVersion);
        if (p.recipe !== null) validateRecipe(p.recipe, size, '$.professional.config.recipe');
        for (const [i, s] of v.array(p.legacyStages, '$.professional.config.legacyStages').entries()) {
            const stagePath = `$.professional.config.legacyStages[${i}]`;
            validateStage(s, size, stagePath);
            if ((s as {
                id: string;
            }).id === 'color-adjustments')
                v.invalid('BG_LEGACY_STAGE_REQUIRED', stagePath);
        }
        for (const [i, m] of v.array(p.legacyModels, '$.professional.config.legacyModels').entries())
            validateModelConfig(m, { legacy: true }, `$.professional.config.legacyModels[${i}]`);
        validateManualCommands(p.legacyManual, size, '$.professional.config.legacyManual');
        const mode = (p.recipe as {
            mode: string;
        } | null)?.mode;
        if (mode === 'double-background' && p.secondSourceKey === null)
            v.invalid('BG_SECOND_SOURCE_REQUIRED', '$.professional.config.secondSourceKey');
        if (p.secondSourceKey !== null) {
            validateSourceKey(p.secondSourceKey, '$.professional.config.secondSourceKey');
            if (p.secondSourceKey.width !== size.width || p.secondSourceKey.height !== size.height)
                v.invalid('BG_SECOND_SOURCE_DIMENSIONS', '$.professional.config.secondSourceKey');
            await resources.source(p.secondSourceKey, '$.professional.config.secondSourceKey');
        }
        if (mode === 'local-color-region' && p.roi === null)
            v.invalid('BG_PROFESSIONAL_ROI_REQUIRED', '$.professional.config.roi');
        if (p.roi !== null) {
            validateScopeShape(p.roi, '$.professional.config.roi');
            await resources.scope(p.roi, '$.professional.config.roi', source.snapshotId);
        }
        for (const key of ['keep', 'remove'])
            if (p[key] !== null) {
                validateMaskRef(p[key], `$.professional.config.${key}`);
                await resources.mask(p[key], `$.professional.config.${key}`, source.snapshotId);
            }
    }
    const repairs = v.object(root.repairs, '$.repairs', ['seeds', 'restoreStrokes', 'localRecoveries', 'protection', 'brush', 'seedTolerancePct', 'pauseShrink']);
    brush(repairs.brush, '$.repairs.brush');
    resources.assertSameFrame([source.snapshotId, (repairs.brush as {
            sourceSnapshotId: string;
        }).sourceSnapshotId], '$.repairs.brush');
    v.integer(repairs.seedTolerancePct, '$.repairs.seedTolerancePct', 0, 100);
    v.bool(repairs.pauseShrink, '$.repairs.pauseShrink');
    const seeds = v.array(repairs.seeds, '$.repairs.seeds', 0, 5);
    for (const [i, value] of seeds.entries()) {
        const p = `$.repairs.seeds[${i}]`, s = v.object(value, p, ['id', 'sourceSnapshotId', 'point', 'sampledRgb', 'tolerancePct', 'scope', 'implementation', 'enabled']);
        id(s.id, p + '.id');
        id(s.sourceSnapshotId, p + '.sourceSnapshotId');
        resources.assertSameFrame([source.snapshotId, s.sourceSnapshotId as string], p);
        v.rgb(s.sampledRgb, p + '.sampledRgb');
        v.integer(s.tolerancePct, p + '.tolerancePct', 0, 100);
        v.enumeration(s.implementation, p + '.implementation', ['seed-clear-v2']);
        v.bool(s.enabled, p + '.enabled');
        const r = await resources.raster(s.sourceSnapshotId as string, p);
        point(s.point, p + '.point', r.width, r.height);
        const offset = (s.point.y * r.width + s.point.x) * 4;
        for (let c = 0; c < 3; c++)
            if ((s.sampledRgb as number[])[c] !== r.rgba[offset + c])
                v.invalid('BG_SEED_COLOR_SOURCE_MISMATCH', p);
        validateScopeShape(s.scope, p + '.scope');
        await resources.scope(s.scope, p + '.scope', s.sourceSnapshotId as string);
    }
    unique(seeds.map(s => (s as {
        id: string;
    }).id), '$.repairs.seeds');
    const strokes = v.array(repairs.restoreStrokes, '$.repairs.restoreStrokes');
    for (const [i, value] of strokes.entries()) {
        const p = `$.repairs.restoreStrokes[${i}]`, s = v.object(value, p, ['id', 'sourceSnapshotId', 'points', 'radius', 'hardness', 'opacity', 'scope', 'coverage', 'brushVersion', 'enabled']);
        id(s.id, p + '.id');
        id(s.sourceSnapshotId, p + '.sourceSnapshotId');
        resources.assertSameFrame([source.snapshotId, s.sourceSnapshotId as string], p);
        v.number(s.radius, p + '.radius', .5, 150, .5);
        v.number(s.hardness, p + '.hardness', 0, 1, .01);
        opacity(s.opacity, p + '.opacity');
        id(s.brushVersion, p + '.brushVersion');
        v.bool(s.enabled, p + '.enabled');
        const owner = resources.snapshot(s.sourceSnapshotId as string, p);
        v.array(s.points, p + '.points', 1).forEach((pointValue, n) => point(pointValue, `${p}.points[${n}]`, owner.width, owner.height, false));
        validateMaskRef(s.coverage, p + '.coverage');
        if (s.coverage.snapshotId !== s.sourceSnapshotId)
            v.invalid('BG_STROKE_COVERAGE_SOURCE', p + '.coverage');
        const finalCoverage = await resources.mask(s.coverage, p + '.coverage', s.sourceSnapshotId as string);
        validateScopeShape(s.scope, p + '.scope');
        const strokeScope = await resources.scope(s.scope, p + '.scope', s.sourceSnapshotId as string);
        if (finalCoverage.some((value, index) => value > strokeScope.coverage[index]!))
            v.invalid('BG_STROKE_OUTSIDE_SCOPE', p + '.coverage');
    }
    unique(strokes.map(s => (s as {
        id: string;
    }).id), '$.repairs.restoreStrokes');
    if (repairs.protection !== null) {
        const p = v.object(repairs.protection, '$.repairs.protection', ['mask', 'sourceSnapshotId']);
        id(p.sourceSnapshotId, '$.repairs.protection.sourceSnapshotId');
        validateMaskRef(p.mask, '$.repairs.protection.mask');
        if (p.mask.snapshotId !== p.sourceSnapshotId)
            v.invalid('BG_PROTECTION_SOURCE', '$.repairs.protection');
        await resources.mask(p.mask, '$.repairs.protection.mask', source.snapshotId);
    }
    const bindings = v.array(root.matteBindings, '$.matteBindings');
    for (const [i, value] of bindings.entries()) {
        const p = `$.matteBindings[${i}]`, b = v.object(value, p, ['bindingId', 'compositeSnapshotId', 'alphaSnapshotId', 'coordinateFrameId', 'scope', 'colorSpace', 'origin', 'generatorVersion']);
        for (const key of ['bindingId', 'compositeSnapshotId', 'alphaSnapshotId', 'coordinateFrameId', 'generatorVersion'])
            id(b[key], p + '.' + key);
        v.enumeration(b.colorSpace, p + '.colorSpace', ['linear-srgb']);
        v.enumeration(b.origin, p + '.origin', ['known-composite', 'model-estimate', 'manual-approved']);
        resources.assertSameFrame([b.compositeSnapshotId as string, b.alphaSnapshotId as string], p);
        const c = resources.snapshot(b.compositeSnapshotId as string, p);
        if (resources.snapshot(b.alphaSnapshotId as string, p).alphaSemantics !== 'authored')
            v.invalid('BG_MATTE_ALPHA_SEMANTICS', p);
        if (b.coordinateFrameId !== c.coordinateFrameId)
            v.invalid('BG_MATTE_FRAME', p);
        if (b.origin === 'known-composite' && c.rgbSemantics !== 'composited-known-background')
            v.invalid('BG_MATTE_COMPOSITE_PROVENANCE', p);
        validateScopeShape(b.scope, p + '.scope');
        await resources.scope(b.scope, p + '.scope', b.compositeSnapshotId as string);
    }
    unique(bindings.map(b => (b as {
        bindingId: string;
    }).bindingId), '$.matteBindings');
    const recoveries = v.array(repairs.localRecoveries, '$.repairs.localRecoveries');
    for (const [i, value] of recoveries.entries()) {
        const p = `$.repairs.localRecoveries[${i}]`, r = v.object(value, p, ['id', 'undoGroupId', 'restoreStrokeIds', 'enabled', 'scope', 'matteBindingId', 'compositeSnapshotId', 'alphaSnapshotId', 'backgroundRgb', 'colorSpace', 'strengthPct', 'boundaryRadius', 'alphaFloor', 'implementation']);
        for (const key of ['id', 'undoGroupId', 'matteBindingId', 'compositeSnapshotId', 'alphaSnapshotId'])
            id(r[key], p + '.' + key);
        v.bool(r.enabled, p + '.enabled');
        v.rgb(r.backgroundRgb, p + '.backgroundRgb');
        v.enumeration(r.colorSpace, p + '.colorSpace', ['linear-srgb']);
        v.integer(r.strengthPct, p + '.strengthPct', 0, 100);
        v.integer(r.boundaryRadius, p + '.boundaryRadius', 1, 16);
        if (r.alphaFloor !== 26)
            v.invalid('BG_ALPHA_FLOOR_VERSION', p + '.alphaFloor');
        v.enumeration(r.implementation, p + '.implementation', ['restore-unmix-v2']);
        const strokeIds = v.array(r.restoreStrokeIds, p + '.restoreStrokeIds', 1).map((x, n) => id(x, `${p}.restoreStrokeIds[${n}]`));
        unique(strokeIds, p + '.restoreStrokeIds');
        const binding = bindings.find(b => (b as {
            bindingId: string;
        }).bindingId === r.matteBindingId) as BackgroundDocumentV2['matteBindings'][number] | undefined;
        if (!binding)
            v.invalid('BG_MATTE_BINDING_MISSING', p);
        if (binding.compositeSnapshotId !== r.compositeSnapshotId || binding.alphaSnapshotId !== r.alphaSnapshotId || binding.colorSpace !== r.colorSpace)
            v.invalid('BG_LOCAL_RECOVERY_BINDING', p);
        for (const strokeId of strokeIds) {
            const stroke = strokes.find(s => (s as {
                id: string;
            }).id === strokeId) as BackgroundDocumentV2['repairs']['restoreStrokes'][number] | undefined;
            if (!stroke)
                v.invalid('BG_RECOVERY_STROKE_MISSING', p);
            if (stroke.sourceSnapshotId !== r.compositeSnapshotId)
                v.invalid('BG_RECOVERY_MIXED_SOURCES', p);
        }
        validateScopeShape(r.scope, p + '.scope');
        const local = await resources.scope(r.scope, p + '.scope', r.compositeSnapshotId as string), trusted = await resources.scope(binding.scope, p + '.bindingScope', r.compositeSnapshotId as string);
        if (local.coverage.some((value, n) => value > trusted.coverage[n]!))
            v.invalid('BG_RECOVERY_OUTSIDE_MATTE_SCOPE', p);
    }
    unique(recoveries.map(r => (r as {
        id: string;
    }).id), '$.repairs.localRecoveries');
    const recordIds = new Map<string, string>();
    for (const [si, snapshot] of snapshots.entries())
        for (const [ri, value] of snapshot.recoveryRecords.entries()) {
            const p = `$.snapshots[${si}].recoveryRecords[${ri}]`;
            if (!value || typeof value !== 'object')
                v.invalid('BG_RECOVERY_RECORD', p);
            const known = value.method === 'known-background-unmix', r = v.object(value, p, ['recordId', 'operatorVersion', 'scope', 'scopeHash', 'inputSnapshotId', 'outputSnapshotId', 'inputHash', 'outputHash', 'method'], known ? ['backgroundRgb', 'alphaSnapshotId', 'colorSpace'] : []);
            for (const key of ['recordId', 'operatorVersion', 'inputSnapshotId', 'outputSnapshotId'])
                id(r[key], p + '.' + key);
            v.enumeration(r.method, p + '.method', ['known-background-unmix', 'foreground-estimation', 'model-rgba']);
            v.hash(r.scopeHash, p + '.scopeHash');
            v.hash(r.inputHash, p + '.inputHash');
            v.hash(r.outputHash, p + '.outputHash');
            resources.assertSameFrame([snapshot.snapshotId, r.inputSnapshotId as string, r.outputSnapshotId as string], p);
            if (resources.snapshot(r.inputSnapshotId as string).rgba.sha256 !== r.inputHash || resources.snapshot(r.outputSnapshotId as string).rgba.sha256 !== r.outputHash)
                v.invalid('BG_RECOVERY_RECORD_HASH', p);
            validateScopeShape(r.scope, p + '.scope');
            const scope = await resources.scope(r.scope, p + '.scope', snapshot.snapshotId);
            if (await hashBytes(scope.coverage) !== r.scopeHash)
                v.invalid('BG_SCOPE_HASH_MISMATCH', p);
            if (known) {
                v.rgb(r.backgroundRgb, p + '.backgroundRgb');
                id(r.alphaSnapshotId, p + '.alphaSnapshotId');
                v.enumeration(r.colorSpace, p + '.colorSpace', ['linear-srgb', 'srgb-legacy']);
                resources.assertSameFrame([snapshot.snapshotId, r.alphaSnapshotId as string], p);
                if (resources.snapshot(r.alphaSnapshotId as string, p).alphaSemantics !== 'authored')
                    v.invalid('BG_MATTE_ALPHA_SEMANTICS', p);
            }
            const encoded = canonical(value), prior = recordIds.get(value.recordId);
            if (prior && prior !== encoded)
                v.invalid('BG_IMMUTABLE_RECORD_REDEFINED', p);
            recordIds.set(value.recordId, encoded);
        }
    for (const [i, s] of snapshots.entries())
        unique(s.recoveryRecords.map(r => r.recordId), `$.snapshots[${i}].recoveryRecords`);
    if (root.result !== null) {
        const r = v.object(root.result, '$.result', ['rgba', 'width', 'height', 'inputKey', 'generation', 'sourceSnapshotId', 'baseSnapshotId']);
        validateBlobRef(r.rgba, '$.result.rgba');
        if (r.width !== size.width || r.height !== size.height || r.rgba.byteLength !== size.width * size.height * 4)
            v.invalid('BG_RESULT_DIMENSIONS', '$.result');
        v.hash(r.inputKey, '$.result.inputKey');
        v.integer(r.generation, '$.result.generation');
        if (r.sourceSnapshotId !== source.snapshotId || r.baseSnapshotId !== base.snapshotId)
            v.invalid('BG_RESULT_SOURCE', '$.result');
        await resources.blob(r.rgba, '$.result.rgba');
    }
    const view = v.object(root.view, '$.view', ['mode', 'background', 'zoom', 'pan', 'checkPoint']);
    v.enumeration(view.mode, '$.view.mode', ['result', 'original', 'compare', 'alpha']);
    if (Array.isArray(view.background))
        v.rgb(view.background, '$.view.background');
    else
        v.enumeration(view.background, '$.view.background', ['checker', 'black', 'white']);
    v.number(view.zoom, '$.view.zoom', Number.MIN_VALUE, Number.MAX_VALUE);
    const pan = v.object(view.pan, '$.view.pan', ['x', 'y']);
    v.number(pan.x, '$.view.pan.x', -Number.MAX_VALUE, Number.MAX_VALUE);
    v.number(pan.y, '$.view.pan.y', -Number.MAX_VALUE, Number.MAX_VALUE);
    if (view.checkPoint !== null)
        point(view.checkPoint, '$.view.checkPoint', size.width, size.height);
    const ordinaryCoreActive = !professional.active && (cleanup.strength as number) > 0;
    if (ordinaryCoreActive && cleanup.algorithmVersion !== 'background-pipeline-v2')
        unavailable.push('cleanup/' + cleanup.algorithmVersion);
    const effectiveStages = [...(ordinaryCoreActive ? cleanupStages : []), ...enhancementStages];
    for (const [index, s] of effectiveStages.entries()) {
        const known = s.implementation === 'legacy-1' ? s.stage.id !== 'color-adjustments' && s.algorithmVersion === '1.0.0' : s.stage.id === 'color-quantize' ? s.algorithmVersion === 'palette-limit-v2' : s.stage.id === 'color-adjustments' ? s.algorithmVersion === 'color-adjustments-v2' : false;
        if (s.stage.enabled && !known)
            unavailable.push(`stage/${index}/${s.algorithmVersion}`);
    }
    const modelCandidates = [models.foreground, models.preSmoothing, ...(!professional.active || professional.config === null ? [] : ((professional.config as BackgroundDocumentV2['professional']['config'])!.legacyModels))] as (BackgroundDocumentV2['models']['foreground'] | BackgroundDocumentV2['models']['preSmoothing'])[];
    for (const m of modelCandidates) {
        const registration = getCutoutModelRegistration(m.modelId);
        if (m.enabled && (!registration || registration.modelVersion !== m.modelVersion || registration.adapterVersion !== m.adapterVersion))
            unavailable.push('model/' + m.modelId + '/' + m.adapterVersion);
    }
    if (purpose === 'recompute' && unavailable.length)
        v.invalid('BG_IMPLEMENTATION_UNAVAILABLE', '$');
    if (purpose === 'recompute' && professional.active && professional.config !== null)
        requireLegacyReady(professional.config as NonNullable<BackgroundDocumentV2['professional']['config']>);
    if (purpose === 'view' && professional.active && professional.config !== null
        && (professional.config as NonNullable<BackgroundDocumentV2['professional']['config']>).legacyModels.some(model => model.enabled))
        unavailable.push('legacy-model-preparation-required');
    return { document: freeze(copy as BackgroundDocumentV2), resources, unavailableImplementations: unavailable };
}
