import type { Look } from './reader.ts';

export const ENGINES: Record<string, { name: string; url: string; suggest?: string }> = {
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s', suggest: 'https://duckduckgo.com/ac/?type=list&q=%s' },
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s', suggest: 'https://suggestqueries.google.com/complete/search?client=firefox&q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s', suggest: 'https://search.brave.com/api/suggest?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s', suggest: 'https://api.bing.com/osjson.aspx?query=%s' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/do/search?q=%s' },
  kagi: { name: 'Kagi', url: 'https://kagi.com/search?q=%s' },
  ecosia: { name: 'Ecosia', url: 'https://www.ecosia.org/search?q=%s' },
  custom: { name: 'Another one', url: '' },
};
export interface Keyword { key: string; name: string; url: string }
export const DEFAULTS = {
  engine: 'duckduckgo', engineUrl: '', suggest: false,
  startup: 'restore' as 'restore' | 'new', newTab: 'garden' as 'garden' | 'plain' | 'picture',
  theme: 'system' as 'system' | 'light' | 'dark', side: 260, bookmarksBar: false,
  forget: true, remember: true, shield: true, thirdParty: true /* blocked; read before the engine starts */, https: true, gpc: true, webrtc: true,
  /** With blockers among the extensions: the shield beside them, or they alone. */
  filter: 'shield' as 'shield' | 'extensions',
  /** Ask the Chrome Web Store for newer versions of extensions, once a day. */
  updateExtensions: true, panel: 380,
  dns: '' as '' | 'cloudflare' | 'quad9' | 'mullvad', savePasswords: true,
  fillForms: true, passkeys: true, vaultMinutes: 10,
  askDownloads: false, downloads: '', sleep: 30, spellcheck: true,
  tiles: true /* the sites you go to most, on a new tab without the road */, offTiles: [] as string[], homeButton: false, home: '' /* empty: the new tab page */,
  uiZoom: 100, zoom: 100, font: 16, minFont: 0, languages: '' /* empty: the system's */,
  /** Keys you changed, by command; '' for none. */
  keys: {} as Record<string, string>,
  /** "w kudzu" looks kudzu up in Wikipedia. */
  keywords: [
    { key: 'w', name: 'Wikipedia', url: 'https://en.wikipedia.org/w/index.php?search=%s' }, { key: 'yt', name: 'YouTube', url: 'https://www.youtube.com/results?search_query=%s' },
    { key: 'g', name: 'Google', url: 'https://www.google.com/search?q=%s' }, { key: 'map', name: 'OpenStreetMap', url: 'https://www.openstreetmap.org/search?query=%s' },
  ] as Keyword[],
  welcomed: false, askedDefault: false,
  reader: { face: 'serif', size: 20, width: 'medium', paper: 'kudzu' } as Look, darkPages: false,
  translate: true, translateTo: '' /* the system's language */, translateNever: [] as string[], translateAlways: [] as string[],
  /** Look once a day whether there is a newer Chromium. */
  updates: true,
};
export type Settings = typeof DEFAULTS;
export const DNS: Record<string, { name: string; url: string }> = {
  cloudflare: { name: 'Cloudflare', url: 'https://cloudflare-dns.com/dns-query' }, quad9: { name: 'Quad9', url: 'https://dns.quad9.net/dns-query' }, mullvad: { name: 'Mullvad', url: 'https://dns.mullvad.net/dns-query' },
};
export function searchUrl(q: string, s: Pick<Settings, 'engine' | 'engineUrl'> = DEFAULTS) {
  const url = s.engine === 'custom' && s.engineUrl.includes('%s') ? s.engineUrl : ENGINES[s.engine]?.url || ENGINES.duckduckgo.url;
  return url.replace('%s', encodeURIComponent(q.trim()));
}
export const languagesOf = (s: Settings) => s.languages.split(/[\s,]+/).filter(l => /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(l)).slice(0, 10);
