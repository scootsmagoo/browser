import { isWeb } from './site.ts';

/** An element of an article: name, attributes, what is inside. */
export type Bit = string | [string, Record<string, string>, ...Bit[]];
export interface Article { url: string; title: string; byline: string; lang: string; rtl: boolean; body: Bit[] }
export interface Look { face: 'serif' | 'sans'; size: number; width: 'narrow' | 'medium' | 'wide'; paper: 'kudzu' | 'light' | 'sepia' | 'dark' }

const TAGS = new Set(('p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd blockquote pre figure figcaption table caption thead tbody tfoot tr th td a em strong b i u s small mark sub sup code kbd samp var q cite dfn abbr time del ins ' +
  'br hr wbr img div span ruby rt rp bdi bdo').split(' '));
const VOID = new Set(['br', 'hr', 'wbr', 'img']);
const NUMBER = /^\d{1,5}$/, ID = /^[^\s"'<>&]{1,200}$/, WORD = /^[A-Za-z0-9-]{1,20}$/;
/** What each attribute may say. Anything else an element carried stays behind: no classes, no styles, no handlers. */
const ALLOWED: Record<string, Record<string, (v: string) => boolean>> = {
  '*': { id: v => ID.test(v), lang: v => WORD.test(v), dir: v => /^(ltr|rtl|auto)$/.test(v) },
  a: { href: v => isWeb(v) && URL.canParse(v) || /^mailto:[^\s<>"]+$/i.test(v) || /^#[^\s"<>]{1,200}$/.test(v) },
  img: { src: v => isWeb(v) && URL.canParse(v) || /^data:image\/(png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/.test(v), alt: () => true, width: v => NUMBER.test(v), height: v => NUMBER.test(v) },
  td: { colspan: v => NUMBER.test(v), rowspan: v => NUMBER.test(v) }, th: { colspan: v => NUMBER.test(v), rowspan: v => NUMBER.test(v) }, ol: { start: v => NUMBER.test(v) },
};
const FULL = 1_300_000, DEEP = 60; // the engine takes no address over two megabytes, and this becomes one
const escape = (s: string) => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`).replace(/\0/g, '');
/** The article comes out of a stranger's page and is not to be believed: only known elements with known attributes are written, and text as text. */
export function articleHtml(bits: unknown): { html: string; whole: boolean } {
  let left = FULL, whole = true;
  const put = (s: string) => { left -= Buffer.byteLength(s); return s; };
  const write = (bit: unknown, depth: number): string => {
    if (left <= 0) { whole = false; return ''; }
    if (typeof bit === 'string') return put(escape(bit.slice(0, 200_000)));
    if (!Array.isArray(bit) || typeof bit[0] !== 'string' || depth > DEEP) return '';
    const [tag, given, ...kids] = bit as [string, unknown, ...unknown[]], inside = () => kids.map(k => write(k, depth + 1)).join('');
    if (!TAGS.has(tag)) return inside();
    let attrs = '';
    for (const [name, value] of Object.entries(given && typeof given === 'object' ? given : {})) {
      const ok = (Object.hasOwn(ALLOWED, tag) && Object.hasOwn(ALLOWED[tag], name) ? ALLOWED[tag][name] : undefined) ?? (Object.hasOwn(ALLOWED['*'], name) ? ALLOWED['*'][name] : undefined);
      if (ok && typeof value === 'string' && value.length < 200_000 && ok(value)) attrs += ` ${name}="${escape(value)}"`;
    }
    if (tag === 'img' && !attrs.includes(' src=')) return '';
    if (tag === 'img') attrs += ' loading="lazy" decoding="async"';
    const open = put(`<${tag}${attrs}>`);
    if (VOID.has(tag)) return open;
    const all = open + inside() + put(`</${tag}>`);
    return tag === 'table' ? `<div class="wide" tabindex="0">${all}</div>` : all;
  };
  const html = Array.isArray(bits) ? bits.map(b => write(b, 0)).join('') : '';
  return { html, whole };
}
const words = (bits: unknown): number => { // languages without spaces are counted by the letter, about two to the word
  if (typeof bits === 'string') return (bits.match(/[\p{L}\p{N}]+/gu) ?? []).reduce((n, w) => n + (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(w) ? w.length / 2 : 1), 0);
  return Array.isArray(bits) ? bits.slice(typeof bits[1] === 'object' && !Array.isArray(bits[1]) ? 2 : 0).reduce((n: number, b) => n + words(b), 0) : 0;
};

const APART = new Set('p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd blockquote div br hr'.split(' ')), UNSAID = new Set('table pre figure img sup rt rp'.split(' '));
/** What there is to say of it, in pieces of a few sentences. Tables, code, captions and note numbers are for the eye. */
export function spoken(bits: unknown): string[] {
  const out: string[] = [];
  let line = '';
  const end = () => {
    let piece = '';
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(line.replace(/[\s<>&]+/g, ' ').trim())) { if (piece && piece.length + segment.length > 300) { out.push(piece); piece = ''; } piece += segment; }
    if (/[\p{L}\p{N}]/u.test(piece)) out.push(piece);
    line = '';
  };
  const walk = (bit: unknown, depth: number) => {
    if (typeof bit === 'string') { line += bit; return; }
    if (!Array.isArray(bit) || typeof bit[0] !== 'string' || UNSAID.has(bit[0]) || depth > DEEP) return;
    const apart = APART.has(bit[0]);
    if (apart) end();
    for (const kid of bit.slice(2)) walk(kid, depth + 1);
    if (apart) end();
  };
  if (Array.isArray(bits)) for (const b of bits) walk(b, 0);
  end();
  return out.slice(0, 5000);
}

const PAPER = { light: '#fbfcf9 #1b2b26 #566a62 #d3ddd6 #1f6480 light', sepia: '#f4ead7 #41321f #7a6647 #ddcdb0 #87391c light', dark: '#17211f #d5e0d5 #94a99e #35473f #8cc4db dark' };
/** What the reader's choices make of the page: kept apart from it, so that they can change while it is read. */
export function lookCss(look: Look, dark: boolean) {
  const [ground, ink, soft, line, link, scheme] = PAPER[look.paper === 'kudzu' ? dark ? 'dark' : 'light' : look.paper].split(' ');
  return `:root{color-scheme:${scheme};--ground:${ground};--ink:${ink};--soft:${soft};--line:${line};--link:${link};--size:${look.size}px;--width:${{ narrow: 29, medium: 36, wide: 48 }[look.width]}em;`
    + `--face:${look.face === 'serif' ? "'Source Serif 4','Source Serif Pro',Charter,'Noto Serif','Liberation Serif',Georgia,serif" : "Overpass,'Noto Sans',system-ui,sans-serif"};--lead:${look.face === 'serif' ? 1.62 : 1.66}}`;
}
const CSS = `
html{background:var(--ground);color:var(--ink);font:var(--size)/var(--lead) var(--face);scrollbar-color:var(--line) transparent;-webkit-text-size-adjust:none}
body{margin:0 auto;max-width:var(--width);padding:4.2em 2em 7em;overflow-wrap:break-word;hyphens:auto;text-wrap:pretty;font-kerning:normal}
header{margin-bottom:2.4em;hyphens:none}header p{margin:0;color:var(--soft);font-size:.82em;line-height:1.5}h1{font-size:2.05em;line-height:1.16;font-weight:650;letter-spacing:-.012em;margin:.3em 0 .5em;text-wrap:balance}
article h1,article h2{font-size:1.42em}h2,h3,h4,h5,h6{font-size:1.14em;line-height:1.28;font-weight:650;margin:1.9em 0 .55em;text-wrap:balance;hyphens:none}h4,h5,h6{font-size:1em}
p{margin:0 0 1.05em}a{color:var(--link);text-decoration-thickness:1px;text-underline-offset:.17em;text-decoration-color:color-mix(in srgb,var(--link),transparent 55%)}a:hover{text-decoration-color:currentColor}:focus-visible{outline:2px solid var(--link);outline-offset:2px}
img{max-width:100%;height:auto;border-radius:3px}figure{margin:1.9em 0}figure img,p>img:only-child{display:block;margin-inline:auto}figcaption,caption{color:var(--soft);font-size:.8em;line-height:1.45;margin-top:.6em;text-align:start}
blockquote{margin:1.5em 0;padding-inline-start:1.4em;font-style:italic}blockquote em,blockquote i{font-style:normal}ul,ol{padding-inline-start:1.4em;margin:0 0 1.05em}li{margin:.35em 0}dt{font-weight:650}dd{margin:0 0 .7em 1.4em}
pre,code,kbd,samp{font-family:'Overpass Mono','Noto Sans Mono','DejaVu Sans Mono',monospace;font-size:.86em;hyphens:none}pre{overflow:auto;padding:.9em 1.1em;border:1px solid var(--line);border-radius:6px;line-height:1.5}pre code{font-size:1em}
hr{border:0;border-top:1px solid var(--line);margin:2.4em auto;width:8em}.wide{overflow-x:auto;margin:1.6em 0}table{border-collapse:collapse;font-size:.86em;line-height:1.4;hyphens:none}th,td{border-bottom:1px solid var(--line);padding:.45em .9em .45em 0;text-align:start;vertical-align:top}
sub,sup{line-height:0}small{font-size:.86em}mark{background:color-mix(in srgb,var(--link),transparent 78%);color:inherit}.end{color:var(--soft);font-size:.86em;margin-top:3em}
@media print{html{background:none;color:#000}body{max-width:none;padding:0}}`;
/** The whole document. Nothing in it can run: its policy allows pictures and this one style sheet, and its view has scripts switched off besides. */
export function readerHtml(a: { url: string; title: unknown; byline: unknown; lang: unknown; rtl: unknown; body: unknown }, font: string) {
  const { html, whole } = articleHtml(a.body), minutes = Math.max(1, Math.round(words(a.body) / 230)), text = (v: unknown, most: number) => typeof v === 'string' ? escape(v.replace(/\s+/g, ' ').trim().slice(0, most)) : '';
  const byline = text(a.byline, 200), host = escape(new URL(a.url).host.replace(/^www\./, ''));
  return `<!doctype html><html${typeof a.lang === 'string' && WORD.test(a.lang) ? ` lang="${a.lang}"` : ''}${a.rtl === true ? ' dir="rtl"' : ''}><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src http: https: data:; style-src 'unsafe-inline'; font-src data:">`
    + `<title>${text(a.title, 300)}</title><style>@font-face{font-family:Overpass;src:url(data:font/woff2;base64,${font});font-weight:100 900}${CSS}</style></head><body><header><p>${host}</p><h1>${text(a.title, 300)}</h1><p>${byline ? byline + '. ' : ''}${minutes} minute${minutes === 1 ? '' : 's'} to read</p></header>`
    + `<article>${html}</article>${whole ? '' : '<p class="end">There is more of this than fits here. The rest is on the page itself.</p>'}</body></html>`;
}
