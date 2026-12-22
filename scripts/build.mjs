import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
await rm('dist', { recursive: true, force: true });
await mkdir('dist/ui/fonts', { recursive: true });
const shared = { bundle: true, sourcemap: true, logLevel: 'warning' };
await Promise.all([
  build({ ...shared, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js', platform: 'node', format: 'esm', packages: 'external' }),
  build({ ...shared, entryPoints: ['src/preload/page.ts', 'src/preload/ui.ts', 'src/preload/extension.ts', 'src/preload/userscripts.ts'], outdir: 'dist/preload', platform: 'browser', format: 'cjs', external: ['electron'], outExtension: { '.js': '.cjs' } }),
  build({ ...shared, entryPoints: ['src/ui/ui.ts'], outfile: 'dist/ui/ui.js', platform: 'browser', format: 'esm' }),
  cp('src/ui/index.html', 'dist/ui/index.html'),
  cp('src/ui/style.css', 'dist/ui/style.css'),
  cp('node_modules/@fontsource-variable/overpass/files/overpass-latin-wght-normal.woff2', 'dist/ui/fonts/overpass.woff2'),
  cp('node_modules/@fontsource-variable/overpass-mono/files/overpass-mono-latin-wght-normal.woff2', 'dist/ui/fonts/overpass-mono.woff2'),
]);
