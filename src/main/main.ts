import { app, dialog } from 'electron';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Kudzu } from './kudzu.ts';
import { fileUrl, openFile } from './files.ts';
import { serveCli } from './cli.ts';
import { settleLanguage, userAgent } from './chrome.ts';
import { seedDemo } from './demo.ts';
import { extensionSupport } from './host.ts';
import { openStore, tellMended, watchStore } from './steady.ts';
import { Vault } from './vault.ts';
import { languagesOf } from '../shared/settings.ts';
import { keepLists } from './updates.ts';
import { asUrl } from '../shared/site.ts';

const here = dirname(fileURLToPath(import.meta.url));
const demo = process.argv.includes('--demo');
app.setName('Kudzu');
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', join(app.getPath('appData'), demo ? 'Kudzu-demo' : 'Kudzu'));
// Sites that sniff for Electron serve broken pages or refuse sign-ins; underneath this is the Chromium it says it is.
app.userAgentFallback = userAgent();
settleLanguage();

const filesIn = (argv: string[]) => argv.slice(1).map(fileUrl).filter(u => u !== null);
const urlsIn = (argv: string[]) => argv.slice(1).filter(a => !a.startsWith('-') && a !== '.').map(asUrl).filter(u => u !== null);

// Sign-in dialogs drawn by the browser (FedCM), which Electron does not have: it never answers, and "Sign in with Google" does nothing. Without it sites open their pop-up.
app.commandLine.appendSwitch('disable-features', [app.commandLine.getSwitchValue('disable-features'), 'FedCm,FedCmButtonMode'].filter(Boolean).join());
app.enableSandbox();
// As an app of its own it is the command line as well: "kudzu tabs" asks the one that is running.
if (app.isPackaged && /^(tabs|open|show|close|search|history|text|trails|help)$/.test(process.argv[1] ?? '')) { process.argv.splice(1, 0, 'kudzu'); await import(pathToFileURL(join(here, '../bin/kudzu.mjs')).href); } else
if (!app.requestSingleInstanceLock()) app.quit();
else {
  const dir = app.getPath('userData');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { store, mended } = openStore(join(dir, 'kudzu.db')); // before the engine starts, as one setting is a switch of its
  if (process.platform === 'linux') app.commandLine.appendSwitch('enable-speech-dispatcher'); // the system's voices; nothing is started before a page or the reader speaks
  if (store.settings.thirdParty) app.commandLine.appendSwitch('test-third-party-cookie-phaseout');
  const languages = languagesOf(store.settings); // Chromium takes them from the system, once
  if (languages.length) { app.commandLine.appendSwitch('lang', languages[0]); process.env.LANGUAGE = languages.map(l => l.replace('-', '_')).join(':'); }
  // Another start of Kudzu hands its addresses to this one, which may still be starting itself.
  const early: string[][] = [];
  let receive = (argv: string[]) => { early.push(argv); };
  app.on('second-instance', (_e, argv) => receive(argv));
  app.on('open-url', (_e, url) => receive(['', url]));
  void app.whenReady().then(async () => {
    if (demo) seedDemo(store);
    const kudzu = new Kudzu({ store, vault: new Vault(store, !!process.env.KUDZU_TEST), dir, ui: join(here, 'ui/index.html'), preload: join(here, 'preload') });
    watchStore(kudzu);
    await kudzu.sites.adoptOldJars(dir);
    if (!process.env.KUDZU_NO_SHIELD) keepLists(kudzu.shield, join(dir, 'shield.bin'));
    const extensions = kudzu.extensions = extensionSupport(kudzu, join(here, 'preload'));
    await extensions.ready; // before the first page, for those that block or change pages
    kudzu.restore();
    await kudzu.sites.sweep();
    if (mended) void tellMended(kudzu);
    for (const url of urlsIn(process.argv)) kudzu.normal.add({ url });
    for (const url of filesIn(process.argv)) openFile(kudzu, url);
    const stopCli = serveCli(kudzu, join(dir, 'kudzu.sock'));
    Object.assign(globalThis, { kudzu }); // for the tests, which reach it through the inspector

    receive = argv => {
      const urls = urlsIn(argv), files = filesIn(argv);
      for (const url of files) openFile(kudzu, url);
      if (argv.includes('--private')) kudzu.openWindow({ private: true, url: urls[0] });
      else if (argv.includes('--new-window') || !urls.length && !files.length) kudzu.openWindow({ url: urls[0] });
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
      kudzu.spent();
      stopCli();
      // What a stuck one leaves is swept at the next start.
      void Promise.race([Promise.allSettled([kudzu.sites.flush(), kudzu.sites.endSecret(), extensions.flush(), kudzu.clearSecret()]), new Promise(r => setTimeout(r, 2500))]).finally(() => app.quit());
    });
  }).catch(e => { dialog.showErrorBox('Kudzu could not start', String(e?.stack ?? e)); app.exit(1); });
}
// Page scripts that fail inside the filter engine's snippets end up here, one for each. Anything else is worth seeing.
process.on('unhandledRejection', e => { if (!/Script failed to execute/.test(String(e))) console.error(e); });
app.on('window-all-closed', () => app.quit());
