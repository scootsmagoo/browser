// Runs in every frame, in the isolated world: which field is being used and where it is, what was typed at a sign-in, and filling in what was picked.
// The browser decides what is offered and whether; this side only fills fields that a person can see.
import { ipcRenderer } from 'electron';
import type { Asked, Purpose, Values } from '../shared/forms.ts';
import { MONTHS, regionNames } from '../shared/places.ts';

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const wasPassword = new WeakSet<Element>(); // "show the password" turns the field into a text field
const isInput = (e: unknown): e is HTMLInputElement => e instanceof HTMLInputElement;
const isPassword = (e: Element): e is HTMLInputElement => { if (isInput(e) && e.type === 'password') wasPassword.add(e); return wasPassword.has(e); };
const isField = (e: unknown): e is Field => isInput(e) || e instanceof HTMLSelectElement || e instanceof HTMLTextAreaElement;
const isText = (e: Element): e is HTMLInputElement => isInput(e) && /^(text|email|tel|url|number)$/.test(e.type) && !isPassword(e);
const above = (e: Element): Element | null => e.assignedSlot ?? e.parentElement ?? (e.getRootNode() as ShadowRoot).host ?? null;

/** Every field under a root, in reading order, open shadow roots included. */
function fieldsIn(root: ParentNode, out: Field[] = []): Field[] {
  for (const e of root.querySelectorAll('*')) {
    if (isField(e)) out.push(e);
    if (e.shadowRoot) fieldsIn(e.shadowRoot, out);
  }
  return out;
}
/** Whether a person could see it, or scroll to it. */
function shown(e: Element): boolean {
  const r = e.getBoundingClientRect(), page = document.scrollingElement ?? document.documentElement;
  if (r.width < 8 || r.height < 8 || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false;
  if (r.right + scrollX <= 4 || r.bottom + scrollY <= 4 || r.left + scrollX >= Math.max(page.scrollWidth, innerWidth) - 4 || r.top + scrollY >= Math.max(page.scrollHeight, innerHeight) - 4) return false;
  let opacity = 1, cut = false;
  for (let p: Element | null = e; p; p = above(p)) {
    const s = getComputedStyle(p), b = p.getBoundingClientRect();
    opacity *= +s.opacity;
    if (s.clipPath !== 'none' || s.clip !== 'auto' || s.maskImage !== 'none') cut = true;
    if (p !== e && p !== document.body && p !== document.documentElement && s.overflow !== 'visible' && (b.width < 8 || b.height < 8 || /hidden|clip/.test(s.overflow) && (r.left >= b.right || r.right <= b.left || r.top >= b.bottom || r.bottom <= b.top))) return false;
  }
  if (opacity < .15) return false;
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  if (cut) return x > 0 && y > 0 && x < innerWidth && y < innerHeight && (e.getRootNode() as Document).elementsFromPoint(x, y).includes(e); // cut to a shape: only what is under the pointer there counts
  return true;
}
const usable = (f: Field) => !f.disabled && !(f as HTMLInputElement).readOnly && shown(f);

// What a field is for ----------------------------------------------------------------------------------------------------
const tokens = (f: Field) => (f.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/);
function words(f: Field) {
  const by = f.getAttribute('aria-labelledby')?.split(/\s+/).map(id => (f.getRootNode() as Document).getElementById?.(id)?.textContent ?? '').join(' ') ?? '';
  return [f.name, f.id, (f as HTMLInputElement).placeholder, f.getAttribute('aria-label'), by, f.labels?.[0]?.textContent].map(s => (s ?? '').slice(0, 80)).join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.[\]]+/g, ' ').toLowerCase();
}
const CODE = /\b(cvc|cvv|csc|cvn|security code|verification|one time|otp|2fa|mfa|totp|captcha|pin code)\b/;
const USER = /user|log ?in|sign ?in|e-?mail|account|phone|identifier|member|benutzer|anmelde|usuario|correo|identifiant/;
const SIGN_IN = /log[ -]?in|sign[ -]?in|log[ -]?on|anmelden|einloggen|connexion|iniciar sesi|acceder|accedi/i, SIGN_UP = /sign[ -]?up|regist|create (an |your )?account|join|new account|konto erstellen|inscri|crear cuenta/i;
/** What stands on and around a form, to tell signing in from signing up. */
function about(f: Field) {
  const form = f.form ?? f.closest('section,main,[role=dialog],div[class*=form i]'), buttons = [...(form ?? document).querySelectorAll('button,input[type=submit],h1,h2,h3,legend')].slice(0, 12).map(b => b.textContent || (b as HTMLInputElement).value || '');
  return [form?.id, form?.getAttribute('name'), form?.getAttribute('class'), form?.getAttribute('action'), location.pathname, ...buttons].map(s => (s ?? '').slice(0, 80)).join(' ');
}
interface Group { all: Field[]; user: HTMLInputElement | null; pass: HTMLInputElement[]; now: HTMLInputElement | null; fresh: HTMLInputElement[] }
/** The fields that belong together with this one at a sign-in. Pages without forms, or with one form around everything, are cut where a name follows a password. */
function groupOf(f: Field, among?: Field[]): Group {
  let all = among;
  if (!all) {
    let root: ParentNode | null = f.form;
    for (let e: Element | null = f; !root && e; e = above(e)) if (e instanceof HTMLFormElement) root = e;
    all = fieldsIn(root ?? document);
    if (root && !all.some(e => e !== f && (isText(e) || isPassword(e)))) all = fieldsIn(document);
  }
  all = all.filter(e => e === f || (isText(e) || isPassword(e)) && shown(e));
  const parts: Field[][] = [[]];
  for (const e of all) {
    const part = parts.at(-1)!;
    if (!isPassword(e) && part.length && isPassword(part.at(-1)!)) parts.push([e]); else part.push(e);
  }
  const mine = parts.find(p => p.includes(f)) ?? [f], pass = mine.filter(isPassword).filter(p => !CODE.test(words(p))), texts = mine.filter(isText);
  const user = texts.find(t => /username|email/.test(t.autocomplete)) ?? (pass.length ? texts.filter(t => !CODE.test(words(t))).at(-1) : texts.find(t => USER.test(words(t)))) ?? null;
  const said = (p: Field, what: string) => tokens(p).includes(what), old = (p: Field) => said(p, 'current-password') || !said(p, 'new-password') && /\b(old|current|existing|altes|aktuelles|actuel|actual)\b/.test(words(p));
  let now: HTMLInputElement | null = null, fresh: HTMLInputElement[] = [];
  if (pass.some(p => said(p, 'new-password'))) { fresh = pass.filter(p => said(p, 'new-password')); now = pass.find(p => !fresh.includes(p)) ?? null; }
  else if (pass.length > 1) { now = pass.length > 2 ? pass.find(old) ?? pass[0] : old(pass[0]) ? pass[0] : null; fresh = pass.filter(p => p !== now); }
  else if (pass.length) { const a = about(pass[0]); if (!said(pass[0], 'current-password') && !SIGN_IN.test(a) && (SIGN_UP.test(a) || /\b(new|create|choose|neues)\b/.test(words(pass[0])))) fresh = pass; else now = pass[0]; }
  return { all: mine, user, pass, now, fresh };
}
const PURPOSES: [Purpose, RegExp][] = [
  ['cc-number', /card ?(number|no|num)\b|cc ?(num|no)|\bpan\b|kartennummer|num[eé]ro de (la )?(carte|tarjeta)/], ['cc-exp-month', /(exp|card|cc|valid).*(month|\bmm\b)(?!.*(yy|year))/], ['cc-exp-year', /(exp|card|cc|valid).*(year|\byy)(?!.*(mm|month))/], ['cc-exp', /expir|exp ?date|\bmm ?\/ ?yy|valid (thru|until)|g[uü]ltig/],
  ['cc-name', /(name|holder).*card|card ?(holder)?.*name|cc ?name|karteninhaber/], ['email', /e-?mail|correo/], ['tel', /phone|mobile|\btel\b|cell|telefon/], ['given-name', /first ?name|given|\bfname|vorname|pr[eé]nom/], ['family-name', /last ?name|surname|family|\blname|nachname|apellido/],
  ['organization', /company|organi[sz]ation|\bfirma|business name/], ['address-line2', /address ?(line)? ?2|\bapt\b|suite|\bunit\b|apartment/], ['address-line1', /address ?(line)? ?1|street|stra(ss|ß)e|\baddress\b|adresse|direcci/], ['address-level2', /\bcity|town|locality|suburb|\bort\b|stadt|ville|ciudad/],
  ['postal-code', /\bzip|postal|post ?code|\bplz\b|c[oó]digo postal/], ['address-level1', /\bstate|province|region|county|bundesland/], ['country', /country|\bland\b|pays|pa[ií]s/], ['name', /(full|your|recipient|contact) ?name|^\s*name\b|\bname\s*$/],
];
const ALIAS: Record<string, Purpose> = { 'street-address': 'street-address', 'country-name': 'country', 'tel-national': 'tel', 'cc-given-name': 'cc-name' };
function purposeOf(f: Field, others: () => number): Purpose | null {
  if (isPassword(f) || isInput(f) && !/^(text|email|tel|number|month|)$/.test(f.type)) return null;
  for (const t of tokens(f)) { const p = ALIAS[t] ?? PURPOSES.find(([p]) => p === t)?.[0]; if (p) return p; if (/^(cc-csc|one-time-code|username|cc-type)$/.test(t)) return null; }
  const w = words(f);
  if (CODE.test(w) || /search|coupon|promo|gift|subject|nick|user ?name|filter|quantity/.test(w)) return null;
  const guess = PURPOSES.find(([, r]) => r.test(w))?.[0] ?? null;
  return guess && (guess === 'email' && isInput(f) && f.type === 'email' || others() > 2) ? guess : null; // one word alone proves little
}
/** The fields of an address or a card around this one, with what each is for. */
function purposes(f: Field): Map<Field, Purpose> {
  const near = fieldsIn(f.form ?? document).filter(e => e === f || usable(e)), guesses = new Set(near.filter(e => !isPassword(e)).map(e => purposeOf(e, () => 9)).filter(Boolean)).size, out = new Map<Field, Purpose>();
  for (const e of near) { const p = purposeOf(e, () => guesses); if (p) out.set(e, p); }
  return out;
}

// The list under a field ---------------------------------------------------------------------------------------------------
let open: { id: number; field: Field; rect: string; timer: number } | null = null, asked: Field | null = null, count = 0, busy = false, tabbedAt = 0;
const target = (e: Event) => { const t = e.composedPath()[0]; return isField(t) ? t : null; };
const place = (f: Element) => { const r = f.getBoundingClientRect(), v = process.isMainFrame ? visualViewport : null, k = v?.scale ?? 1; return { x: (r.x - (v?.offsetLeft ?? 0)) * k, y: (r.y - (v?.offsetTop ?? 0)) * k, width: r.width * k, height: r.height * k }; };
function look(f: Field): Omit<Asked, 'id' | 'rect'> | null {
  if (!usable(f)) return null;
  if (isPassword(f) && CODE.test(words(f)) || tokens(f).includes('one-time-code')) return null;
  const g = groupOf(f), has = { user: !!g.user && usable(g.user), pass: !!g.now && usable(g.now) }, passkey = tokens(f).includes('webauthn'), t = tokens(f);
  const what = { typed: f.value.slice(0, 200), name: (g.user?.value ?? '').slice(0, 300), has, max: 99, sure: true, purposes: [] as Purpose[], passkey };
  if (isPassword(f)) return g.fresh.includes(f) ? { ...what, kind: 'new', max: Math.min(...g.fresh.map(p => p.maxLength).filter(n => n > 0), 99), sure: t.includes('new-password') || g.fresh.length > 1 } : { ...what, kind: 'pass' };
  const map = purposes(f), mine = map.get(f), signsIn = () => { const a = about(f); return SIGN_IN.test(a) && !SIGN_UP.test(a) && USER.test(words(f)); };
  if (isText(f) && (t.includes('username') && (g.now || !g.pass.length) || g.user === f && (g.now || !g.pass.length && signsIn()))) return { ...what, kind: 'user', purposes: mine === 'email' ? ['email'] : [] };
  if (!mine) return passkey ? { ...what, kind: 'user' } : null;
  const card = mine.startsWith('cc-');
  return { ...what, kind: card ? 'card' : 'address', purposes: [mine, ...new Set([...map.values()].filter(p => p !== mine && p.startsWith('cc-') === card))] };
}
function ask(f: Field) {
  const what = look(f);
  if (!what) return shut();
  if (open) clearInterval(open.timer);
  const rect = place(f);
  asked = f;
  open = { id: ++count, field: f, rect: JSON.stringify(rect), timer: window.setInterval(follow, 200) };
  ipcRenderer.send('forms-ask', { ...what, id: open.id, rect } satisfies Asked);
}
function shut() { if (!open) return; clearInterval(open.timer); ipcRenderer.send('forms-shut', open.id); open = null; }
/** The page may move the field, or take it away, while the list is up. */
function follow() {
  if (!open) return;
  if (!open.field.isConnected || !usable(open.field) || deepFocus() !== open.field) return shut();
  const rect = place(open.field), now = JSON.stringify(rect);
  if (now !== open.rect) { open.rect = now; ipcRenderer.send('forms-moved', open.id, rect); }
}
function deepFocus() { let e = document.activeElement; while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement; return e; }

addEventListener('keydown', e => {
  if (!e.isTrusted) return;
  if (e.key === 'Tab') tabbedAt = Date.now();
  const f = target(e);
  if (f && !open && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !(f instanceof HTMLSelectElement) && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) ask(f);
}, true);
addEventListener('focusin', e => { const f = target(e); if (!busy && e.isTrusted && f && Date.now() - tabbedAt < 400 && !(f instanceof HTMLSelectElement)) ask(f); }, true);
addEventListener('focusout', () => { if (open) setTimeout(() => { if (open && deepFocus() !== open.field) shut(); }); }, true);
addEventListener('scroll', () => { if (open) shut(); }, { capture: true, passive: true });
addEventListener('pagehide', () => shut());

// What was typed at a sign-in ------------------------------------------------------------------------------------------------
let last: { pass: HTMLInputElement; at: number } | null = null, edited: HTMLInputElement | null = null, sent: Field | null = null, typedIn: Field | null = null, reportedAt = 0;
const valuesOf = (map: Map<Field, Purpose>) => { const v: Values = {}; for (const [f, p] of map) if (f.value) v[p] = p === 'cc-number' ? (v[p] ?? '') + f.value : v[p] ?? (f instanceof HTMLSelectElement && p === 'country' ? f.value || f.selectedOptions[0]?.text : f.value).slice(0, 200); return v; };
function report(from: Element | null) {
  const every = fieldsIn(document), form = from?.closest('form') ?? (from as Field | null)?.form ?? null, filled = every.filter(isPassword).filter(p => p.value && !CODE.test(words(p)));
  const pass = filled.find(p => p === from) ?? filled.find(p => form && p.form === form) ?? (edited && filled.includes(edited) ? edited : null) ?? filled.find(shown) ?? filled[0];
  if (pass && (!form || !pass.form || pass.form === form || !fieldsIn(form).some(isText))) {
    if (last?.pass === pass && Date.now() - last.at < 1500) return; // the page may scramble it on its way out
    last = { pass, at: Date.now() };
    const g = groupOf(pass, every.filter(e => !pass.form || e.form === pass.form)), fresh = g.fresh.filter(p => p.value), changing = !!g.now?.value && fresh.length > 0;
    if (fresh.length > 1 && new Set(fresh.map(p => p.value)).size > 1) return; // the page will say that the two are not the same
    // The second step of a sign-in often keeps the name in a field out of sight.
    const name = g.user?.value || every.find(e => isInput(e) && e.value && (tokens(e).includes('username') || e.type === 'hidden' && e.form === pass.form && /^(user(name)?|e-?mail|login|identifier)$/i.test(e.name)))?.value || '';
    reportedAt = Date.now();
    ipcRenderer.send('login-used', { username: name.slice(0, 300), password: (fresh[0] ?? pass).value.slice(0, 1000), ...(changing ? { old: g.now!.value.slice(0, 1000) } : {}), fresh: fresh.length > 0 });
    return;
  }
  const focused = deepFocus(), near = isField(from) ? from : (form && fieldsIn(form).find(f => f.value && usable(f))) || (isField(focused) ? focused : typedIn?.isConnected ? typedIn : null);
  if (!near || isInput(near) && !isText(near)) return;
  const map = purposes(near), values = valuesOf(map);
  if (values['cc-number'] || values['postal-code'] && values['address-level2']) { sent = near; ipcRenderer.send('forms-sent', values); }
  const user = every.length < 400 && isText(near) ? groupOf(near).user : null;
  if (user?.value && !values['cc-number']) ipcRenderer.send('login-used', { username: user.value.slice(0, 300) }); // the first half of a two-step sign-in
}
const NOT = /cancel|close|forgot|show|hide|reveal|toggle|abbrechen/i, SENDS = /log|sign|continue|next|submit|save|change|update|create|weiter|anmelden/i;
addEventListener('submit', e => report(e.target as Element), true);
addEventListener('keydown', e => { const f = target(e); if (e.isTrusted && e.key === 'Enter' && f && isInput(f)) report(f); }, true);
addEventListener('click', e => {
  if (!e.isTrusted) return;
  const path = e.composedPath().filter(n => n instanceof Element), f = target(e), b = path.find(n => n.matches('button,[role=button],input[type=submit],input[type=image]'));
  if (f && !(f instanceof HTMLSelectElement) && !(isInput(f) && /submit|image|button|checkbox|radio/.test(f.type))) { if (open?.field !== f) ask(f); return; }
  if (b) { const says = [b.textContent, b.getAttribute('aria-label'), (b as HTMLInputElement).value, b.className, b.id].join(' '); if (!NOT.test(says) || SENDS.test(b.textContent ?? '')) report(b); }
  else if (reportedAt && path.some(n => n.matches('a[href]'))) ipcRenderer.send('forms-again'); // going elsewhere
}, true);
addEventListener('input', e => {
  const f = target(e);
  if (busy || !e.isTrusted || !f || !isInput(f)) return;
  if (isPassword(f)) edited = f; else typedIn = f;
  if (reportedAt && Date.now() - reportedAt > 300 && (isPassword(f) || isText(f))) { reportedAt = 0; ipcRenderer.send('forms-again'); }
  if (isPassword(f) && f.value) shut(); else if (asked === f || isPassword(f)) ask(f);
}, true);

// Filling in ---------------------------------------------------------------------------------------------------------------
/** As if it had been typed, so that whatever the page is built with hears of it. */
function set(f: HTMLInputElement | HTMLTextAreaElement, value: string) {
  if (!usable(f)) return;
  f.focus(); f.select();
  const plain = (s: string) => s.replace(/[\s\-/()]/g, '');
  if (!document.execCommand('insertText', false, value) || plain(f.value) !== plain(value) && isPassword(f)) {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f), 'value')!.set!.call(f, value);
    f.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  }
  f.dispatchEvent(new Event('change', { bubbles: true }));
}
function choose(f: HTMLSelectElement, wanted: string[]) {
  const low = wanted.filter(Boolean).map(w => w.toLowerCase()), at = [...f.options].findIndex(o => low.includes(o.value.trim().toLowerCase()) || low.includes(o.text.trim().toLowerCase()));
  if (at < 0 || !usable(f)) return;
  f.selectedIndex = at;
  f.dispatchEvent(new Event('input', { bubbles: true, composed: true })); f.dispatchEvent(new Event('change', { bubbles: true }));
}
const two = (n: string) => n.padStart(2, '0');
function fillParts(map: Map<Field, Purpose>, v: Values) {
  const numbers = [...map].filter(([, p]) => p === 'cc-number').map(([f]) => f as HTMLInputElement);
  for (const [f, p] of map) {
    let text = v[p] ?? '';
    const month = v['cc-exp-month'] ?? '', year = v['cc-exp-year'] ?? '', long = isInput(f) && (f.maxLength >= 7 || /y{4}|j{4}|a{4}/i.test(f.placeholder));
    if (p === 'cc-exp' && month) text = isInput(f) && f.type === 'month' ? `${year}-${two(month)}` : `${two(month)}/${long && !/\byy\b/i.test((f as HTMLInputElement).placeholder) ? year : year.slice(2)}`;
    if (p === 'cc-number' && numbers.length > 1) { const n = numbers.indexOf(f as HTMLInputElement); text = text.slice(n * 4, n === numbers.length - 1 ? undefined : n * 4 + 4); }
    if (p === 'street-address' && isInput(f)) text = text.replace(/\n/g, ', ');
    if (!text) continue;
    if (f instanceof HTMLSelectElement) {
      if (p === 'country') choose(f, regionNames(text)); else if (p === 'address-level1') choose(f, [text, ...regionNames(text, v.country)]);
      else if (p === 'cc-exp-month') choose(f, [two(text), String(+text), MONTHS[+text - 1], MONTHS[+text - 1]?.slice(0, 3), `${two(text)} - ${MONTHS[+text - 1]}`]);
      else choose(f, p === 'cc-exp-year' ? [text, text.slice(2)] : [text]);
    } else if (p === 'country') set(f, f.maxLength === 2 ? text : regionNames(text)[1] ?? text);
    else set(f, p === 'cc-exp-month' ? two(text) : p === 'cc-exp-year' && isInput(f) && f.maxLength > 0 && f.maxLength < 4 ? text.slice(2) : text);
  }
}
/** The browser has put the list away. */
ipcRenderer.on('forms-shut', (_e, id: number) => { if (open?.id === id) { clearInterval(open.timer); open = null; } });
ipcRenderer.on('forms-fill', (_e, o: { id: number | null; origin: string; login?: { username: string; password: string }; fresh?: string; values?: Values }) => {
  if (location.origin !== o.origin) return;
  let f: Field | null | undefined = o.id === null ? null : open?.id === o.id ? open.field : null;
  if (o.id !== null && !f) return;
  shut();
  if (!f) { const all = fieldsIn(document).filter(usable); f = all.find(p => isPassword(p) && !CODE.test(words(p)) && groupOf(p).now === p) ?? all.find(t => isText(t) && look(t)?.kind === 'user'); }
  if (!f?.isConnected || !usable(f)) return;
  busy = true;
  try {
    const g = groupOf(f);
    if (o.login) {
      const { username, password } = o.login;
      if (username && g.user && g.user.value !== username) { set(g.user, username); typedIn = g.user; }
      if (g.now && password) { set(g.now, password); edited = g.now; }
    } else if (o.fresh !== undefined) { for (const p of g.fresh) set(p, o.fresh); edited = g.fresh[0] ?? null; }
    else if (o.values) { const map = purposes(f), mine = map.get(f)?.startsWith('cc-'); fillParts(new Map([...map].filter(([, p]) => p.startsWith('cc-') === mine)), o.values); }
  } finally { busy = false; }
});

// Questions from the browser --------------------------------------------------------------------------------------------------
const ANSWERS: Record<string, (arg: any) => unknown> = {
  /** Where the nth frame of this document is, if it can be seen. */
  where: (n: number) => {
    const all = (root: ParentNode): Element[] => [...root.querySelectorAll('*')].flatMap(e => [...(e.matches('iframe,frame,object,embed') ? [e] : []), ...(e.shadowRoot ? all(e.shadowRoot) : [])]);
    const e = all(document).find(e => (e as HTMLIFrameElement).contentWindow === window[n]);
    if (!e || !shown(e)) return null;
    const { x, y, width, height } = place(e), s = getComputedStyle(e);
    return { x: x + e.clientLeft + parseFloat(s.paddingLeft), y: y + e.clientTop + parseFloat(s.paddingTop), width, height };
  },
  /** Whether a password is asked for here, whether what was typed is still in it, and whether the form that was sent still stands. */
  signin: () => { const p = fieldsIn(document).filter(p => isPassword(p) && !CODE.test(words(p)) && shown(p)); return { asks: p.length > 0, filled: p.some(p => p.value), sent: !!sent?.isConnected && !!sent.value && shown(sent) }; },
};
ipcRenderer.on('forms-question', (_e, id: number, what: string, arg: unknown) => { let out: unknown = null; try { out = ANSWERS[what]?.(arg); } catch { /* an odd page: no answer */ } ipcRenderer.send('forms-answer', id, out); });
