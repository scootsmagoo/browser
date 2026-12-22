import { app, dialog } from 'electron';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Browser } from './browser.ts';
import { serveCli } from './cli.ts';
import { seedDemo } from './demo.ts';
import { Store } from './store.ts';
import { Vault } from './vault.ts';
import { asUrl } from '../shared/site.ts';

const here = dirname(fileURLToPath(import.meta.url));
const demo = process.argv.includes('--demo');
app.setName('Kudzu');
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', join(app.getPath('appData'), demo ? 'Kudzu-demo' : 'Kudzu'));
// Sites that sniff for Electron serve broken pages or refuse sign-ins; underneath this is the Chromium it says it is.
app.userAgentFallback = app.userAgentFallback.replace(/ (Electron|Kudzu|kudzu)\/\S+/g, '');

const urlIn = (argv: string[]) => argv.slice(1).filter(a => !a.startsWith('-')).map(asUrl).find(Boolean) ?? null;

if (!app.requestSingleInstanceLock()) app.quit();
else void app.whenReady().then(async () => {
  const dir = app.getPath('userData');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const store = new Store(join(dir, 'kudzu.db'));
  if (demo) seedDemo(store);
  const vault = new Vault(store, !!process.env.KUDZU_TEST);
  const browser = new Browser({ store, vault, dir, ui: join(here, 'ui/index.html'), preload: join(here, 'preload') });
  browser.jars.sweep();
  if (!process.env.KUDZU_NO_SHIELD) void browser.shield.load(join(dir, 'shield.bin')).catch(e => console.error('shield: the filter lists could not be fetched:', e.message));
  browser.restore();
  const first = urlIn(process.argv);
  if (first) browser.plant(first);
  const stopCli = serveCli(browser, join(dir, 'kudzu.sock'));
  Object.assign(globalThis, { browser }); // for the tests, which reach it through the inspector

  app.on('second-instance', (_e, argv) => {
    const url = urlIn(argv);
    if (url) browser.plant(url);
    browser.win.show(); browser.win.focus();
  });
  let clean = false;
  app.on('before-quit', e => {
    if (clean) return;
    e.preventDefault();
    clean = true;
    stopCli();
    // Empty the unkept jars now; what a stuck one leaves is swept at the next start.
    void Promise.race([browser.jars.compostAll(), new Promise(r => setTimeout(r, 2500))]).finally(() => app.quit());
  });
}).catch(e => { dialog.showErrorBox('Kudzu could not start', String(e?.stack ?? e)); app.exit(1); });
app.on('window-all-closed', () => app.quit());
