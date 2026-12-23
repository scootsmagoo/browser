// The shield as an extension of our own. Electron gives extensions no say over requests while the browser itself listens to them, but extensions get along
// with each other, so while one is installed that wants to look at requests, Kudzu looks at them from here. The same engine and lists as in shield.ts.
import { FiltersEngine, Request } from '@ghostery/adblocker';
import { LOCAL, isOwnNetwork, siteOf, takesHints } from '../shared/site.ts';

/** What the browser tells: whether to block, where not to, and the rest of what it does to requests. */
export interface Rules { shield: boolean; open: string[]; gpc: boolean; https: boolean; plain: string[];
  /** Pages that may reach your own network, and those that may not. The others are stopped, and you are asked. */
  reach: string[]; apart: string[];
  /** What the browser says of itself when it goes to a page. */
  hints: Record<string, string> }
/** What is told back, in the order it happened. `others`: what other extensions stopped. */
export type Seen = { tab: number } & ({ left: true } | { reach: true } | { upgraded: string } | { site: string; requests: number; blocked: number; others: number; sent: number; received: number });
export interface GuardBridge { hear(fn: (what: string, value: unknown) => void): void; say(what: string, value?: unknown): void }

type Details = { requestId: string; url: string; type: string; tabId: number; frameId: number; parentFrameId: number; method: string; initiator?: string; fromCache?: boolean; error?: string; redirectUrl?: string;
  requestBody?: { raw?: { bytes?: ArrayBuffer }[]; formData?: Record<string, unknown[]> }; requestHeaders?: { name: string; value?: string }[]; responseHeaders?: { name: string; value?: string }[] };
declare const kudzuGuard: GuardBridge;
declare const chrome: { webRequest: Record<string, { addListener(fn: (d: Details) => unknown, filter: { urls: string[] }, extra?: string[]): void}> };

let engine: FiltersEngine | null = null, rules: Rules = { shield: false, open: [], gpc: false, https: false, plain: [], reach: [], apart: [], hints: {} }, open = new Set<string>(), plain = new Set<string>();
const pages = new Map<number, { url: string; next: string }>(), mine = new Set<string>(), all = { urls: ['<all_urls>'] };

// Told in batches: a page can make hundreds of requests at once.
let seen: Seen[] = [], due = false;
const send = () => { due = false; if (seen.length) kudzuGuard.say('seen', seen); seen = []; };
const tell = (s: Seen) => { seen.push(s); if ('upgraded' in s || 'reach' in s) send(); /* the browser has to know before it can fail */ else if (!due) { due = true; setTimeout(send, 100); } };
const row = (d: Details, r: Partial<{ requests: number; blocked: number; others: number; sent: number; received: number }>) => { const site = siteOf(d.url); if (site) tell({ tab: d.tabId, site, requests: 0, blocked: 0, others: 0, sent: 0, received: 0, ...r }); };

/** The page a request is made for. The browser says where each tab has arrived, but the page's first requests can be here before that; who asks tells them apart. */
function pageOf(d: Details) {
  const page = pages.get(d.tabId), from = d.initiator ?? '';
  if (!page) return '';
  if ((d.type === 'sub_frame' ? d.parentFrameId : d.frameId) === 0 && from.startsWith('http')) {
    if (page.next && new URL(page.next).origin === from) { page.url = page.next; page.next = ''; } else if (!page.url || new URL(page.url).origin !== from) page.url = from + '/';
  }
  return page.url;
}
const size = (b: Details['requestBody']) => b?.raw?.reduce((n, p) => n + (p.bytes?.byteLength ?? 0), 0) ?? Object.entries(b?.formData ?? {}).reduce((n, [k, v]) => n + k.length + String(v).length + 2, 0);

chrome.webRequest.onBeforeRequest!.addListener(d => {
  if (d.tabId < 0) return;
  if (d.type === 'main_frame') {
    const u = new URL(d.url);
    if (rules.https && d.method === 'GET' && u.protocol === 'http:' && !u.port && !LOCAL.test(u.hostname) && !plain.has(u.hostname)) { tell({ tab: d.tabId, upgraded: d.url }); u.protocol = 'https:'; return { redirectUrl: u.href }; }
    tell({ tab: d.tabId, left: true });
    return;
  }
  if (d.initiator?.startsWith('chrome-extension:')) return; // other extensions' pages
  const page = pageOf(d), stop = !!engine && rules.shield && !open.has(siteOf(page)) && engine.match(Request.fromRawDetails({ requestId: d.requestId, tabId: d.tabId, url: d.url, sourceUrl: page, type: d.type as 'script' }));
  const answer = stop && stop.redirect ? { redirectUrl: stop.redirect.dataUrl } : stop && stop.match ? { cancel: true } : undefined;
  // Whoever looks from an extension cannot wait for your answer: it is stopped, and the page has to try again.
  if (!answer && page.startsWith('http') && isOwnNetwork(d.url) && !isOwnNetwork(page) && !isOwnNetwork(d.initiator ?? '')) {
    const { origin } = new URL(page);
    if (!rules.reach.includes(origin)) { mine.add(d.requestId); if (!rules.apart.includes(origin)) tell({ tab: d.tabId, reach: true }); return { cancel: true }; }
  }
  if (answer) mine.add(d.requestId);
  row(d, { requests: 1, blocked: answer ? 1 : 0, sent: size(d.requestBody) });
  return answer;
}, all, ['blocking', 'requestBody']);
chrome.webRequest.onResponseStarted!.addListener(d => { if (d.type === 'main_frame') { const p = pages.get(d.tabId); if (p) p.next = d.url; else pages.set(d.tabId, { url: d.url, next: '' }); } }, all);
chrome.webRequest.onCompleted!.addListener(d => {
  mine.delete(d.requestId);
  if (d.tabId < 0 || d.type === 'main_frame' || d.fromCache) return;
  const received = Number(d.responseHeaders?.find(h => h.name.toLowerCase() === 'content-length')?.value) || 0;
  if (received) row(d, { received });
}, all, ['responseHeaders']);
// Stopped, or given a stand-in, by another extension.
chrome.webRequest.onErrorOccurred!.addListener(d => { if (!mine.delete(d.requestId) && d.tabId >= 0 && d.error === 'net::ERR_BLOCKED_BY_CLIENT') row(d, { blocked: 1, others: 1 }); }, all);
chrome.webRequest.onBeforeRedirect!.addListener(d => { if (d.tabId >= 0 && !mine.has(d.requestId) && /^(data|chrome-extension):/.test(d.redirectUrl ?? '')) row(d, { blocked: 1, others: 1 }); }, all);
chrome.webRequest.onBeforeSendHeaders!.addListener(d => {
  const had = d.requestHeaders ?? [], more = rules.gpc ? [{ name: 'Sec-GPC', value: '1' }] : [];
  if ((d.type === 'main_frame' || d.type === 'sub_frame') && takesHints(d.url)) for (const [name, value] of Object.entries(rules.hints)) if (!had.some(h => h.name.toLowerCase() === name)) more.push({ name, value });
  return more.length ? { requestHeaders: [...had, ...more] } : undefined;
}, all, ['blocking', 'requestHeaders']);

kudzuGuard.hear((what, value) => {
  if (what === 'engine') { try { engine = FiltersEngine.deserialize(value as Uint8Array); } catch (e) { console.error(e); } }
  if (what === 'rules') {
    rules = value as Rules; open = new Set(rules.open); plain = new Set(rules.plain);
  }
  if (what === 'page') { const { tab, url } = value as { tab: number; url: string | null }, p = pages.get(tab); if (url === null) pages.delete(tab); else pages.set(tab, { url, next: p && p.next !== url ? p.next : '' }); }
  if (what === 'heard') kudzuGuard.say('heard', value);
});
kudzuGuard.say('hello');
