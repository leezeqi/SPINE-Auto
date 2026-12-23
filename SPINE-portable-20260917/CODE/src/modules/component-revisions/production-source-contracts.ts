import { enumeration, exactKeys, hash, record, schema, text } from '../contracts/validation.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import { parseComponentRequirementInputPins, type ComponentRequirementInputPins } from './requirement-selection-contracts.ts';

export type ProducedComponentSource = {
  schemaVersion: 'produced-component-source-1'; revision: string;
  draftId: string; componentId: string; pixelOwnerId: string;
  planRevision: string; publishTaskId: string; imageTaskId: string;
  inputPins: ComponentRequirementInputPins;
  framePresetId: string; frameColorSha256: string;
  imageRequestRevision: string; imageResultRevision: string; productionImageRevision: string;
  normalizedImageRevision: string; normalizedArtifactSha256: string;
  foregroundMaskRevision: string; detectionRevision: string; registrationRevision: string | null;
  componentMaskRevision: string; componentMaskSha256: string; cropRevision: string; publishedRevision: string;
  sourceKind: 'frame-full'; imageSource: 'provider' | 'offline-test-adapter' | 'local-import';
  maskCoordinateSpace: 'normalized-image-pixel'; cropCoordinateSpace: string;
  styleLockStatus: 'missing' | 'baseline-missing' | 'configured';
};

const HASH_FIELDS = ['planRevision', 'frameColorSha256', 'imageRequestRevision', 'imageResultRevision', 'productionImageRevision', 'normalizedImageRevision', 'normalizedArtifactSha256', 'foregroundMaskRevision', 'detectionRevision', 'componentMaskRevision', 'componentMaskSha256', 'cropRevision', 'publishedRevision'] as const;
const TEXT_FIELDS = ['draftId', 'componentId', 'pixelOwnerId', 'publishTaskId', 'imageTaskId', 'framePresetId', 'cropCoordinateSpace'] as const;

export function parseProducedComponentSource(value: unknown, path = '$'): ProducedComponentSource {
  const source = record(value, path);
  schema(source, 'produced-component-source-1', path);
  exactKeys(source, ['schemaVersion', 'revision', ...HASH_FIELDS, ...TEXT_FIELDS, 'inputPins', 'registrationRevision', 'sourceKind', 'imageSource', 'maskCoordinateSpace', 'styleLockStatus'], path);
  const fields = Object.fromEntries([...HASH_FIELDS.map((key) => [key, hash(source[key], `${path}.${key}`)]), ...TEXT_FIELDS.map((key) => [key, text(source[key], `${path}.${key}`)])]) as Pick<ProducedComponentSource, typeof HASH_FIELDS[number] | typeof TEXT_FIELDS[number]>;
  const parsed: ProducedComponentSource = {
    schemaVersion: 'produced-component-source-1', revision: hash(source.revision, `${path}.revision`), ...fields,
    inputPins: parseComponentRequirementInputPins(source.inputPins, `${path}.inputPins`),
    registrationRevision: source.registrationRevision === null ? null : hash(source.registrationRevision, `${path}.registrationRevision`),
    sourceKind: enumeration(source.sourceKind, ['frame-full'] as const, `${path}.sourceKind`),
    imageSource: enumeration(source.imageSource, ['provider', 'offline-test-adapter', 'local-import'] as const, `${path}.imageSource`),
    maskCoordinateSpace: enumeration(source.maskCoordinateSpace, ['normalized-image-pixel'] as const, `${path}.maskCoordinateSpace`),
    styleLockStatus: enumeration(source.styleLockStatus, ['missing', 'baseline-missing', 'configured'] as const, `${path}.styleLockStatus`),
  };
  const { revision, ...core } = parsed;
  if (!parsed.inputPins.frameCaptureRevision || revision !== workspaceHash(core)) throw new Error('COMPONENT_PRODUCTION_SOURCE_INVALID');
  return parsed;
}
