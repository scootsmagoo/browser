// Runs in every page, in an isolated world: the page's own scripts cannot see or call any of this. `prompt`, forms.ts and passkeys.ts are for every frame, the rest for the main one only.
import { contextBridge, ipcRenderer } from 'electron';
import { Readability, isProbablyReaderable } from '@mozilla/readability';
import './chrome.ts';
import './media.ts';
import './forms.ts';
import './passkeys.ts';
import './reading.ts';
import { ownWords } from './translating.ts';

const MAIN = process.isMainFrame;
const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,td,th,dt,dd,figcaption';

function readText(): string {
  if (isProbablyReaderable(document)) {
    const article = new Readability(document.cloneNode(true) as Document).parse();
    if (article?.content) {
      const doc = new DOMParser().parseFromString(article.content, 'text/html');
      const parts = [...doc.querySelectorAll(BLOCKS)].filter(e => !e.querySelector(BLOCKS)).map(e => e.textContent!.replace(/\s+/g, ' ').trim());
      const text = parts.filter(Boolean).join('\n');
      if (text.length > 200) return text;
    }
  }
  return document.body?.innerText ?? '';
}
const passwords = () => [...document.querySelectorAll<HTMLInputElement>('input[type=password]')];
const visible = (e: Element) => e.getClientRects().length > 0;

if (MAIN) ipcRenderer.on('extract', (_e, reply: string) => {
  let text = '';
  try { text = ownWords(readText).slice(0, 400_000); } catch { /* a page that cannot be read is not remembered */ }
  ipcRenderer.send(reply, { text, hasPassword: passwords().some(visible) });
});

// Electron has no window.prompt. The page waits while the browser asks. ------------------------------------------------
contextBridge.executeInMainWorld({
  func: (ask: (text: string, value: string) => string | null) => {
    const prompt = new Proxy(window.prompt, { apply: (_f, _self, [text = '', value = '']) => ask(String(text), String(value)) });
    Object.defineProperty(window, 'prompt', { value: prompt, writable: true, configurable: true, enumerable: true });
  },
  args: [(text: string, value: string) => ipcRenderer.sendSync('prompt', text, value) as string | null],
});

// Half-written forms keep a leaf awake -------------------------------------------------------------------------------
let dirty = false;
if (MAIN) addEventListener('input', e => { if (e.isTrusted && !dirty) { dirty = true; ipcRenderer.send('dirty'); } }, true);

// "Remove this for good" ----------------------------------------------------------------------------------------------
function selectorFor(el: Element): string {
  const steady = (c: string) => c.length > 2 && c.length < 40 && !/\d{3,}|^(css|sc|jsx)-|[A-Za-z0-9]{12,}$/.test(c);
  const path: string[] = [];
  for (let e: Element | null = el; e && e !== document.documentElement && e !== document.body; e = e.parentElement) {
    if (e.id && steady(e.id)) { path.unshift('#' + CSS.escape(e.id)); break; }
    const classes = [...e.classList].filter(steady).slice(0, 3).map(c => '.' + CSS.escape(c)).join('');
    let step = e.localName + classes;
    const twins = [...(e.parentElement?.children ?? [])].filter(s => s.matches(step));
    if (!classes && twins.length > 1) step += `:nth-of-type(${[...e.parentElement!.children].filter(s => s.localName === e!.localName).indexOf(e) + 1})`;
    path.unshift(step);
    if (classes && document.querySelectorAll(path.join(' > ')).length === 1) break;
  }
  return path.join(' > ');
}
if (MAIN) addEventListener('contextmenu', e => {
  if (!(e.target instanceof Element)) return;
  try { ipcRenderer.send('pointed', selectorFor(e.target)); } catch { /* odd markup: the menu simply lacks the entry */ }
}, true);
