import type { Settings } from './settings.ts';

export interface NodeInfo { id: number; parent: number | null; url: string; title: string; site: string; at: number; dwell: number }
export interface LeafInfo { id: number; node: number | null; awake: boolean; loading: boolean }
/** A trail: the pages gone through, and the tabs that are open on it (`leaves`). */
export interface TrailInfo { id: number; title: string; nodes: NodeInfo[]; leaves: LeafInfo[] }
export interface LedgerRow { site: string; requests: number; blocked: number; received: number; sent: number }
export interface Changes { since: number; added: string[]; removed: string[] }

/** Pages that are Kudzu's own, drawn by the interface. */
export type Inner = 'start' | 'history' | 'bookmarks' | 'downloads' | 'settings' | 'extensions' | 'passwords';
export const INNER: Record<Inner, string> = { start: 'New tab', history: 'History', bookmarks: 'Bookmarks', downloads: 'Downloads', settings: 'Settings', extensions: 'Extensions', passwords: 'Passwords' };

export interface TabInfo {
  id: number; title: string; url: string; icon: string | null; inner: Inner | null; kept: boolean;
  pinned: boolean; group: number | null; trail: number | null; awake: boolean; loading: boolean; audible: boolean; muted: boolean;
}
export interface GroupInfo { id: number; name: string; colour: string; folded: boolean }
export const COLOURS = ['clay', 'gold', 'leaf', 'creek', 'bloom', 'slate'];
export interface Ask { id: number; text: string; detail: string; yes: string; no: string }
export interface DialogInfo { id: number; title: string; text: string; ok: string; fields: { name: string; label: string; value: string; secret?: boolean }[] }

export interface Current {
  id: number; url: string; /** The address is still on its way: what is known of the site is about none yet. */ pending: boolean;
  title: string; site: string; host: string; secure: boolean; inner: Inner | null; trail: number | null;
  loading: boolean; error: string | null; certificate: boolean; canBack: boolean; canForward: boolean; zoom: number;
  kept: boolean; remember: boolean; remembered: number | null; shield: boolean; mods: number;
  ledger: LedgerRow[]; changes: Changes | null; logins: { id: number; username: string }[];
  offer: { username: string; update: boolean; via: string | null } | null; ask: Ask | null;
  allowed: { what: string; allow: boolean }[]; popupsBlocked: number;
  copyOf: { url: string; at: number } | null; bookmark: number | null;
}
export interface BookmarkInfo { id: number; parent: number; title: string; url: string | null; icon?: string | null }
export interface DownloadInfo {
  id: number; url: string; name: string; path: string; got: number; size: number; at: number;
  state: 'going' | 'paused' | 'done' | 'failed' | 'cancelled'; exists: boolean; speed: number;
}
export interface ExtensionInfo {
  id: string; name: string; version: string; description: string; enabled: boolean; icon: string | null; pinned: boolean;
  badge: { text: string; colour: string } | null; title: string; hasPopup: boolean; optionsUrl: string | null; permissions: string[]; error: string | null; hasAction: boolean;
  /** What you let it use when it asked. */ allowed?: { what: string; text: string }[];
}
export interface State {
  win: { id: number; private: boolean; popup: boolean; side: number; fullscreen: boolean };
  tabs: TabInfo[]; groups: GroupInfo[]; trails: TrailInfo[]; current: Current | null;
  overlay: string | null; dialog: DialogInfo | null; finding: boolean;
  bar: BookmarkInfo[]; downloads: DownloadInfo[]; extensions: ExtensionInfo[]; settings: Settings; vaultLocked: string | null; canReopen: boolean; filters: string[];
}
export interface SiteInfo { site: string; visits: number; dwell: number; first: number; last: number; kept: boolean }
export interface VisitInfo { id: number; url: string; title: string; site: string; at: number; icon: string | null }
export interface Found {
  kind: 'go' | 'search' | 'suggest' | 'tab' | 'bookmark' | 'site' | 'past' | 'page' | 'trail';
  title: string; detail: string; url?: string; /** As it was typed: without a scheme, http will do where https does not answer. */ typed?: string; id?: number; at?: number; icon?: string | null;
}
export interface LoginInfo { id: number; origin: string; username: string; used: number | null }
