# Kudzu

A browser that remembers everything for you and nothing for the sites. An experiment, built on Electron (Chromium 156, V8, DevTools).

- **Trails, not tabs.** Browsing grows a vine. Going back and choosing another way grows a branch, and a tab is just an end of the vine that
  is still open. Close one and it stays on the vine to pick up later.
- **Every site gets a throwaway jar.** Each site on each trail has storage of its own, wiped when the trail closes. Following a link to another
  site moves you into that site's jar, so redirect trackers and embedded widgets have nothing to recognise you by.
- **Saving a password is what keeps a site.** Say yes when Kudzu offers, and the site may remember you from then on. You can also keep one by hand.
- **What you read, you can find.** A page you look at for eight seconds is saved here: its text for search, and a full copy that opens
  without the network. Come back later and Kudzu shows which passages are new. Pages with a password field are never saved, and pages on kept
  sites only if you turn it on.
- **See who a page talks to**, and what was stopped (EasyList and uBlock Origin's filters, through Ghostery's engine).
- **Remove this for good.** Right-click anything. Your edits are plain CSS files in the profile's `mods` folder.
- **The start page is a place.** Every site puts up a building by the road. It grows as you visit, and the kudzu takes it when you stop.

## Run it

```sh
npm install && node node_modules/electron/install.js && node node_modules/esbuild/install.js
npm start          # your own profile, in ~/.config/Kudzu
npm run demo       # a made-up year of browsing, in ~/.config/Kudzu-demo
npm test           # off screen, about ten seconds
```

On Ubuntu the first `npm start` prints one `sudo` command that lets Chromium's sandbox run. It is needed again whenever Electron is reinstalled.

| Keys | |
|---|---|
| Ctrl+T, Ctrl+W, Ctrl+Shift+T | new trail, close leaf, reopen |
| Ctrl+L or Ctrl+K | go somewhere, or search everything you have read |
| Ctrl+click | open as a branch of this trail |
| Alt+Left, Alt+Right | along the vine |
| Ctrl+Tab, Ctrl+F, Ctrl+R, F12 | next leaf, find, reload, DevTools |

From a shell, while it runs: `bin/kudzu.mjs tabs | grep -i youtube | bin/kudzu.mjs close`. `bin/kudzu.mjs help` lists the rest.

## What it does not do

- **Extensions.** Electron supports only part of the API, so there is no Web Store. Full support needs a Chromium fork.
- **Protected video** (Netflix and the like): Electron has no Widevine.
- **Hide you.** Jars stop sites recognising you by what they stored. Your IP address and browser fingerprint are unchanged.
- **Encrypt the archive.** Passwords are encrypted with a key from the system keyring. Trails and remembered pages are ordinary files.
- **Wipe perfectly.** Jars live on disk while open. They are emptied when a trail closes or you quit, and after a crash at the next start.
- **Some sign-ins.** Pop-up and redirect sign-ins work in the tests. Google is known to refuse browsers it does not recognise.
- **Passkeys, sync, a downloads list, automatic updates.** Update Electron often: it is where Chromium's security fixes come from.

## Where things are

`src/main/browser.ts` is the browser: trails, loading, the swap between jars. `jars.ts`, `vault.ts`, `shield.ts`, `store.ts` (one SQLite file) and
`cli.ts` sit beside it. `src/preload/page.ts` runs in each page's isolated world. `src/ui` draws the interface: `vine.ts` the sidebar, `garden.ts`
the start page. `node scripts/shots.mjs` takes pictures of it all.
