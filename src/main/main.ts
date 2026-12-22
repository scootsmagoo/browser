import { app, dialog } from 'electron';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kudzu } from './kudzu.ts';
import { serveCli } from './cli.ts';
import { seedDemo } from './demo.ts';
import { extensionSupport } from './host.ts';
import { Store } from './store.ts';
import { Vault } from './vault.ts';
import { asUrl } from '../shared/site.ts';

const here = dirname(fileURLToPath(import.meta.url));
const demo = process.argv.includes('--demo');
app.setName('Kudzu');
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', join(app.getPath('appData'), demo ? 'Kudzu-demo' : 'Kudzu'));
// Sites that sniff for Electron serve broken pages or refuse sign-ins; underneath this is the Chromium it says it is.
app.userAgentFallback = app.userAgentFallback.replace(/ (Electron|Kudzu|kudzu)\/\S+/g, '');

const urlsIn = (argv: string[]) => argv.slice(1).filter(a => !a.startsWith('-') && a !== '.').map(asUrl).filter(u => u !== null);

app.enableSandbox();
if (!app.requestSingleInstanceLock()) app.quit();
else {
  const dir = app.getPath('userData');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const store = new Store(join(dir, 'kudzu.db')); // before the engine starts, as one setting is a switch of its
  if (store.settings.thirdParty) app.commandLine.appendSwitch('test-third-party-cookie-phaseout');
  // Another start of Kudzu hands its addresses to this one, which may still be starting itself.
  const early: string[][] = [];
  let receive = (argv: string[]) => { early.push(argv); };
  app.on('second-instance', (_e, argv) => receive(argv));
  app.on('open-url', (_e, url) => receive(['', url]));
  void app.whenReady().then(async () => {
    if (demo) seedDemo(store);
    const kudzu = new Kudzu({ store, vault: new Vault(store, !!process.env.KUDZU_TEST), dir, ui: join(here, 'ui/index.html'), preload: join(here, 'preload') });
    await kudzu.sites.adoptOldJars(dir);
    if (!process.env.KUDZU_NO_SHIELD) void kudzu.shield.load(join(dir, 'shield.bin')).catch(e => console.error('shield: the filter lists could not be fetched:', e.message));
    const extensions = kudzu.extensions = extensionSupport(kudzu, join(here, 'preload'));
    await extensions.ready; // before the first page, for those that block or change pages
    kudzu.restore();
    await kudzu.sites.sweep();
    for (const url of urlsIn(process.argv)) kudzu.normal.add({ url });
    const stopCli = serveCli(kudzu, join(dir, 'kudzu.sock'));
    Object.assign(globalThis, { kudzu }); // for the tests, which reach it through the inspector

    receive = argv => {
      const urls = urlsIn(argv);
      if (argv.includes('--private')) kudzu.openWindow({ private: true, url: urls[0] });
      else if (argv.includes('--new-window') || !urls.length) kudzu.openWindow({ url: urls[0] });
      else for (const url of urls) kudzu.normal.add({ url });
      kudzu.front?.base.show(); kudzu.front?.base.focus();
    };
    for (const argv of early) receive(argv);
    process.on('uncaughtException', e => console.error(e)); // one page's trouble is not worth a box over all the others
    let clean = false;
    app.on('before-quit', e => {
      kudzu.quitting = true;
      if (clean) return;
      e.preventDefault();
      clean = true;
      for (const w of kudzu.windows) w.flush(true);
      stopCli();
      // What a stuck one leaves is swept at the next start.
      void Promise.race([Promise.allSettled([kudzu.sites.flush(), kudzu.sites.endSecret(), extensions.flush(), kudzu.clearSecret()]), new Promise(r => setTimeout(r, 2500))]).finally(() => app.quit());
    });
  }).catch(e => { dialog.showErrorBox('Kudzu could not start', String(e?.stack ?? e)); app.exit(1); });
}
// Page scripts that fail inside the filter engine's snippets end up here, one for each. Anything else is worth seeing.
process.on('unhandledRejection', e => { if (!/Script failed to execute/.test(String(e))) console.error(e); });
app.on('window-all-closed', () => app.quit());
