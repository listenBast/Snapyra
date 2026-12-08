import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

// Runtime uses Preact (≈4x smaller than React 19, API-compatible via preact/compat) to cut
// JS parse time and per-WebView heap. Source code and types still use the React API.
const preactCompat = path.resolve(__dirname, 'node_modules/preact/compat');

export default defineConfig({
  root: path.resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [tailwindcss()],
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  resolve: {
    alias: [
      { find: '@shared', replacement: path.resolve(__dirname, 'src/shared') },
      { find: '@renderer', replacement: path.resolve(__dirname, 'src/renderer') },
      { find: /^react-dom\/client$/, replacement: `${preactCompat}/client` },
      { find: /^react-dom$/, replacement: preactCompat },
      { find: /^react\/jsx-runtime$/, replacement: path.resolve(__dirname, 'node_modules/preact/jsx-runtime') },
      { find: /^react$/, replacement: preactCompat },
    ],
  },
  build: {
    outDir: path.resolve(__dirname, 'dist'),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
