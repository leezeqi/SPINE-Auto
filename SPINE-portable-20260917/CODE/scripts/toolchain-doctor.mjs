import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ToolchainValidationError, validateInstalledToolchain } from './toolchain-validation.mjs';

const rootArgument = process.argv.find((value) => value.startsWith('--root='));
const projectRoot = rootArgument
  ? path.resolve(rootArgument.slice('--root='.length))
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = process.argv.includes('--json');

try {
  const report = await validateInstalledToolchain(projectRoot);
  process.stdout.write(json ? `${JSON.stringify(report, null, 2)}\n` : `Toolchain OK: Node ${report.versions.node}, Python ${report.versions.python}\n`);
} catch (error) {
  const exitCode = error instanceof ToolchainValidationError ? error.exitCode : 11;
  const failure = { schemaVersion: 'toolchain-doctor-report-1', ok: false, error: { code: error.code ?? 'UNEXPECTED_DOCTOR_FAILURE', message: error.message }, exitCode };
  process.stderr.write(json ? `${JSON.stringify(failure, null, 2)}\n` : `${failure.error.code}: ${failure.error.message}\n`);
  process.exit(exitCode);
}
