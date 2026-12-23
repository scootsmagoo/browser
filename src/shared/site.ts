import { getDomain, parse } from 'tldts';

/** The registrable domain a URL belongs to: the unit that gets one jar. */
export function siteOf(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return getDomain(u.hostname, { allowPrivateDomains: true }) ?? u.hostname;
  } catch { return ''; }
}
export const isWeb = (url: string) => /^https?:\/\//i.test(url);

/** A host as a question names it: a long one is cut in front, where anyone may write anything, and never at the end. */
export const hostName = (url: string) => { const { host } = new URL(url); return host.length > 44 ? '…' + host.slice(-43) : host; };
/** Names of this machine and the network it is on: nothing vouches for them, so https is not expected. */
export const LOCAL = /^(localhost|.*\.localhost|[\d.]+|\[.*\]|[^.]+|.*\.(local|lan|internal|test|home\.arpa))$/i;

/** An address on this computer or on a private network. */
export function isOwnNetwork(url: string) {
  if (!/^(https?|wss?):/.test(url) || !URL.canParse(url)) return false;
  const host = new URL(url).hostname;
  return /^(localhost|.*\.localhost|127\.[\d.]+|0\.0\.0\.0|10\.[\d.]+|192\.168\.[\d.]+|172\.(1[6-9]|2\d|3[01])\.[\d.]+|169\.254\.[\d.]+|\[(::1?|::ffff:(7f|a|c0a8|ac1[0-9a-f]|a9fe).*|f[cd].*|fe[89ab].*)\]|[^.:]+|.*\.(local|lan|internal|home\.arpa))$/i.test(host);
}

/** Chromium says what browser it is only to addresses that are safe to say it to. */
export const takesHints = (url: string) => /^https:|^http:\/\/(localhost|127\.0\.0\.1|[^/:]+\.localhost)[:/]/.test(url);

/** A public suffix there is, or a name used on local networks: "node.js" is a search. */
const known = (host: string) => /\.(local|lan|internal|test|home\.arpa)$/i.test(host) || (p => p.isIcann || p.isPrivate)(parse(host, { allowPrivateDomains: true }));

/** What the user typed, as a URL, or null when it reads like a search. */
export function asUrl(text: string): string | null {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  if (/^view-source:https?:\/\//i.test(t)) return URL.canParse(t.slice(12)) ? t : null;
  if (isWeb(t)) return URL.canParse(t) ? new URL(t).href : null;
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(t)) return null; // javascript:, file:, data: are never typed in by accident
  const host = t.split(/[/?#]/)[0].replace(/:\d+$/, '');
  if (/^(localhost|\d+\.\d+\.\d+\.\d+)$/i.test(host) || (host.includes('.') && !/[^\w.-]|\.\./.test(host) && !/^[\d.]+$/.test(host) && LOCAL.test(host))) return URL.canParse('http://' + t) ? new URL('http://' + t).href : null;
  if (/^[^.\s]+(\.[^.\s]+)+$/.test(host) && known(host) && URL.canParse('https://' + t)) return new URL('https://' + t).href;
  return null;
}
