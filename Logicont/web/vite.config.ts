import postcss, {type Root} from 'postcss';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {defineConfig} from 'vite';

const rootDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({command}) => {
  return {
    build: { target: 'chrome83', cssTarget: 'chrome83', cssMinify: 'lightningcss' },
    base: command === 'build' ? './' : '/',
    // WebView before Chromium 99 ignores entire @layer blocks.
    // Keep native layers intact and add a fallback only for older engines.
    css: { postcss: { plugins: [{
      postcssPlugin: 'android-webview-layer-fallback',
      OnceExit(root: Root) {
        const fallback = postcss.atRule({name: 'supports', params: 'not (color: revert-layer)'});
        root.walkAtRules('layer', layer => {
          for (const node of layer.nodes ?? []) fallback.append(node.clone());
        });
        fallback.walkDecls(/^(padding|margin)-(inline|block)$/, decl => {
          const [prop, axis] = decl.prop.split('-');
          for (const side of axis === 'inline' ? ['left', 'right'] : ['top', 'bottom']) {
            decl.cloneBefore({prop: prop + '-' + side});
          }
        });
        if (fallback.nodes?.length) root.append(fallback);
      },
    }] } },
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, 'dist');
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
