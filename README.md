# Kudzu

A browser that remembers everything for you and nothing for the sites. An experiment, built on Electron (Chromium 156, V8, DevTools).

It works the way you expect a browser to work: vertical tabs with pinning and groups, real back and forward (the mouse's buttons too), an address
bar that finishes what you type, bookmarks, history, downloads, windows, private windows, saved passwords and passkeys, extensions from the Chrome Web Store.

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

## What else is in it

- **Tabs.** Two side by side (drag one onto the page, or Alt+Shift+N). Ctrl and Shift choose several. They drag into other windows and out of them.
  "Peek at link" shows where it leads without a tab. The hidden list slides out at the left edge. Recently closed tabs and windows last over a restart.
- **The address bar.** Does sums and units, and searches a site by a word in front (`w kudzu` looks in Wikipedia; the words are yours to change).
  `@tabs`, `@bookmarks` and `@history` keep to one place. **Ctrl+K** also does things: type what you want done. Every shortcut can be changed.
- **Passwords.** Press a field and choose. Strong ones for new accounts, a check against known leaks (off until you ask; it sends the first five
  characters of a hash), and a passphrase of your own if you like, with no way back if you forget it. Files from Chrome, Brave, Edge, Firefox,
  Bitwarden, 1Password and LastPass come in; what goes out is plain text. Cards (never the security code, and only over https) and addresses are filled in too.
- **Passkeys** are kept in the same vault, on this computer, with no copy anywhere else. "Use a security key" goes past it.
- **Reader view** (F9), read aloud where the system has voices (speech-dispatcher).
- **Translation on your computer**, with Mozilla's Bergamot engine and models (MPL-2.0), fetched from Mozilla when you first ask for a language.
  What you read is not sent anywhere.
- **Pictures** of the view, an area or the whole page (Ctrl+Shift+X). Dark pages, for all sites or one. A QR code of the address.
- **What sites may do and what they store**, on one page in the settings. A page from the web is held back until you say yes when it wants to reach your own
  network, change a file you gave it, or see a certificate with your name in it. A task manager (Shift+Esc). A reading list.
- **When something breaks.** A damaged database is mended at the next start, with what can still be read of it. A full disk is said once, and browsing goes on.

## Run it

```sh
npm install && node node_modules/electron/install.js && node node_modules/esbuild/install.js
npm start          # your own profile, in ~/.config/Kudzu
npm run demo       # a made-up year of browsing, in ~/.config/Kudzu-demo
npm test           # off screen, about half a minute
npm run desktop    # puts Kudzu in the applications menu, so that it can be the default browser
npm run package    # makes a folder and a .deb in out/ (Linux)
```

To install the package: `npm run desktop -- --remove` if you had put Kudzu in the menu, then `sudo apt install ./out/kudzu_*.deb`. It brings the `kudzu`
command and the AppArmor profile that the sandbox needs. Building it and running the folder are tested; installing the `.deb` is not. To run the tests on
the packaged app: `npm run package -- --folder --inspectable`, then `KUDZU_APP=out/Kudzu/kudzu npm test`.

On Ubuntu the first `npm start` prints one `sudo` command that lets Chromium's sandbox run. It is needed again whenever Electron is reinstalled.

Bookmarks and history come over from Chrome, Brave, Edge, Vivaldi, Chromium and Helium on the bookmarks page. Passwords come over as the CSV file
those browsers export, on the passwords page.

| Keys | |
|---|---|
| Ctrl+T, Ctrl+W, Ctrl+Shift+T | new tab, close, reopen |
| Ctrl+N, Ctrl+Shift+N | new window, new private window |
| Ctrl+Tab, Ctrl+1 to 9, Ctrl+Shift+A | next tab, tab by number, find an open tab |
| Ctrl+L, Ctrl+K | address bar, search and do everything |
| Alt+Shift+N | a tab beside this one |
| F9, Ctrl+Shift+X | reader view, take a picture |
| Alt+Left, Alt+Right, mouse 4 and 5 | back, forward (hold the buttons for a list) |
| Ctrl+D, Ctrl+Shift+B, Ctrl+Shift+O | bookmark, bookmarks bar, all bookmarks |
| Ctrl+H, Ctrl+J, Ctrl+Shift+Delete | history, downloads, clear browsing data |
| Ctrl+F, Ctrl+P, Ctrl+S, Ctrl+U, F12 | find, print, save, source, DevTools |
| Ctrl+Shift+S | hide the tabs |

From a shell, while it runs: `bin/kudzu.mjs tabs | grep -i youtube | bin/kudzu.mjs close`. `bin/kudzu.mjs help` lists the rest.

## Extensions

Open the [Chrome Web Store](https://chromewebstore.google.com/) and press **Add to Chrome**. The store says to switch to Chrome; that is an advert, and
if it covers the button, close it first. The extensions page also takes a store address, or a folder with an unpacked extension. The package's
signatures are checked against the store's key. Once a day Kudzu asks the store for newer versions, sending only ids and versions (a switch in the
settings turns it off). One that wants more than it had is turned off until you say yes. Private windows have no extensions.

Electron supports only part of what Chrome gives extensions. The rest is written here, in `src/main/extensions.ts` and `extdata.ts`. Of 36 popular ones
from the store, 34 installed and ran in December 2026; JSON Viewer and ClearURLs did not. Tried more closely:

| | Works | Not tried, or does not work |
|---|---|---|
| uBlock Origin Lite | blocking, pop-up, dashboard | |
| Dark Reader | dark pages, pop-up, options, shortcut | |
| Bitwarden | pop-up as far as signing in | the vault and filling in: not tried |
| Vimium | scrolling, link hints, its search box | |
| Violentmonkey, Tampermonkey | installing (from a `.user.js` address too) and running scripts | |
| SponsorBlock | starts on a video, pop-up, options | skipping: not seen |
| OneTab, Momentum, Tabliss | their pages, new tabs | |

Kudzu's shield and your extensions filter side by side. Electron allows only one of them, so the shield moves into a small extension of its own
(`src/guard`) while one of yours wants to see requests.

History, bookmarks and tab groups are the real ones, each behind its permission. Links to desktop programs work where the program allows the extension,
after a question. Missing: Google account sign-in, themes, the debugger and capture APIs. An extension that asks for access "when clicked" gets it on
every site, and the question says so; each can be held to the sites you name. `node --test test/extensions.store.mjs` tries the real ones again; it
needs the network.

## What it does not do

- **Protected video** (Netflix and the like, some of Vimeo): Electron has no Widevine.
- **Location, and sign-in dialogs drawn by the browser** (FedCM): Electron has neither. Sites open their pop-up instead.
- **Sync, casting, updating itself.** Once a day it looks whether there is a newer Chromium and says so (a switch in the settings). Then update Electron:
  it is where the security fixes come from.
- **Passkeys from your phone or another password manager.** Security keys go through Chromium's own support, which is not tested here. A passkey from the
  vault tells the site that you were verified once you have said yes in Kudzu's own question; only with a passphrase is there more to it than that.
- **Hide you.** Forgetting stops sites recognising you by what they stored. Your IP address and browser fingerprint are unchanged.
- **Encrypt the archive.** Passwords, passkeys and card numbers are encrypted with a key from the system keyring. Addresses, history and remembered pages are not.
- **Some sign-ins.** Pop-up and redirect sign-ins work in the tests. Google is known to refuse browsers it does not recognise,
  and a few sites (nytimes.com, etsy.com) show a puzzle first.

## Where things are

`src/main/kudzu.ts` is the browser: its windows and everything they share. `window.ts` is one window, `tab.ts` one tab, `sites.ts` what sites may
store and do and for how long, `store.ts` the one SQLite file. Each part has a file of its own beside them: `extensions.ts`, `extdata.ts` and `guard.ts`
(Chrome's extension support), `vault.ts`, `fill.ts`, `passkeys.ts` and `desk.ts` (secrets), `page.ts` and `translate.ts` (reader, translation, dark
pages, pictures), `face.ts`, `omni.ts` and `commands.ts` (address bar, commands, keys), `strip.ts` and `closed.ts` (tabs), `memory.ts`, `shield.ts`,
`downloads.ts`. `src/preload/page.ts` runs in each page's isolated world, `src/engine` in the translator's process. `src/ui` draws the interface.
`test/hostile.test.mjs` and `limits.test.mjs` hold what pages and extensions once got away with. `node scripts/looks.mjs <folder>` takes pictures of every screen.
