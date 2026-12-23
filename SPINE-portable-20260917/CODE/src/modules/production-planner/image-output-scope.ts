import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { enumeration, exactKeys, hash, record, text } from '../contracts/validation.ts';

export type ImageOutputScope =
  | { kind: 'full-character-frame' }
  | { kind: 'full-weapon'; weaponId: string; referenceArtifact: ArtifactPointer; referenceRevision: string; userActionId: string };

// A weapon scope is explicit input, never inferred from a character frame or a
// weapon-shaped detection candidate. Actual image production is a later owner.
export function parseImageOutputScope(value: unknown, path = '$'): ImageOutputScope {
  const source = record(value, path);
  const kind = enumeration(source.kind, ['full-character-frame', 'full-weapon'] as const, `${path}.kind`);
  if (kind === 'full-character-frame') { exactKeys(source, ['kind'], path); return { kind }; }
  exactKeys(source, ['kind', 'weaponId', 'referenceArtifact', 'referenceRevision', 'userActionId'], path);
  const referenceArtifact = parseArtifactPointer(source.referenceArtifact, `${path}.referenceArtifact`);
  if (referenceArtifact.artifactRef !== `cas:${referenceArtifact.sha256}` || !['image/png', 'image/jpeg', 'image/webp'].includes(referenceArtifact.mediaType)) throw Object.assign(new Error('PLAN_WEAPON_REFERENCE_INVALID'), { code: 'PLAN_WEAPON_REFERENCE_INVALID' });
  return { kind, weaponId: text(source.weaponId, `${path}.weaponId`), referenceArtifact, referenceRevision: hash(source.referenceRevision, `${path}.referenceRevision`), userActionId: text(source.userActionId, `${path}.userActionId`) };
}
