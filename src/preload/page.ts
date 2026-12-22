// Runs in every page, in an isolated world: the page's own scripts cannot see or call any of this. All but `prompt` is for the main frame only.
import { contextBridge, ipcRenderer } from 'electron';
import { Readability, isProbablyReaderable } from '@mozilla/readability';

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
  try { text = readText().slice(0, 400_000); } catch { /* a page that cannot be read is not remembered */ }
  ipcRenderer.send(reply, { text, hasPassword: passwords().some(visible) });
});

// Logins -------------------------------------------------------------------------------------------------------------
const USERISH = 'input:not([type]),input[type=text],input[type=email],input[type=tel],input[type=username]';
function usernameFor(pass: HTMLInputElement | null): HTMLInputElement | null {
  const scope = pass?.form ?? document;
  const fields = [...scope.querySelectorAll<HTMLInputElement>(USERISH)].filter(visible);
  const marked = fields.find(f => /username|email/.test(f.autocomplete));
  if (marked) return marked;
  if (!pass) return fields.find(f => f.type === 'email' || /user|login|email/i.test(f.name + f.id)) ?? null;
  return fields.filter(f => f.compareDocumentPosition(pass) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1) ?? null;
}
function report() {
  const pass = passwords().find(p => p.value);
  const username = usernameFor(pass ?? null)?.value ?? '';
  if (pass) ipcRenderer.send('login-used', { username, password: pass.value });
  else if (username) ipcRenderer.send('login-used', { username }); // the first half of a two-step sign-in
}
if (MAIN) addEventListener('submit', report, true);
if (MAIN) addEventListener('keydown', e => { if (e.isTrusted && e.key === 'Enter' && e.target instanceof HTMLInputElement) report(); }, true);
if (MAIN) addEventListener('click', e => {
  if (e.isTrusted && (e.target as Element).closest?.('button,[role=button],input[type=submit]')) report();
}, true);

if (MAIN) ipcRenderer.on('fill', (_e, login: { origin: string; username: string; password: string }) => {
  if (location.origin !== login.origin) return;
  const set = (field: HTMLInputElement | null | undefined, value: string) => {
    if (!field) return;
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const pass = passwords().find(visible);
  set(usernameFor(pass ?? null), login.username);
  set(pass, login.password);
});

// Electron has no window.prompt. The page waits while the browser asks. ------------------------------------------------
contextBridge.executeInMainWorld({
  func: (ask: (text: string, value: string) => string | null) => {
    const prompt = { prompt(text = '', value = '') { return ask(String(text), String(value)); } }.prompt;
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
