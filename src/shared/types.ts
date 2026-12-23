import type { Keyword, Settings } from './settings.ts';

export interface NodeInfo { id: number; parent: number | null; url: string; title: string; site: string; at: number; dwell: number }
export interface LeafInfo { id: number; node: number | null; awake: boolean; loading: boolean }
/** A trail: the pages gone through, and the tabs that are open on it (`leaves`). */
export interface TrailInfo { id: number; title: string; nodes: NodeInfo[]; leaves: LeafInfo[] }
export interface LedgerRow { site: string; requests: number; blocked: number; received: number; sent: number }
export interface Changes { since: number; added: string[]; removed: string[] }

/** Pages that are Kudzu's own, drawn by the interface. */
export type Inner = 'start' | 'history' | 'bookmarks' | 'downloads' | 'settings' | 'extensions' | 'passwords'
  | 'reading' | 'sites' | 'shortcuts' | 'tasks' | 'welcome';
export const INNER: Record<Inner, string> = { start: 'New tab', history: 'History', bookmarks: 'Bookmarks', downloads: 'Downloads', settings: 'Settings', extensions: 'Extensions', passwords: 'Passwords',
  reading: 'Reading list', sites: 'Sites', shortcuts: 'Keyboard shortcuts', tasks: 'Task manager', welcome: 'Welcome' };

export interface TabInfo {
  id: number; title: string; url: string; icon: string | null; inner: Inner | null; kept: boolean;
  pinned: boolean; group: number | null; trail: number | null; awake: boolean; loading: boolean; audible: boolean; muted: boolean;
  /** Chosen together with others. */ chosen: boolean; /** The tab beside it. */ half: number | null;
}
/** A tab or a window (`tabs` in it) that was closed. */
export interface ClosedInfo { id: number; at: number; tabs: number; title: string; url: string; icon: string | null }
/** What is told of a tab the pointer rests on. `shared`: other tabs in the same process, `memory` is of them all. */
export interface TabCard { memory: number | null; shared: number; picture: string | null }
export interface MediaInfo { id: number; title: string; icon: string | null; playing: boolean; video: boolean }
export interface GroupInfo { id: number; name: string; colour: string; folded: boolean }
export const COLOURS = ['clay', 'gold', 'leaf', 'creek', 'bloom', 'slate'];
export interface Ask { id: number; text: string; detail: string; yes: string; no: string }
export interface DialogInfo { id: number; title: string; text: string; ok: string; fields: { name: string; label: string; value: string; secret?: boolean }[];
  /** One of these instead of `ok`; another way out; and nothing can be pressed in the first moment, as it comes when a page likes. */ choices?: string[]; other?: string; slow?: boolean }

export interface Current {
  id: number; url: string; /** The address is still on its way: what is known of the site is about none yet. */ pending: boolean;
  title: string; site: string; host: string; secure: boolean; inner: Inner | null; trail: number | null;
  loading: boolean; error: string | null; certificate: boolean; canBack: boolean; canForward: boolean; zoom: number;
  kept: boolean; remember: boolean; remembered: number | null; shield: boolean; mods: number;
  ledger: LedgerRow[]; changes: Changes | null; logins: { id: number; username: string }[];
  offer: { username: string; update: boolean; via: string | null; /** Where it was typed. */ host: string; what: 'login' | 'card' | 'address'; label: string } | null; ask: Ask | null;
  allowed: { what: string; allow: boolean }[]; popupsBlocked: number;
  copyOf: { url: string; at: number } | null; bookmark: number | null;
  /** Its line on the reading list, while it is to be read. */
  later: number | null;
  page: PageInfo;
}
/** What can be done with the page: read in peace, translated, darkened. */
export interface PageInfo {
  article: boolean; reading: boolean; language: string | null; /** In a language to offer a translation for. */ offer: boolean; target: string; dark: boolean;
  translated: { from: string; to: string; step: 'fetching' | 'working' | 'done'; part: number; error: string | null } | null;
}
export interface BookmarkInfo { id: number; parent: number; title: string; url: string | null; icon?: string | null }
export interface DownloadInfo {
  id: number; url: string; name: string; path: string; got: number; size: number; at: number;
  state: 'going' | 'paused' | 'done' | 'failed' | 'cancelled'; exists: boolean; speed: number;
}
export interface ExtensionInfo {
  id: string; name: string; version: string; description: string; enabled: boolean; icon: string | null; pinned: boolean;
  badge: { text: string; colour: string } | null; title: string; hasPopup: boolean; optionsUrl: string | null; permissions: string[]; error: string | null; hasAction: boolean;
  /** From the Chrome Web Store, not from a folder. */ store: boolean; shortcuts: { name: string; description: string; keys: string }[];
  /** What its new version wants more; it is off until you say yes. */ wants?: string[];
  /** What you let it use when it asked. */ allowed?: { what: string; text: string }[];
}
export interface State {
  win: { id: number; private: boolean; popup: boolean; side: number; fullscreen: boolean; /** The hidden tab list is out. */ out: boolean; /** An extension's side panel. */ beside: { id: string; title: string; width: number } | null };
  tabs: TabInfo[]; groups: GroupInfo[]; trails: TrailInfo[]; current: Current | null; media: MediaInfo | null;
  /** Two pages side by side, and how much of the width the left one has. `other`: what is to be drawn of the side that is not in use. */
  split: { left: number; right: number; share: number; other: Current | null } | null;
  /** A page looked at in a panel. */ peek: { title: string; host: string; loading: boolean; error: string | null } | null;
  overlay: string | null; dialog: DialogInfo | null; finding: boolean;
  bar: BookmarkInfo[]; downloads: DownloadInfo[]; extensions: ExtensionInfo[]; settings: Settings; vaultLocked: string | null; canReopen: boolean; filters: string[]; news: string | null;
}
export interface SiteInfo { site: string; visits: number; dwell: number; first: number; last: number; kept: boolean }
export interface VisitInfo { id: number; url: string; title: string; site: string; at: number; icon: string | null }
export interface Found {
  kind: 'extension' | 'go' | 'search' | 'suggest' | 'tab' | 'bookmark' | 'site' | 'past' | 'page' | 'trail' | 'command' | 'sum';
  title: string; detail: string; url?: string; /** As it was typed: without a scheme, http will do where https does not answer. */ typed?: string; id?: number; at?: number; icon?: string | null;
  /** The whole address, when what was typed begins it. */ fill?: string; /** The keys for a command. */ keys?: string;
  /** What stands at the end of the row. */ hint?: string; /** The search that the Tab key goes to from here. */ tab?: Keyword;
  /** It can be taken off the list for good. */
  drop?: boolean;
}
/** One site on the page about all of them. */
export interface SiteRecord {
  site: string; icon: string | null; last: number; visits: number; kept: boolean; remember: boolean | null; shield: boolean; allowed: { origin: string; what: string; allow: boolean }[];
  zoom: { host: string; level: number }[]; logins: number; pages: number; mods: number; cookies: number; stored: number;
}
export interface LaterInfo { id: number; url: string; title: string; site: string; at: number; read: number | null; icon: string | null }
export interface TaskInfo { pid: number; name: string; kind: string; icon: string | null; memory: number; cpu: number; tabs: number[]; mayEnd: boolean }
export interface LoginInfo { id: number; origin: string; username: string; used: number | null; /** When the password was last changed here. */ changed: number; noted: number }
export interface PasskeyInfo { id: number; credential: string; rp: string; user: string; display: string; created: number; used: number | null }
/** What a page wants of a passkey: a new one, to sign in, or to sign in if one is picked from the list. `ids` are credentials, base64. */
export interface PasskeyRequest { what: 'create' | 'get' | 'wait'; rp: string; user: string; ids: string[] }
export interface CardInfo { id: number; label: string; name: string; month: number; year: number }
export interface Card { id: number; name: string; month: number; year: number; number: string }
export interface Address { id?: number; name: string; organization: string; street: string; city: string; state: string; postal: string; /** ISO 3166, two letters. */ country: string; phone: string; email: string }
/** A row of the list under a field, and the list itself. */
export interface ListRow { icon: 'key' | 'card' | 'home' | 'passkey' | 'more' | 'warn'; title: string; detail: string; code?: boolean }
export interface ListState { heads: { at: number; text: string }[]; rows: ListRow[]; selected: number; private: boolean }
