/** Everything that can be done by name or by key: the menus, the keys, the search (Ctrl+K) and the page of shortcuts all read this table. */
export interface Command {
  id: string; label: string; part: string;
  /** Its key unless you change it, and others that always work. */
  key?: string; also?: string[];
  /** Other words for it. */
  words?: string;
  /** What `Kudzu.act` is told. Without it, `Win.shortcut` knows the key. */
  act?: [string, ...unknown[]];
  /** Only where there is a web page; or not in private windows. */
  needs?: 'page' | 'open';
  /** What it says while something is on: the name of that (see `Commands.is`), and the words. */
  on?: [string, string];
}
export const COMMANDS: Command[] = [
  { part: 'Tabs', id: 'new-tab', label: 'New tab', key: 'Ctrl+T' },
  { part: 'Tabs', id: 'close-tab', label: 'Close this tab', key: 'Ctrl+W', also: ['Ctrl+F4'] },
  { part: 'Tabs', id: 'reopen', label: 'Reopen closed tab', key: 'Ctrl+Shift+T', words: 'undo close restore' },
  { part: 'Tabs', id: 'next-tab', label: 'Next tab', key: 'Ctrl+Tab', also: ['Ctrl+PageDown'] },
  { part: 'Tabs', id: 'previous-tab', label: 'Previous tab', key: 'Ctrl+Shift+Tab', also: ['Ctrl+PageUp'] },
  { part: 'Tabs', id: 'find-tab', label: 'Find an open tab', key: 'Ctrl+Shift+A', words: 'search tabs switch' },
  { part: 'Tabs', id: 'split', label: 'Open a tab beside this one', key: 'Alt+Shift+N', words: 'split view side by side two' },
  { part: 'Tabs', id: 'pin', label: 'Pin this tab', act: ['face:pin'], on: ['pinned', 'Unpin this tab'] },
  { part: 'Tabs', id: 'mute', label: 'Mute this tab', act: ['face:mute'], on: ['muted', 'Unmute this tab'], words: 'sound silence quiet' },
  { part: 'Tabs', id: 'duplicate', label: 'Duplicate this tab', act: ['face:duplicate'], needs: 'page', words: 'copy' },
  { part: 'Tabs', id: 'close-others', label: 'Close the other tabs', act: ['face:closeOthers'], words: 'all' },
  { part: 'Tabs', id: 'sleep-others', label: 'Put the other tabs to sleep', act: ['face:sleepOthers'], words: 'memory suspend discard unload' },
  { part: 'Tabs', id: 'track', label: 'Start a trail from this tab', act: ['track'], needs: 'open', words: 'research vine' },
  { part: 'Windows', id: 'new-window', label: 'New window', key: 'Ctrl+N' },
  { part: 'Windows', id: 'private-window', label: 'New private window', key: 'Ctrl+Shift+N', words: 'incognito' },
  { part: 'Windows', id: 'close-window', label: 'Close the window', key: 'Ctrl+Shift+W' },
  { part: 'Windows', id: 'fullscreen', label: 'Full screen', key: 'F11' },
  { part: 'Windows', id: 'side', label: 'Hide the tabs', key: 'Ctrl+Shift+S', on: ['sideHidden', 'Show the tabs'], words: 'sidebar' },
  { part: 'Windows', id: 'quit', label: 'Quit Kudzu', key: 'Ctrl+Q', words: 'exit' },
  { part: 'This page', id: 'back', label: 'Back', key: 'Alt+Left' },
  { part: 'This page', id: 'forward', label: 'Forward', key: 'Alt+Right' },
  { part: 'This page', id: 'reload', label: 'Reload', key: 'Ctrl+R', also: ['F5'], words: 'refresh' },
  { part: 'This page', id: 'reload-all', label: 'Reload without the cache', key: 'Ctrl+Shift+R', also: ['Ctrl+F5', 'Shift+F5'], words: 'hard refresh' },
  { part: 'This page', id: 'home', label: 'Home', key: 'Alt+Home' },
  { part: 'This page', id: 'find', label: 'Find on this page', key: 'Ctrl+F', also: ['F3'], needs: 'page', words: 'search' },
  { part: 'This page', id: 'bookmark', label: 'Bookmark this page', key: 'Ctrl+D', needs: 'page', words: 'star favourite', on: ['bookmarked', 'Edit this bookmark'] },
  { part: 'This page', id: 'later', label: 'Read this page later', act: ['face:later'], needs: 'open', words: 'reading list save' },
  { part: 'This page', id: 'copy-address', label: 'Copy the address', act: ['face:copyAddress'], needs: 'page', words: 'url link share' },
  { part: 'This page', id: 'zoom-in', label: 'Zoom in', key: 'Ctrl+Plus', also: ['Ctrl+=', 'Ctrl+Shift+Plus'], needs: 'page', words: 'bigger larger' },
  { part: 'This page', id: 'zoom-out', label: 'Zoom out', key: 'Ctrl+-', needs: 'page', words: 'smaller' },
  { part: 'This page', id: 'zoom-reset', label: 'Reset the zoom', key: 'Ctrl+0', needs: 'page', words: 'actual size' },
  { part: 'This page', id: 'print', label: 'Print', key: 'Ctrl+P', needs: 'page' },
  { part: 'This page', id: 'save', label: 'Save this page', key: 'Ctrl+S', needs: 'page', words: 'download' },
  { part: 'This page', id: 'pdf', label: 'Save this page as PDF', act: ['face:pdf'], needs: 'page', words: 'export' },
  { part: 'This page', id: 'keep', label: 'Keep this site', act: ['face:keep'], needs: 'open', on: ['kept', 'Stop keeping this site'], words: 'remember cookies sign in' },
  { part: 'This page', id: 'shield', label: 'Let ads and trackers through here', act: ['face:shield'], needs: 'page', on: ['shieldOff', 'Stop ads and trackers here'], words: 'shield blocker broken' },
  { part: 'This page', id: 'reader', label: 'Read in peace', key: 'F9', needs: 'page', words: 'reader view article', on: ['reading', 'Back to the page itself'] },
  { part: 'This page', id: 'translate', label: 'Translate this page', act: ['overlay', 'translate'], needs: 'page', words: 'language' },
  { part: 'This page', id: 'picture', label: 'Take a picture of the page', key: 'Ctrl+Shift+X', needs: 'page', words: 'screenshot capture' },
  { part: 'This page', id: 'darken', label: 'Show this site darkened', act: ['page:dark'], needs: 'page', words: 'dark night', on: ['darkened', 'Leave this site light'] },
  { part: 'This page', id: 'qr', label: 'QR code of the address', act: ['overlay', 'qr'], needs: 'page', words: 'phone share' },
  { part: 'This page', id: 'source', label: 'View source', key: 'Ctrl+U', needs: 'page' },
  { part: 'This page', id: 'devtools', label: 'Developer tools', key: 'F12', also: ['Ctrl+Shift+I', 'Ctrl+Shift+J'], needs: 'page', words: 'inspect console' },
  { part: 'Go to', id: 'address', label: 'The address bar', key: 'Ctrl+L', also: ['F6', 'Alt+D'] },
  { part: 'Go to', id: 'everything', label: 'Search everything', key: 'Ctrl+K', also: ['Ctrl+E'] },
  { part: 'Go to', id: 'history', label: 'History', key: 'Ctrl+H' },
  { part: 'Go to', id: 'bookmarks', label: 'Bookmarks', key: 'Ctrl+Shift+O' },
  { part: 'Go to', id: 'reading', label: 'Reading list', act: ['inner', 'reading'], words: 'read later' },
  { part: 'Go to', id: 'downloads', label: 'Downloads', key: 'Ctrl+J' },
  { part: 'Go to', id: 'passwords', label: 'Passwords', act: ['inner', 'passwords'], words: 'logins' },
  { part: 'Go to', id: 'extensions', label: 'Extensions', act: ['inner', 'extensions'], words: 'add-ons plugins' },
  { part: 'Go to', id: 'settings', label: 'Settings', key: 'Ctrl+,', words: 'preferences options' },
  { part: 'Go to', id: 'sites', label: 'What sites may do', act: ['inner', 'sites'], words: 'permissions cookies kept storage camera location notifications' },
  { part: 'Go to', id: 'shortcuts', label: 'Keyboard shortcuts', act: ['inner', 'shortcuts'], words: 'keys' },
  { part: 'Go to', id: 'tasks', label: 'Task manager', key: 'Shift+Escape', act: ['inner', 'tasks'], words: 'memory processes cpu slow' },
  { part: 'Go to', id: 'clear', label: 'Clear browsing data', key: 'Ctrl+Shift+Delete', words: 'delete history cookies cache' },
  { part: 'Looks', id: 'bookmarks-bar', label: 'Show the bookmarks bar', key: 'Ctrl+Shift+B', on: ['bookmarksBar', 'Hide the bookmarks bar'] },
  { part: 'Looks', id: 'dark', label: 'Dark colours', act: ['set', 'theme', 'dark'], words: 'theme night mode' },
  { part: 'Looks', id: 'light', label: 'Light colours', act: ['set', 'theme', 'light'], words: 'theme day mode' },
  { part: 'Looks', id: 'system', label: 'Colours like the system', act: ['set', 'theme', 'system'], words: 'theme mode' },
];

/** Keys as they are written here, "Ctrl+Shift+T", from a key that was pressed. The same for Electron's `Input` and the page's `KeyboardEvent`. */
export function comboOf(e: { key: string; ctrl: boolean; alt: boolean; shift: boolean; meta: boolean }) {
  const name = ({ '+': 'Plus', ' ': 'Space', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down' } as Record<string, string>)[e.key] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  return [e.ctrl || e.meta ? 'Ctrl' : '', e.alt ? 'Alt' : '', e.shift ? 'Shift' : '', name].filter(Boolean).join('+');
}
/** What may be made a shortcut: nothing that is needed for typing. */
export const mayBind = (combo: string) => !/(^|\+)(Control|Shift|Alt|Meta|AltGraph|Dead|Process|Unidentified|Tab|Enter|Escape)$/.test(combo) && (/^(Ctrl|Alt)\+(?!(Shift\+)?[ACVZ]$|X$)/.test(combo) && !/^Ctrl\+[1-9]$/.test(combo) || /^(Shift\+)?F\d+$/.test(combo));
/** The key a command has now: '' when it was taken away. */
export const keyOf = (c: Command, keys: Record<string, string>) => keys[c.id] ?? c.key ?? '';
/** Who else has this key. */
export const holder = (combo: string, keys: Record<string, string>, except = '') => COMMANDS.find(c => c.id !== except && (keyOf(c, keys) === combo || c.also?.includes(combo)));
/** "Reload (Ctrl+R)" as it is after your changes. */
export function told(title: string, keys: Record<string, string>) {
  return title.replace(/ \(((?:Ctrl|Alt|Shift|F\d+)[^ )]*)\)/, (all, key) => { const c = COMMANDS.find(c => c.key === key), now = c && keyOf(c, keys); return !c || now === key ? all : now ? ` (${now})` : ''; });
}
/** Commands for what was typed: every word begins one of theirs. Best first. */
export function findCommands<T extends { label: string; words?: string }>(list: T[], text: string): T[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean), starts = (s: string, w: string) => s.toLowerCase().split(/[\s-]+/).some(x => x.startsWith(w));
  const score = (c: T) => { let n = 0; for (const w of words) { if (starts(c.label, w)) n += 2; else if (starts(c.words ?? '', w)) n++; else return 0; } return n + (c.label.toLowerCase().startsWith(words.join(' ')) ? 1 : 0); };
  return list.map(c => ({ c, n: score(c) })).filter(x => x.n).sort((a, b) => b.n - a.n).map(x => x.c);
}
