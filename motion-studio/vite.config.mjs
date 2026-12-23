import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Read-only reuse of packages already installed in the sibling portable toolchain.
const nm = path.resolve(__dirname, '..', 'SPINE-portable-20260917', 'CODE', '.toolchain', 'npm-workspace', 'node_modules');
const require = createRequire(import.meta.url);
const reactPlugin = require(path.join(nm, '@vitejs', 'plugin-react', 'dist', 'index.cjs')).default
  ?? require(path.join(nm, '@vitejs', 'plugin-react')).default;

export default {
  root: __dirname,
  cacheDir: path.join(__dirname, '.vite-cache'),
  plugins: [reactPlugin()],
  resolve: {
    alias: {
      react: path.join(nm, 'react'),
      'react-dom': path.join(nm, 'react-dom'),
      'react-dom/client': path.join(nm, 'react-dom', 'client.js'),
      'pixi.js': path.join(nm, 'pixi.js'),
      '@pixi-spine/all-3.8': path.join(nm, '@pixi-spine', 'all-3.8'),
      'lucide-react': path.join(nm, 'lucide-react'),
      fflate: path.join(nm, 'fflate'),
    },
    dedupe: ['react', 'react-dom', 'pixi.js'],
  },
  build: {
    outDir: path.join(__dirname, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
  },
  server: {
    host: '127.0.0.1',
    port: 5180,
  },
};
