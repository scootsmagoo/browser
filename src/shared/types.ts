export interface NodeInfo { id: number; parent: number | null; url: string; title: string; site: string; at: number; dwell: number }
export interface LeafInfo { id: number; node: number | null; awake: boolean; loading: boolean }
/** Every tab has a history that can branch. It is shown as a trail, and shared by several tabs, only when you ask (`tracked`). */
export interface TrailInfo { id: number; title: string; tracked: boolean; nodes: NodeInfo[]; leaves: LeafInfo[] }
export interface LedgerRow { site: string; requests: number; blocked: number; received: number; sent: number }
export interface Changes { since: number; added: string[]; removed: string[] }
export interface Current {
  leaf: number; trail: number; tracked: boolean; url: string; title: string; site: string; host: string; secure: boolean;
  loading: boolean; error: string | null; canBack: boolean; canForward: boolean;
  jar: 'none' | 'throwaway' | 'kept' | 'copy'; guest: string | null; remember: boolean; remembered: number | null; shield: boolean; mods: number;
  ledger: LedgerRow[]; changes: Changes | null;
  logins: { id: number; username: string }[];
  offer: { username: string; update: boolean } | null;
  copyOf: { url: string; at: number } | null;
  zoom: number;
}
export interface State { trails: TrailInfo[]; current: Current | null; kept: string[]; vaultLocked: string | null; overlay: string | null }
export interface SiteInfo { site: string; visits: number; dwell: number; first: number; last: number; kept: boolean }
export interface Found {
  kind: 'go' | 'search' | 'leaf' | 'page' | 'trail' | 'site' | 'past';
  title: string; detail: string; url?: string; id?: number; at?: number;
}
export interface LoginInfo { id: number; origin: string; username: string; used: number | null }
