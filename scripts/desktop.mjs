// Puts Kudzu in the applications menu, so that it can be the default browser. `npm run desktop -- --remove` takes it out again.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const folder = join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local/share'), 'applications'), file = join(folder, 'kudzu.desktop'), root = resolve(import.meta.dirname, '..');
if (process.platform !== 'linux') { console.error('This is for Linux desktops only.'); process.exit(1); }
if (process.argv.includes('--remove')) { rmSync(file, { force: true }); console.log(`Removed ${file}`); process.exit(0); }
const quote = s => `"${s.replace(/(["\\$`])/g, '\\$1').replaceAll('%', '%%')}"`, run = `${quote(process.execPath)} ${quote(join(root, 'scripts/start.mjs'))}`;
mkdirSync(folder, { recursive: true });
writeFileSync(file, `[Desktop Entry]
Type=Application
Name=Kudzu
GenericName=Web Browser
Comment=A browser that remembers for you, not for the sites
Exec=${run} %U
Icon=${join(root, 'assets/kudzu.svg')}
Terminal=false
Categories=Network;WebBrowser;
MimeType=text/html;x-scheme-handler/http;x-scheme-handler/https;
StartupWMClass=kudzu
Actions=window;private;

[Desktop Action window]
Name=New window
Exec=${run} --new-window

[Desktop Action private]
Name=New private window
Exec=${run} --private
`);
console.log(`Wrote ${file}
Kudzu is in the applications menu now. To open links from other programs with it:

  xdg-settings set default-web-browser kudzu.desktop
`);
