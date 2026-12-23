// Node 24 bridge for the bundled offline `isnet-general-quant8.onnx` model via `onnxruntime-web`.
// Used by Node verification suites (`reskin-matting-smoke.mjs`, `reskin-dual-domain-smoke.mjs`)
// to exercise real ONNX neural network inference identically to the browser runtime.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ISNET_INPUT_SIZE,
  prepareIsnetInputTensor,
  upsampleProbabilityMap,
} from '../../src/modules/reskin/core/neuralMatting.ts';

let cachedSessionPromise = null;
let queue = Promise.resolve();

export async function getNodeIsnetSession(codeRoot) {
  if (!cachedSessionPromise) {
    cachedSessionPromise = (async () => {
      const req = createRequire(path.resolve(codeRoot, '.toolchain', 'npm-workspace', 'package.json'));
      const ort = req('onnxruntime-web');
      const runtimeDir = path.resolve(codeRoot, 'dist', 'workflow-background-assets', 'runtime');
      const modelPath = path.resolve(codeRoot, 'dist', 'workflow-background-assets', 'models', 'isnet-general-quant8.onnx');

      ort.env.wasm.wasmPaths = {
        mjs: pathToFileURL(path.join(runtimeDir, 'ort-wasm-simd-threaded.mjs')).href,
        wasm: path.join(runtimeDir, 'ort-wasm-simd-threaded.wasm'),
      };
      ort.env.wasm.wasmBinary = fs.readFileSync(path.join(runtimeDir, 'ort-wasm-simd-threaded.wasm'));
      ort.env.wasm.simd = true;
      // Use multi-threading only when Node wasn't invoked with `--input-type` in execArgv (which worker_threads rejects).
      const canSpawnThreads = !process.execArgv.some((arg) => arg.startsWith('--input-type') || arg === '-e' || arg === '--eval');
      ort.env.wasm.numThreads = canSpawnThreads ? Math.max(1, Math.min(4, os.cpus().length)) : 1;

      const modelBytes = fs.readFileSync(modelPath);
      const session = await ort.InferenceSession.create(modelBytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      return { ort, session };
    })();
  }
  return cachedSessionPromise;
}

export function createNodeOnnxProbabilityPredictor(codeRoot) {
  return async (image) => {
    const { ort, session } = await getNodeIsnetSession(codeRoot);
    const inputData = prepareIsnetInputTensor(image, ISNET_INPUT_SIZE);
    const tensor = new ort.Tensor('float32', inputData, [1, 3, ISNET_INPUT_SIZE, ISNET_INPUT_SIZE]);
    const inName = session.inputNames[0] ?? 'input';
    const outName = session.outputNames[0] ?? 'output';
    const run = queue.then(
      () => session.run({ [inName]: tensor }),
      () => session.run({ [inName]: tensor }),
    );
    queue = run.then(() => undefined, () => undefined);
    const outputs = await run;
    const raw = outputs[outName].data;
    const probability = upsampleProbabilityMap(raw, ISNET_INPUT_SIZE, ISNET_INPUT_SIZE, image.width, image.height);
    return { probability, backend: 'injected-onnx' };
  };
}
