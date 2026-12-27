import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';

/** What the PDF reader needs for the compression used in scanned maps, and for printed colours. */
const PDF = 'node_modules/pdfjs-dist/';
const PDF_FILES = ['wasm/openjpeg.wasm', 'wasm/jbig2.wasm', 'wasm/qcms_bg.wasm', 'wasm/LICENSE_OPENJPEG', 'wasm/LICENSE_JBIG2', 'wasm/LICENSE_QCMS', 'iccs/CGATS001Compat-v2-micro.icc', 'iccs/LICENSE'];

/** Writes the service worker with the list of every file the app consists of. */
const offline = (): Plugin => ({
  name: 'offline',
  apply: 'build',
  generateBundle(_, bundle) {
    for (const f of PDF_FILES) this.emitFile({ type: 'asset', fileName: `pdf/${f}`, source: readFileSync(PDF + f) });
    const files = ['./', ...readdirSync('public').map((f) => `./${f}`), ...Object.keys(bundle).filter((f) => f !== 'index.html' && !f.startsWith('pdf/')).map((f) => `./${f}`), ...PDF_FILES.filter((f) => !f.includes('LICENSE')).map((f) => `./pdf/${f}`)];
    const version = createHash('sha256').update(files.join());
    for (const f of readdirSync('public')) version.update(readFileSync(`public/${f}`));
    version.update(readFileSync('index.html')).update(readFileSync('src/sw.js'));
    const source = readFileSync('src/sw.js', 'utf8')
      .replace('self.__FILES__', JSON.stringify(files))
      .replace('self.__VERSION__', JSON.stringify(version.digest('hex').slice(0, 12)));
    this.emitFile({ type: 'asset', fileName: 'sw.js', source });
  },
});

export default defineConfig({
  // Relative paths, so the same build works on any GitHub Pages address.
  base: './',
  plugins: [react(), offline()],
  worker: { format: 'es' },
  test: { include: ['tests/**/*.test.ts'] },
});
