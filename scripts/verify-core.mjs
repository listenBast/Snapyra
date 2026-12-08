import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// Bundle shared TS modules into temp CJS to run real assertions
async function importTs(relPath) {
  const result = await esbuild.build({
    entryPoints: [path.resolve(rootDir, relPath)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
  });
  const code = result.outputFiles[0].text;
  const mod = { exports: {} };
  const fn = new Function('module', 'exports', 'require', code);
  fn(mod, mod.exports, () => ({}));
  return mod.exports;
}

const colorMod = await importTs('src/shared/color.ts');
const annMod = await importTs('src/shared/annotations.ts');

// 1. Color engine assertions
const parsedHex = colorMod.parseColorString('#3b82f6');
assert.equal(parsedHex.hex, '#3B82F6');
assert.equal(parsedHex.rgb, 'rgb(59, 130, 246)');
assert.equal(colorMod.parseColorString('#fff').hex, '#FFFFFF');
assert.equal(colorMod.parseColorString('rgb(255, 0, 128)').hex, '#FF0080');
assert.equal(colorMod.parseColorString('not a color'), null);
assert.equal(colorMod.isLightColor(255, 255, 255), true);
assert.equal(colorMod.isLightColor(15, 23, 42), false);

// 2. Vector annotation hit-testing & translation assertions
const sampleAnns = [
  {
    id: 'r1',
    type: 'rect',
    x: 20,
    y: 20,
    width: 100,
    height: 60,
    color: '#EF4444',
    strokeWidth: 4,
    opacity: 1,
    filled: false,
  },
  {
    id: 'a1',
    type: 'arrow',
    x1: 200,
    y1: 100,
    x2: 300,
    y2: 100,
    color: '#3B82F6',
    strokeWidth: 4,
    opacity: 1,
  },
  {
    id: 's1',
    type: 'step',
    x: 400,
    y: 200,
    stepNumber: 1,
    radius: 15,
    color: '#22C55E',
    strokeWidth: 4,
    opacity: 1,
  },
  {
    id: 't1',
    type: 'text',
    x: 50,
    y: 300,
    text: 'Snapyra Test',
    fontSize: 18,
    color: '#FFFFFF',
    strokeWidth: 2,
    opacity: 1,
    background: true,
  },
];

assert.equal(annMod.hitTestAnnotation(sampleAnns, 20, 40)?.id, 'r1'); // border hit
assert.equal(annMod.hitTestAnnotation(sampleAnns, 70, 50), null); // hollow rect interior miss
assert.equal(annMod.hitTestAnnotation(sampleAnns, 250, 102)?.id, 'a1'); // arrow shaft hit
assert.equal(annMod.hitTestAnnotation(sampleAnns, 404, 198)?.id, 's1'); // step badge hit
assert.equal(annMod.hitTestAnnotation(sampleAnns, 80, 310)?.id, 't1'); // text hit

const movedArrow = annMod.translateAnnotation(sampleAnns[1], 15, -10);
assert.equal(movedArrow.x1, 215);
assert.equal(movedArrow.y1, 90);
assert.equal(movedArrow.x2, 315);
assert.equal(movedArrow.y2, 90);

// 3. Cross-platform icons & Windows packaging assets assertions
const icoBuf = fs.readFileSync(path.resolve(rootDir, 'build/icon.ico'));
assert.equal(icoBuf.readUInt16LE(0), 0); // ICO reserved
assert.equal(icoBuf.readUInt16LE(2), 1); // ICO type
assert.ok(icoBuf.readUInt16LE(4) >= 4, 'ICO should contain multiple resolutions');

assert.ok(fs.existsSync(path.resolve(rootDir, 'build/icon.icns')), 'macOS icon.icns missing');
assert.ok(fs.existsSync(path.resolve(rootDir, 'build/icon.png')), 'icon.png missing');
assert.ok(fs.existsSync(path.resolve(rootDir, 'build/trayTemplate.png')), 'trayTemplate.png missing');
assert.ok(fs.existsSync(path.resolve(rootDir, 'dist/index.html')), 'Renderer dist missing');
assert.ok(fs.existsSync(path.resolve(rootDir, 'src-tauri/tauri.conf.json')), 'Tauri config missing');
assert.ok(fs.existsSync(path.resolve(rootDir, 'src-tauri/icons/icon.icns')), 'Tauri macOS icon missing');
assert.ok(fs.existsSync(path.resolve(rootDir, 'assets/brand/snapyra-icon.svg')), 'Master SVG icon missing');
assert.ok(fs.existsSync(path.resolve(rootDir, 'assets/brand/snapyra-mark.svg')), 'Master SVG mark missing');
assert.ok(fs.existsSync(path.resolve(rootDir, 'src-tauri/icons/icon.ico')), 'Tauri Windows icon missing');

console.log('✅ All Snapyra core verification assertions passed!');
