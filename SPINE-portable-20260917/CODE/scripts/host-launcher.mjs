import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const values = new Map(process.argv.slice(2).map((argument) => {
  const separator = argument.indexOf('=');
  if (separator < 1) throw new Error('launcher arguments must use --name=value');
  return [argument.slice(0, separator), argument.slice(separator + 1)];
}));
const port = Number(values.get('--port'));
const stdoutPath = path.resolve(values.get('--stdout') ?? '');
const stderrPath = path.resolve(values.get('--stderr') ?? '');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid detached host port');
if (!process.env.COMPONENT_WORKSPACE_BOOTSTRAP_TOKEN) throw new Error('detached launcher has no bootstrap token');
for (const logPath of [stdoutPath, stderrPath]) {
  const relative = path.relative(path.resolve(projectRoot, '..', 'outputs'), logPath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('detached host log path must stay under outputs');
}

const output = fs.openSync(stdoutPath, 'a');
const error = fs.openSync(stderrPath, 'a');
const child = spawn(process.execPath, [path.join(projectRoot, 'scripts', 'component-workspace-host.mjs')], {
  cwd: projectRoot,
  env: { ...process.env, COMPONENT_WORKSPACE_PORT: String(port) },
  detached: true,
  windowsHide: true,
  stdio: ['ignore', output, error],
});
fs.closeSync(output);
fs.closeSync(error);
delete process.env.COMPONENT_WORKSPACE_BOOTSTRAP_TOKEN;
child.unref();
process.stdout.write(`${JSON.stringify({ processId: child.pid })}\n`);
