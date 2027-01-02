import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root,
  base: './',
  publicDir: false,
  build: {
    outDir: resolve(root, 'dist-ios-client'),
    rollupOptions: { input: resolve(root, 'client.html') }
  },
  plugins: [{
    name: 'ios-client-entry',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const modules = Object.values(bundle)
          .filter(item => item.type === 'chunk')
          .flatMap(item => Object.keys(item.modules))
          .map(id => id.replaceAll('\\\\', '/'));
        if (!modules.some(id => id.endsWith('/src/client.js')) ||
            modules.some(id => id.endsWith('/src/main.js'))) {
          throw new Error('La build iOS deve contenere il Client e nessun modulo ADMIN.');
        }
        const html = bundle['client.html'];
        if (!html || html.type !== 'asset') {
          throw new Error('Pagina client.html non generata.');
        }
        // Keep the QR's /client.html deep link and also publish the same Client at /.
        bundle['index.html'] = { ...html, fileName: 'index.html' };
      }
    }
  }]
});
