import * as esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const sharedOptions = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
  alias: {
    '@shared': path.resolve(rootDir, 'src/shared'),
  },
};

export async function buildElectron() {
  await Promise.all([
    esbuild.build({
      ...sharedOptions,
      entryPoints: [path.resolve(rootDir, 'src/main/index.ts')],
      outfile: path.resolve(rootDir, 'dist-electron/main.cjs'),
    }),
    esbuild.build({
      ...sharedOptions,
      entryPoints: [path.resolve(rootDir, 'src/preload/index.ts')],
      outfile: path.resolve(rootDir, 'dist-electron/preload.cjs'),
    }),
  ]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildElectron().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
