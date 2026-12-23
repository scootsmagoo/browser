import { build } from 'esbuild';
import { cp, mkdir, readdir, rm } from 'node:fs/promises';
await rm('dist', { recursive: true, force: true });
await mkdir('dist/ui/fonts', { recursive: true }); await mkdir('dist/guard');
const shared = { bundle: true, sourcemap: true, logLevel: 'warning' };
await Promise.all([
  build({ ...shared, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js', platform: 'node', format: 'esm', packages: 'external' }),
  build({ ...shared, entryPoints: ['src/preload/page.ts', 'src/preload/ui.ts', 'src/preload/list.ts', 'src/preload/extension.ts', 'src/preload/userscripts.ts', 'src/preload/guard.ts'], outdir: 'dist/preload', platform: 'browser', format: 'cjs', external: ['electron'], outExtension: { '.js': '.cjs' } }),
  build({ ...shared, entryPoints: ['src/ui/ui.ts', 'src/ui/list.ts'], outdir: 'dist/ui', platform: 'browser', format: 'esm' }),
  build({ ...shared, entryPoints: ['src/guard/guard.ts'], outfile: 'dist/guard/guard.js', platform: 'browser', format: 'iife' }),
  cp('src/guard/manifest.json', 'dist/guard/manifest.json'),
  build({ ...shared, entryPoints: ['src/engine/engine.ts'], outfile: 'dist/engine.js', platform: 'browser', format: 'iife', sourcemap: false }),
  cp('src/ui/index.html', 'dist/ui/index.html'),
  ...(await readdir('src/ui')).filter(f => f.endsWith('.css')).map(f => cp(`src/ui/${f}`, `dist/ui/${f}`)),
  cp('src/ui/list.html', 'dist/ui/list.html'),
  cp('node_modules/@fontsource-variable/overpass/files/overpass-latin-wght-normal.woff2', 'dist/ui/fonts/overpass.woff2'),
  cp('node_modules/@fontsource-variable/overpass-mono/files/overpass-mono-latin-wght-normal.woff2', 'dist/ui/fonts/overpass-mono.woff2'),
]);
