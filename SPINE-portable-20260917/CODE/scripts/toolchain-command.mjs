import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildCurrentProductSourceSnapshot, writeProductBuildReceipt } from './role-production-v3/product-source-snapshot.mjs';
import { buildTemplateAssets, createTemplateAssetMiddleware } from './rebuild/build-template-assets.mjs';
import { buildWorkflowBackgroundAssets } from './workflow-background-assets.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(fs.readFileSync(path.join(projectRoot, 'toolchain.lock.json'), 'utf8'));
const resolveLocked = (relative) => {
  if (typeof relative !== 'string' || path.isAbsolute(relative)) throw new Error(`unsafe locked path: ${relative}`);
  const absolute = path.resolve(projectRoot, ...relative.split('/'));
  if (path.relative(projectRoot, absolute).startsWith('..')) throw new Error(`locked path escapes project: ${relative}`);
  return absolute;
};
const npmRoot = resolveLocked(lock.npm.installRoot);
const modulesRoot = path.join(npmRoot, 'node_modules');
const command = process.argv[2];
const commandArguments = process.argv.slice(3);
const localWorkflow = command === 'local-dev' || command === 'local-preview';
if (localWorkflow && commandArguments.length) throw new Error('本地工作流固定使用 http://127.0.0.1:5178/local，不接受主机或端口覆盖参数。');

const importPackageFile = (relative) => import(pathToFileURL(path.join(modulesRoot, ...relative.split('/'))).href);
const dependencyAliases = [
  { find: '@pixi-spine/all-3.8', replacement: path.join(modulesRoot, '@pixi-spine', 'all-3.8') },
  { find: 'pixi.js', replacement: path.join(modulesRoot, 'pixi.js') },
  { find: 'react-dom', replacement: path.join(modulesRoot, 'react-dom') },
  { find: 'react', replacement: path.join(modulesRoot, 'react') },
  { find: 'lucide-react', replacement: path.join(modulesRoot, 'lucide-react') },
  { find: 'crypto-js', replacement: path.join(projectRoot, 'src', 'vendor', 'crypto-js.browser.js') },
  { find: 'dexie', replacement: path.join(modulesRoot, 'dexie') },
  { find: 'fflate', replacement: path.join(modulesRoot, 'fflate', 'esm', 'browser.js') },
];

async function viteConfig(mode, templateAssetRoot = null) {
  const react = (await importPackageFile('@vitejs/plugin-react/dist/index.js')).default;
  const portIndex = commandArguments.indexOf('--port');
  const requestedPort = portIndex >= 0 ? Number(commandArguments[portIndex + 1]) : undefined;
  const hostIndex = commandArguments.indexOf('--host');
  const requestedHost = hostIndex >= 0 ? commandArguments[hostIndex + 1] : undefined;
  return {
    configFile: false,
    root: projectRoot,
    base: '/',
    publicDir: false,
    plugins: [react(), ...(templateAssetRoot ? [{
      name: 'spine-template-assets',
      configureServer(server) {
        const serve = createTemplateAssetMiddleware(templateAssetRoot);
        server.middlewares.use((request, response, next) => { void serve(request, response, next).catch(next); });
      },
    }] : [])],
    resolve: { alias: dependencyAliases },
    build: {
      outDir: path.join(projectRoot, 'dist'),
      emptyOutDir: true,
      chunkSizeWarningLimit: 900,
      rollupOptions: { output: { manualChunks(id) {
        if (!id.includes('node_modules')) return undefined;
        if (id.includes('@pixi-spine') || id.includes(`${path.sep}pixi.js${path.sep}`) || id.includes(`${path.sep}@pixi${path.sep}`)) return 'spine-runtime';
        if (id.includes('react') || id.includes('react-dom')) return 'react-vendor';
        return undefined;
      } } },
    },
    server: { host: requestedHost ?? '127.0.0.1', port: requestedPort ?? 5178, strictPort: localWorkflow || commandArguments.includes('--strictPort') },
    preview: { host: requestedHost ?? '127.0.0.1', port: requestedPort ?? (localWorkflow ? 5178 : 4173), strictPort: localWorkflow || commandArguments.includes('--strictPort') },
    mode,
  };
}

if (command === 'build') {
  process.stderr.write('完整构建已停用：它会清空 dist 里的模板数据，而这个包不再带模板源文件。只重建前端请用 build-frontend。\n'); process.exit(20);
} else if (command === 'build-frontend') {
  // Rebuilds only the app bundle. The portable package ships prebuilt template data in
  // dist/template-assets and dist/workflow-background-assets whose sources were trimmed,
  // so this mode must never empty dist/ or regenerate those folders.
  const productSource = buildCurrentProductSourceSnapshot();
  const distRoot = path.join(projectRoot, 'dist');
  const requiredData = [path.join(distRoot, 'template-assets', 'catalog.json'), path.join(distRoot, 'workflow-background-assets')];
  if (requiredData.some((entry) => !fs.existsSync(entry))) {
    process.stderr.write('dist 模板数据缺失，拒绝构建。\n'); process.exit(19);
  }
  const typeScript = path.join(modulesRoot, 'typescript', 'bin', 'tsc');
  const typeCheck = spawnSync(process.execPath, [typeScript, '-p', path.join(projectRoot, 'tsconfig.toolchain.json')], { cwd: projectRoot, encoding: 'utf8', windowsHide: true });
  if (typeCheck.status !== 0) {
    process.stderr.write(typeCheck.stdout ?? ''); process.stderr.write(typeCheck.stderr ?? ''); process.exit(typeCheck.status ?? 11);
  }
  fs.rmSync(path.join(distRoot, 'assets'), { recursive: true, force: true });
  fs.rmSync(path.join(distRoot, 'index.html'), { force: true });
  const { build } = await importPackageFile('vite/dist/node/index.js');
  const config = await viteConfig('production');
  await build({ ...config, build: { ...config.build, emptyOutDir: false } });
  if (requiredData.some((entry) => !fs.existsSync(entry))) {
    process.stderr.write('构建后 dist 模板数据丢失。\n'); process.exit(19);
  }
  writeProductBuildReceipt(productSource);
} else if (command === 'dev' || command === 'local-dev') {
  const templateAssetRoot = path.join(projectRoot, '.cache', 'template-assets');
  await buildTemplateAssets({ outputRoot: templateAssetRoot });
  buildWorkflowBackgroundAssets(projectRoot);
  const { createServer } = await importPackageFile('vite/dist/node/index.js');
  const server = await createServer(await viteConfig('development', templateAssetRoot));
  await server.listen();
  server.printUrls();
  if (localWorkflow) process.stdout.write('本地工作流：http://127.0.0.1:5178/local\n');
} else if (command === 'preview' || command === 'local-preview') {
  const { preview } = await importPackageFile('vite/dist/node/index.js');
  const server = await preview(await viteConfig('production'));
  server.printUrls();
  if (localWorkflow) process.stdout.write('本地工作流：http://127.0.0.1:5178/local\n');
} else {
  throw new Error(`unknown private toolchain command: ${command}`);
}
