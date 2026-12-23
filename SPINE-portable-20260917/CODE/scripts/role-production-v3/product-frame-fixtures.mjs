import fs from 'node:fs';
import { hashBytes } from '../../src/modules/workspace-kernel/contracts.ts';
import { decodeStrictRgbaPng } from '../../src/modules/image-processing/pngCodec.ts';

const root = new URL('./fixtures/reskin/', import.meta.url);
export function readProductFrameFixtures() {
  const manifest = JSON.parse(fs.readFileSync(new URL('product-frames.json', root), 'utf8'));
  if (manifest.schemaVersion !== 's7-product-frame-fixtures-1' || manifest.frames.length !== 16
    || manifest.minimumVisibleIoU !== 0.9 || manifest.provenance.expectedMasksAuthoredBeforeEvaluation !== true
    || new Set(manifest.frames.map((entry) => entry.referenceSha256)).size !== 16) throw new Error('PRODUCT_FRAME_FIXTURE_MANIFEST_INVALID');
  const inputs = manifest.frames.flatMap((entry) => [entry.referenceSha256, ...(entry.characterReferenceSha256 ? [entry.characterReferenceSha256] : [])]);
  if (inputs.some((sha) => !/^sha256-[0-9a-f]{64}$/u.test(sha)) || new Set(inputs).size !== inputs.length) throw new Error('PRODUCT_FRAME_FIXTURE_INPUT_INVALID');
  return manifest;
}
export function readProductFrameFixtureAsset(ref) {
  if (!ref || !/^product-frames\/\d{2}\/(?:target|expected-mask)\.png$/u.test(ref.relativePath)) throw new Error('PRODUCT_FRAME_FIXTURE_PATH_INVALID');
  const bytes = fs.readFileSync(new URL(ref.relativePath, root));
  if (bytes.length !== ref.byteLength || hashBytes(bytes) !== ref.sha256) throw new Error('PRODUCT_FRAME_FIXTURE_HASH_MISMATCH');
  return bytes;
}
export function readAuthoredOfflineFrame(sourceBytes) {
  const sourceSha256 = hashBytes(sourceBytes);
  // Exact registered inputs only. Character-only runtime captures can share a
  // canned offline response; this is not a new model/segmentation quality case.
  const frame = readProductFrameFixtures().frames.find((entry) => entry.referenceSha256 === sourceSha256 || entry.characterReferenceSha256 === sourceSha256);
  return frame ? readProductFrameFixtureAsset(frame.target) : null;
}

export function validateAuthoredFrameMask(frame, actualBytes, generatedBytes) {
  if (hashBytes(generatedBytes) !== frame.target.sha256) fail('PRODUCT_E2E_AUTHORED_FRAME_MISSING');
  const decode = (bytes) => decodeStrictRgbaPng(bytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  const expected = decode(readProductFrameFixtureAsset(frame.expectedMask)), actual = decode(actualBytes);
  if (expected.width !== actual.width || expected.height !== actual.height) fail('PRODUCT_E2E_MASK_GEOMETRY_MISMATCH');
  let intersection = 0, union = 0, expectedPixels = 0;
  for (let offset = 3; offset < expected.rgba.length; offset += 4) {
    const wanted = expected.rgba[offset] > 0, found = actual.rgba[offset] > 0;
    if (wanted) expectedPixels++;
    if (wanted && found) intersection++;
    if (wanted || found) union++;
  }
  const iou = union ? intersection / union : 0;
  if (!union || expectedPixels !== frame.expectedPixelCount || iou < 0.9) fail('PRODUCT_E2E_MASK_EXPECTATION_FAILED');
  return { iou, expectedPixels };
}
function fail(code) { throw Object.assign(new Error(code), { code }); }
