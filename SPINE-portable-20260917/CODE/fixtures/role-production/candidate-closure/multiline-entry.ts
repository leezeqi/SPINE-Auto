import type {
  ClosureType,
} from './types';
import {
  runAlgorithm,
} from './algorithm';

export async function loadFixture(value: ClosureType) {
  const dynamicModule = await import(
    './dynamic'
  );
  const worker = new Worker(new URL('./worker.ts', import.meta.url));
  const wasmUrl = new URL('./mask.wasm', import.meta.url);
  return { value, dynamicModule, worker, wasmUrl, result: runAlgorithm(value) };
}
