// Makes Kudzu an app of its own in out/: the folder it runs from, and a .deb with that folder in it.
// `npm run package` for both, `npm run package -- --folder` for the folder alone.
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

if (process.platform !== 'linux') { console.error('This makes a package for Linux only.'); process.exit(1); }
process.chdir(resolve(import.meta.dirname, '..'));
const pkg = JSON.parse(readFileSync('package.json', 'utf8')), electron = 'node_modules/electron/dist', out = 'out', app = join(out, 'Kudzu'), res = join(app, 'resources');
const stamp = Math.floor(Date.now() / 1000), arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
rmSync(out, { recursive: true, force: true });
mkdirSync(res, { recursive: true });
for (const f of readdirSync(electron)) if (f !== 'resources' && f !== 'version') cpSync(join(electron, f), join(app, f === 'electron' ? 'kudzu' : f), { recursive: true });
cpSync('assets/kudzu.svg', join(res, 'kudzu.svg'));

// What is in the app: what was built, the packages it asks for as it runs, and what those ask for ------------------------
const files = new Map(), walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
const { scripts, devDependencies, private: _, ...about } = pkg;
files.set('package.json', Buffer.from(JSON.stringify(about)));
for (const f of [...walk('dist'), 'bin/kudzu.mjs', 'assets/kudzu.svg']) if (!f.endsWith('.map')) files.set(f, readFileSync(f));
const wanted = [...readFileSync('dist/main.js', 'utf8').matchAll(/^import .*? from "([^"]+)";$/gm)].map(m => m[1]).filter(n => n !== 'electron' && !n.startsWith('node:')).map(n => n.split('/').slice(0, n[0] === '@' ? 2 : 1).join('/'));
for (const seen = new Set(); wanted.length;) {
  const name = wanted.pop(), dir = join('node_modules', name);
  if (seen.has(name)) continue;
  seen.add(name);
  wanted.push(...Object.keys(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dependencies ?? {}));
  for (const f of walk(dir)) if (/\.([cm]?js|json)$|licen[cs]e/i.test(f) && !/\.min\.js$/.test(f)) files.set(f, readFileSync(f));
}
/** An asar: a table of names, sizes and places, and then the files one after the other. Chromium itself loads the guard's folder, and cannot look inside. */
const beside = f => f.startsWith('dist/guard/');
const table = { files: {} }, parts = [];
let at = 0;
for (const [name, data] of [...files].sort(([a], [b]) => a < b ? -1 : 1)) {
  const way = name.split('/'), last = way.pop();
  let dir = table;
  for (const d of way) dir = dir.files[d] ??= { files: {} };
  if (beside(name)) { dir.files[last] = { size: data.length, unpacked: true }; mkdirSync(dirname(join(res, 'app.asar.unpacked', name)), { recursive: true }); writeFileSync(join(res, 'app.asar.unpacked', name), data); continue; }
  dir.files[last] = { size: data.length, offset: String(at) }; at += data.length; parts.push(data);
}
const head = Buffer.from(JSON.stringify(table)), long = Math.ceil(head.length / 4) * 4, sizes = Buffer.alloc(16);
[4, long + 8, long + 4, head.length].forEach((n, i) => sizes.writeUInt32LE(n, i * 4));
writeFileSync(join(res, 'app.asar'), Buffer.concat([sizes, head, Buffer.alloc(long - head.length), ...parts]));

// What Electron can do and Kudzu does not need is switched off in the program itself ---------------------------------------
const FUSES = [
  ['running as Node, with ELECTRON_RUN_AS_NODE', 0], ['encrypted cookies: a copy started with npm start could no longer read them', 0], ['NODE_OPTIONS', 0], ['--inspect', process.argv.includes('--inspectable') ? 1 : 0],
  ['checking the asar: not on Linux', 0], ['only the app in app.asar', 1], ['a snapshot of its own for the main process', 0], ['file: addresses that reach into the asar, where the interface is', 1],
];
const program = readFileSync(join(app, 'kudzu')), mark = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'), fuse = program.indexOf(mark) + mark.length;
if (fuse < mark.length || program.indexOf(mark, fuse) >= 0 || program[fuse] !== 1 || program[fuse + 1] < FUSES.length) throw new Error('This Electron keeps its fuses somewhere else.');
FUSES.forEach(([, on], i) => { program[fuse + 2 + i] = 0x30 + on; });
writeFileSync(join(app, 'kudzu'), program);
if (process.argv.includes('--folder')) { console.log(`Kudzu ${pkg.version} is in ${app}`); process.exit(0); }

// The package ----------------------------------------------------------------------------------------------------------------
const root = join(out, 'deb'), put = (path, text, mode = 0o644) => { const f = join(root, path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); chmodSync(f, mode); };
mkdirSync(join(root, 'opt'), { recursive: true });
cpSync(app, join(root, 'opt/Kudzu'), { recursive: true });
mkdirSync(join(root, 'usr/bin'), { recursive: true }); symlinkSync('/opt/Kudzu/kudzu', join(root, 'usr/bin/kudzu'));
put('usr/share/icons/hicolor/scalable/apps/kudzu.svg', readFileSync('assets/kudzu.svg'));
put('usr/share/applications/kudzu.desktop', `[Desktop Entry]
Type=Application
Name=Kudzu
GenericName=Web Browser
Comment=A browser that remembers for you, not for the sites
Exec=/usr/bin/kudzu %U
Icon=kudzu
Terminal=false
Categories=Network;WebBrowser;
MimeType=text/html;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;
StartupWMClass=kudzu
StartupNotify=true
Actions=window;private;

[Desktop Action window]
Name=New window
Exec=/usr/bin/kudzu --new-window

[Desktop Action private]
Name=New private window
Exec=/usr/bin/kudzu --private
`);
put('usr/share/doc/kudzu/copyright', `Kudzu ${pkg.version}. Electron: /opt/Kudzu/LICENSE. Chromium and what is in it: /opt/Kudzu/LICENSES.chromium.html.\nThe other packages have their licences beside them, in /opt/Kudzu/resources/app.asar.\n`);
// Ubuntu 24.04 and later let only programs with a profile have the namespaces the sandbox is made of. This one allows everything else, as Chrome's does.
put('opt/Kudzu/resources/apparmor-profile', `abi <abi/4.0>,
include <tunables/global>

profile kudzu /opt/Kudzu/kudzu flags=(unconfined) {
  userns,

  include if exists <local/kudzu>
}
`);
put('DEBIAN/postinst', `#!/bin/sh
set -e
if [ "$1" = configure ]; then
  update-alternatives --install /usr/bin/x-www-browser x-www-browser /usr/bin/kudzu 100 || true
  # An older AppArmor cannot read the profile, and does not need it.
  if [ -d /etc/apparmor.d ] && command -v apparmor_parser >/dev/null && apparmor_parser --skip-kernel-load --skip-cache /opt/Kudzu/resources/apparmor-profile >/dev/null 2>&1; then
    cp -f /opt/Kudzu/resources/apparmor-profile /etc/apparmor.d/kudzu
    if [ -d /sys/kernel/security/apparmor ]; then apparmor_parser --replace --write-cache /etc/apparmor.d/kudzu || true; fi
  fi
fi
`, 0o755);
put('DEBIAN/prerm', `#!/bin/sh
set -e
if [ "$1" = remove ]; then update-alternatives --remove x-www-browser /usr/bin/kudzu || true; fi
`, 0o755);
put('DEBIAN/postrm', `#!/bin/sh
set -e
if [ "$1" = remove ] || [ "$1" = purge ]; then
  if [ -f /etc/apparmor.d/kudzu ]; then
    if [ -d /sys/kernel/security/apparmor ] && command -v apparmor_parser >/dev/null; then apparmor_parser --remove /etc/apparmor.d/kudzu >/dev/null 2>&1 || true; fi
    rm -f /etc/apparmor.d/kudzu
  fi
fi
`, 0o755);
for (const f of walk(join(root, 'opt'))) chmodSync(f, statSync(f).mode & 0o111 ? 0o755 : 0o644);
chmodSync(join(root, 'opt/Kudzu/chrome-sandbox'), 0o4755); // for where namespaces are switched off altogether
for (const d of [root, ...readdirSync(root, { recursive: true, withFileTypes: true }).filter(e => e.isDirectory()).map(e => join(e.parentPath, e.name))]) chmodSync(d, 0o755);
const kB = Math.ceil(walk(join(root, 'opt')).reduce((n, f) => n + statSync(f).size, 0) / 1024);
put('DEBIAN/control', `Package: kudzu
Version: ${pkg.version}+${new Date(stamp * 1000).toISOString().slice(0, 16).replace(/\D/g, '')}
Architecture: ${arch}
Maintainer: Kudzu <kudzu@localhost>
Installed-Size: ${kB}
Section: web
Priority: optional
Provides: www-browser
Depends: libc6, libgtk-3-0t64 | libgtk-3-0, libnss3, libnspr4, libgbm1, libasound2t64 | libasound2, libatk1.0-0t64 | libatk1.0-0, libatk-bridge2.0-0t64 | libatk-bridge2.0-0, libatspi2.0-0t64 | libatspi2.0-0, libcups2t64 | libcups2, libdbus-1-3, libdrm2, libxkbcommon0, libxcomposite1, libxdamage1, libxfixes3, libxrandr2, libxcb1, libudev1, xdg-utils
Recommends: libsecret-1-0, libnotify4, fonts-liberation
Description: ${pkg.description}
`);
const deb = join(out, `kudzu_${pkg.version}_${arch}.deb`), made = spawnSync('dpkg-deb', ['--root-owner-group', '-Zxz', '--build', root, deb], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, SOURCE_DATE_EPOCH: String(stamp) } });
if (made.error || made.status) { console.error('dpkg-deb could not make the package:', made.error?.message ?? made.status); process.exit(1); }
rmSync(root, { recursive: true, force: true });
console.log(`Kudzu ${pkg.version} is in ${app}, and as a package in ${deb} (${Math.round(statSync(deb).size / 1e6)} MB). To put it on this computer:

  sudo apt install ./${relative('.', deb)}
`);
