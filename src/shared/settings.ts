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
export const DEFAULTS = {
  engine: 'duckduckgo', engineUrl: '', suggest: false,
  startup: 'restore' as 'restore' | 'new', newTab: 'garden' as 'garden' | 'plain',
  theme: 'system' as 'system' | 'light' | 'dark', side: 260, bookmarksBar: false,
  forget: true, remember: true, shield: true, thirdParty: true /* blocked; read before the engine starts */, https: true, gpc: true, webrtc: true,
  /** Who filters requests: Electron lets either the browser or its extensions do it, not both. */
  filter: 'shield' as 'shield' | 'extensions',
  dns: '' as '' | 'cloudflare' | 'quad9' | 'mullvad', savePasswords: true,
  askDownloads: false, downloads: '', sleep: 30, spellcheck: true,
};
export type Settings = typeof DEFAULTS;
export const DNS: Record<string, { name: string; url: string }> = {
  cloudflare: { name: 'Cloudflare', url: 'https://cloudflare-dns.com/dns-query' }, quad9: { name: 'Quad9', url: 'https://dns.quad9.net/dns-query' }, mullvad: { name: 'Mullvad', url: 'https://dns.mullvad.net/dns-query' },
};
export function searchUrl(q: string, s: Pick<Settings, 'engine' | 'engineUrl'> = DEFAULTS) {
  const url = s.engine === 'custom' && s.engineUrl.includes('%s') ? s.engineUrl : ENGINES[s.engine]?.url || ENGINES.duckduckgo.url;
  return url.replace('%s', encodeURIComponent(q.trim()));
}
