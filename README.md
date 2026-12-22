# Kudzu

A browser that remembers everything for you and nothing for the sites. An experiment, built on Electron (Chromium 156, V8, DevTools).

It works the way you expect a browser to work: vertical tabs with pinning and groups, real back and forward (the mouse's buttons too), an address
bar that finishes what you type, bookmarks, history, downloads, windows, private windows, saved passwords, extensions from the Chrome Web Store.
What is different:

- **Sites forget you.** When the last tab that has been on a site closes, everything the site stored goes, about twenty seconds later.
  Other sites' cookies are blocked inside a page, and a tracker you are only bounced through is forgotten at once.
- **Saving a password is what keeps a site.** Say yes when Kudzu offers, and the site may remember you from then on. You can also keep one by hand
  from the padlock, or turn forgetting off altogether in the settings.
- **What you read, you can find.** A page you look at for eight seconds is saved here: its text for search, and a full copy that opens
  without the network. Come back later and Kudzu shows which passages are new. Pages with a password field are never saved, and pages on kept
  sites only if you turn it on.
- **Trails, when you are researching.** Right-click a tab and start a trail. The tab's history, so far and from here on, is drawn as a vine:
  every page you went through, and where you branched off. Stop it and you have ordinary tabs again.
- **See who a page talks to**, and what was stopped (EasyList and uBlock Origin's filters, through Ghostery's engine). It is behind the shield.
- **Remove this for good.** Right-click anything. Your edits are plain CSS files in the profile's `mods` folder.
- **The new tab page is a place.** Every site puts up a building by the road. It grows as you visit, and the kudzu takes it when you stop.

## Run it

```sh
npm install && node node_modules/electron/install.js && node node_modules/esbuild/install.js
npm start          # your own profile, in ~/.config/Kudzu
npm run demo       # a made-up year of browsing, in ~/.config/Kudzu-demo
npm test           # off screen, about ten seconds
npm run desktop    # puts Kudzu in the applications menu, so that it can be the default browser
```

On Ubuntu the first `npm start` prints one `sudo` command that lets Chromium's sandbox run. It is needed again whenever Electron is reinstalled.

Bookmarks and history come over from Chrome, Brave, Edge, Vivaldi, Chromium and Helium on the bookmarks page. Passwords come over as the CSV file
those browsers export, on the passwords page.

| Keys | |
|---|---|
| Ctrl+T, Ctrl+W, Ctrl+Shift+T | new tab, close, reopen |
| Ctrl+N, Ctrl+Shift+N | new window, new private window |
| Ctrl+Tab, Ctrl+1 to 9, Ctrl+Shift+A | next tab, tab by number, find an open tab |
| Ctrl+L, Ctrl+K | address bar, search everything you have read |
| Alt+Left, Alt+Right, mouse 4 and 5 | back, forward (hold the buttons for a list) |
| Ctrl+D, Ctrl+Shift+B, Ctrl+Shift+O | bookmark, bookmarks bar, all bookmarks |
| Ctrl+H, Ctrl+J, Ctrl+Shift+Delete | history, downloads, clear browsing data |
| Ctrl+F, Ctrl+P, Ctrl+S, Ctrl+U, F12 | find, print, save, source, DevTools |
| Ctrl+Shift+S | hide the tabs |

From a shell, while it runs: `bin/kudzu.mjs tabs | grep -i youtube | bin/kudzu.mjs close`. `bin/kudzu.mjs help` lists the rest.

## Extensions

Open the [Chrome Web Store](https://chromewebstore.google.com/) and press **Add to Chrome**. The store says to switch to Chrome; that is an advert, and
if it covers the button, close it first. The extensions page also takes a store address, or a folder with an unpacked extension. The package's
signatures are checked against the store's key. Updates come when you press **Update all**. Private windows have no extensions.

Electron supports only part of what Chrome gives extensions. The rest is written here, in `src/main/extensions.ts`. Tried with real ones in December 2026:

| | Works | Not tried, or does not work |
|---|---|---|
| uBlock Origin Lite | blocking, pop-up, dashboard | no count on its button |
| Dark Reader | dark pages, pop-up, options, shortcut | |
| Bitwarden | pop-up as far as signing in | the vault and filling in: not tried |
| Vimium | scrolling, link hints, its search box | |
| Violentmonkey | installing and running scripts | menu commands of scripts; installing from a `.user.js` address while Kudzu's shield filters |
| SponsorBlock | starts on a video, pop-up, options | skipping: not seen |

**Only one can filter requests**: Kudzu's shield, or your extensions. Electron ignores extensions' rules while the browser itself looks at requests.
Kudzu asks when you install a blocker, and the choice is in the settings. When extensions filter, Kudzu cannot count what was stopped or send
the Global Privacy Control signal, and it tries https first only for addresses you type.

Missing: links to desktop apps (so no fingerprint unlock for password managers), Google account sign-in, themes. History, bookmarks and tab groups look empty
to extensions. An extension that asks for access "when clicked" gets it on every site, and the question says so. `node --test test/extensions.store.mjs`
tries the real ones again; it needs the network.

## What it does not do

- **Protected video** (Netflix and the like): Electron has no Widevine.
- **Sync, translation, filling in addresses and cards, casting, automatic updates.** Update Electron often: it is where Chromium's security fixes come from.
- **Passkeys from your phone or a password manager.** Security keys go through Chromium's own support, which is not tested here.
- **Hide you.** Forgetting stops sites recognising you by what they stored. Your IP address and browser fingerprint are unchanged.
- **Encrypt the archive.** Passwords are encrypted with a key from the system keyring. History and remembered pages are ordinary files.
- **Some sign-ins.** Pop-up and redirect sign-ins work in the tests. Google is known to refuse browsers it does not recognise.

## Where things are

`src/main/kudzu.ts` is the browser: its windows and everything they share. `window.ts` is one window, `tab.ts` one tab, `sites.ts` what sites may
store and for how long, `extensions.ts` the Chrome extension support. `memory.ts`, `vault.ts`, `shield.ts`, `downloads.ts`, `imports.ts`, `menus.ts`,
`store.ts` (one SQLite file) and `cli.ts` sit beside them. `src/preload/page.ts` runs in each page's isolated world. `src/ui` draws the interface:
`sidebar.ts` the tabs, `finder.ts` the address bar, `pages.ts` settings and the like, `vine.ts` the trails, `garden.ts` the new tab page.
`node scripts/shots.mjs` takes pictures of it all.
