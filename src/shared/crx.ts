// The pure parts of extension support: match patterns, shortcuts, and what a manifest asks for in plain words.
export interface Manifest {
  manifest_version: number; name: string; version: string; short_name?: string; description?: string; key?: string; default_locale?: string; homepage_url?: string; update_url?: string;
  permissions?: string[]; optional_permissions?: string[]; host_permissions?: string[]; optional_host_permissions?: string[];
  background?: { service_worker?: string; scripts?: string[]; page?: string }; content_scripts?: { matches?: string[]; js?: string[] }[]; icons?: Record<string, string>;
  options_ui?: { page: string }; options_page?: string; side_panel?: { default_path?: string }; commands?: Record<string, any>; declarative_net_request?: { rule_resources?: { id: string; enabled: boolean; path: string }[] };
  action?: any; browser_action?: any; page_action?: any; theme?: unknown; app?: unknown; devtools_page?: string;
}

const PATTERN = /^(\*|https?|file|ftp|chrome-extension):\/\/(\*|(?:\*\.)?[^/*:]+|)(?::(\*|\d+))?(\/.*)$/;
const ALL = '<all_urls>';
const cache = new Map<string, RegExp>();
/** Text where * stands for anything and, in script globs, ? for one character. */
const glob = (pattern: string, text: string, one = true) => {
  const key = (one ? '?' : '*') + pattern;
  let r = cache.get(key);
  if (!r) { if (cache.size > 5000) cache.clear(); cache.set(key, r = new RegExp(`^${pattern.replace(/[\\^$+.()|[\]{}]/g, '\\$&').replace(/\?/g, one ? '.' : '\\?').replace(/\*/g, '.*')}$`, 's')); }
  return r.test(text);
};
const host = (want: string, have: string) => want === '*' || want === have || (want.startsWith('*.') && (have === want.slice(2) || have.endsWith(want.slice(1))));

/** Whether a URL fits one of Chrome's match patterns, such as *://*.example.com/*. */
export function inPattern(pattern: string, url: string) {
  let u: URL; try { u = new URL(url); } catch { return false; }
  const scheme = u.protocol.slice(0, -1);
  if (pattern === ALL) return /^(https?|file|ftp)$/.test(scheme);
  const [, s, h, port, path] = PATTERN.exec(pattern) ?? [];
  return !!s && (s === '*' ? /^https?$/.test(scheme) : s === scheme) && host(h!, u.hostname) && (!port || port === '*' || port === (u.port || (scheme === 'https' ? '443' : '80'))) && glob(path!, u.pathname + u.search, false);
}
inPattern.glob = (pattern: string, text: string) => glob(pattern, text);
inPattern.is = (pattern: string) => pattern === ALL || PATTERN.test(pattern);
/** Whether everything `b` reaches is reached by `a` too. */
inPattern.covers = (a: string, b: string) => {
  if (a === b || a === ALL) return true;
  const x = PATTERN.exec(a), y = PATTERN.exec(b === ALL ? '*://*/*' : b);
  return !!x && !!y && b !== ALL && (x[1] === '*' ? /^(\*|https?)$/.test(y[1]!) : x[1] === y[1]) && host(x[2]!, y[2]!.replace(/^\*\./, '')) && (!y[2]!.startsWith('*') || x[2]!.startsWith('*')) && (x[4] === '/*' || x[4] === y[4]);
};
export const inPatterns = (patterns: string[], url: string) => patterns.some(p => inPattern(p, url));

/** The sites a manifest gives its extension's own code. Before version 3 they stood among the permissions. */
export const hostsOf = (m: Manifest) => [...m.host_permissions ?? [], ...(m.manifest_version < 3 ? m.permissions ?? [] : []).filter(inPattern.is)];

const WORDS: Record<string, string> = {
  tabs: 'See the addresses and titles of your tabs', webNavigation: 'See which pages you visit', cookies: 'Read and change cookies on the sites it can reach', downloads: 'Download files',
  clipboardRead: 'Read what you copy', clipboardWrite: 'Change what you copy', notifications: 'Show notifications', geolocation: 'Know where you are', management: 'See your other extensions',
  userScripts: 'Run scripts from elsewhere on the sites it can reach', declarativeNetRequest: 'Block or change what pages load', proxy: 'Change how you connect', privacy: 'Change privacy settings', history: 'Read and change your history', bookmarks: 'Read and change your bookmarks', nativeMessaging: 'Talk to programs on this computer', 'debugger': 'Control pages through the debugger',
};
/** What installing an extension allows it, for the person who is asked. */
export function asked(m: Manifest): string[] {
  const permissions = m.permissions ?? [], hosts = [...hostsOf(m), ...(m.content_scripts ?? []).flatMap(c => c.matches ?? [])];
  const everywhere = hosts.some(h => h === ALL || /^(\*|https?):\/\/\*(:\*)?\//.test(h)), out: string[] = [];
  if (everywhere) out.push('Read and change everything on every site you visit');
  else if (permissions.includes('activeTab')) out.push('Read and change every site you visit. (It asks only for the page where you press its button, but Kudzu cannot hold it to that.)');
  else if (hosts.length) {
    const names = [...new Set(hosts.map(h => PATTERN.exec(h)?.[2]?.replace(/^\*\./, '')).filter(Boolean))];
    out.push(`Read and change your data on ${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more sites` : ''}`);
  }
  for (const p of permissions) if (WORDS[p]) out.push(WORDS[p]);
  return out;
}

const NAMES: Record<string, string> = { ',': 'Comma', '.': 'Period', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', ' ': 'Space' };
/** "ctrl + shift+y" as "Ctrl+Shift+Y"; nothing for media keys and the like. */
export function keysOf(text?: string) {
  const parts = (text ?? '').split('+').map(p => p.trim()).filter(Boolean), key = parts.pop() ?? '';
  const mods = parts.map(p => ({ ctrl: 'Ctrl', control: 'Ctrl', macctrl: 'Ctrl', alt: 'Alt', option: 'Alt', shift: 'Shift', command: 'Meta', search: 'Meta' })[p.toLowerCase()] ?? '');
  if (mods.includes('') || !/^([A-Za-z0-9]|F\d{1,2}|Comma|Period|Home|End|PageUp|PageDown|Space|Insert|Delete|Up|Down|Left|Right)$/.test(key) || (!mods.length && !/^F\d/.test(key))) return '';
  return [...['Ctrl', 'Alt', 'Shift', 'Meta'].filter(m => mods.includes(m)), key.length === 1 ? key.toUpperCase() : key].join('+');
}
/** By the physical key, so that Shift and other layouts do not get in the way. */
export function pressed(keys: string, i: { control: boolean; alt: boolean; shift: boolean; meta: boolean; key: string; code: string }) {
  const name = /^(?:Key|Digit)(\w)$/.exec(i.code)?.[1] ?? NAMES[i.key] ?? i.key;
  return keys === [i.control && 'Ctrl', i.alt && 'Alt', i.shift && 'Shift', i.meta && 'Meta', name].filter(Boolean).join('+');
}
