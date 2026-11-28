import { createRequire } from 'node:module';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const require = createRequire(import.meta.url);
const { buildContentSecurityPolicy } = require('./electron/security.cjs');

function injectProductionCspPlugin() {
  return {
    name: 'inject-production-csp',
    apply: 'build',
    transformIndexHtml(html) {
      const csp = buildContentSecurityPolicy({ isDev: false, forMeta: true });
      const metaTag = `    <meta http-equiv="Content-Security-Policy" content="${csp}" />\n`;
      return html.replace('<meta name="viewport"', `${metaTag}    <meta name="viewport"`);
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), injectProductionCspPlugin()],
  base: './', // Relative paths for Electron file:// loading
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Ensure all npm packages are bundled into the output
    // (Electron renderer loads from file://, not a node_modules-aware server)
    commonjsOptions: {
      include: [/node_modules/],
    },
  },
  // Don't externalize anything — bundle everything for Electron
  resolve: {
    alias: {},
  },
});
