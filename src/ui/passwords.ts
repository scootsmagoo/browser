import type { Address, CardInfo, LoginInfo, PasskeyInfo } from '../shared/types.ts';
import { countries } from '../shared/places.ts';
import { act, ago, bare, button, h, icon, line, link, plural, store, type Line } from './dom.ts';
import { note, page, redraw, said, search, tell, toggle } from './pages.ts';

type Kind = 'logins' | 'passkeys' | 'cards' | 'addresses' | 'check';
interface All { logins: LoginInfo[]; nevers: string[]; passkeys: PasskeyInfo[]; cards: CardInfo[]; addresses: (Address & { id: number })[]; passphrase: boolean; shut: boolean; open: Kind | null }
interface Verdict { id: number; weak: boolean; reused: string[]; old: boolean; times?: number }
let kind: Kind = 'logins', editing: number | 'new' | null = null, verdicts: Verdict[] | null = null, asked = false;

const DOTS = '••••••••';
const text = (name: string, label: string, value = '', o: Record<string, unknown> = {}) => h('label', {}, label, h('input', { type: 'text', name, value, autocomplete: 'off', spellcheck: 'false', ...o }));
/** What fails is said where it was asked for. */
const trying = (box: HTMLElement, fn: () => Promise<unknown>) => async () => { try { await fn(); } catch (e) { const p = box.querySelector('.error') ?? h('p.error', { role: 'alert' }); p.textContent = said(e); box.append(p); } };
const twice = (label: string, fn: () => unknown) => { const b = h('button.danger', { type: 'button', onclick: () => { if (b.textContent === label) b.textContent = 'Really ' + label.toLowerCase(); else void fn(); } }, label); return b; };
function form(fields: (Node | null | false)[], o: { save: (v: Record<string, string>) => Promise<unknown>; done: () => void; remove?: () => Promise<unknown>; label: string }) {
  const f = h('form.edit', { 'aria-label': o.label, onsubmit: (e: Event) => { e.preventDefault(); void trying(f, async () => { await o.save(Object.fromEntries([...new FormData(f as HTMLFormElement)].map(([k, v]) => [k, String(v)]))); o.done(); })(); } },
    ...fields, h('div.pair', {}, h('button.main', { type: 'submit' }, 'Save'), h('button', { type: 'button', onclick: o.done }, 'Cancel'), o.remove && twice('Delete', async () => { await o.remove!(); o.done(); })));
  queueMicrotask(() => f.querySelector('input')?.focus());
  return f;
}

export function passwords(fresh: boolean): HTMLElement {
  if (fresh) { editing = null; verdicts = null; asked = false; }
  const body = h('div'), nav = h('nav.kinds', { 'aria-label': 'What is kept' }), why = store.state.vaultLocked;
  let all: All, query = '';
  const load = async () => { all = await act('vault:list'); if (all.open) kind = all.open; draw(); };
  const done = () => { editing = null; void load(); };
  const edit = (id: number | 'new') => { editing = id; draw(); };
  const hits = (s: string) => s.toLowerCase().includes(query.toLowerCase());

  const loginForm = (l: { id?: number; origin: string; username: string; password: string; note: string }) => {
    const word = h('input', { type: l.id ? 'password' : 'text', name: 'password', value: l.password, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Password' }) as HTMLInputElement;
    return form([text('url', 'Site', l.origin, { placeholder: 'example.com' }), text('username', 'Name', l.username), h('label', {}, 'Password', h('span.pair', {}, word, button('eye', 'Show or hide', () => { word.type = word.type === 'password' ? 'text' : 'password'; }, { type: 'button' }), h('button', { type: 'button', onclick: async () => { word.value = await act('vault:strong'); word.type = 'text'; } }, 'Make one'))),
      h('label.tall', {}, 'Note', h('textarea', { name: 'note', rows: 3 }, l.note))],
      { label: l.id ? 'Edit login' : 'New login', save: v => act('vault:save', { id: l.id, ...v }).then(() => { verdicts = null; }), done, remove: l.id ? () => act('vault:remove', l.id) : undefined });
  };
  const loginRow = (l: LoginInfo, says?: string) => {
    const row = h('div.item.login'), word = h('code', {}, DOTS);
    const show = h('button', { onclick: trying(row, async () => { const hidden = show.textContent === 'Show'; word.textContent = hidden ? await act('vault:reveal', l.id) : DOTS; show.textContent = hidden ? 'Hide' : 'Show'; }) }, 'Show');
    const copy = (label: string, name: string, title: string) => { const b = h('button', { title, onclick: trying(row, async () => { await act(name, l.id); b.textContent = 'Copied'; setTimeout(() => { b.textContent = label; }, 1500); }) }, label); return b; };
    row.append(h('button.go', { title: `Open ${l.origin}`, ...link(e => act('visit', l.origin, e)) }, h('b', {}, bare(l.origin)), h('span.where', {}, l.username || '(no name)', l.noted ? ', with a note' : '')));
    if (says) row.append(h('span.where.verdict', {}, says)); else row.append(word, show, ...(l.username ? [copy('Copy name', 'vault:copyName', 'Copy the name')] : []), copy('Copy password', 'vault:copy', 'It leaves the clipboard after 30 seconds'));
    row.append(h('button', { onclick: trying(row, async () => { const full = await act('vault:get', l.id); if (full) { row.replaceWith(loginForm(full)); } }) }, 'Edit'));
    return row;
  };
  const none = (words: string) => h('p.fine', {}, query ? 'Nothing found.' : words);

  const kinds: Record<Kind, () => (Node | null | false)[]> = {
    logins: () => {
      const rows = all.logins.filter(l => hits(l.origin + ' ' + l.username));
      return [editing === 'new' && loginForm({ origin: '', username: '', password: '', note: '' }), h('div.rows', {}, rows.map(l => loginRow(l)), !rows.length && none('None yet. Sign in somewhere and Kudzu will offer to keep the site, or bring them in from a file.')),
        !query && all.nevers.length > 0 && h('section', {}, h('h2', {}, 'Never asked about'), ...all.nevers.map(o => h('div.item', {}, h('span.go', {}, h('b', {}, bare(o))), h('button', { onclick: async () => { await act('vault:unnever', o); void load(); } }, 'Ask again')))),
        h('div.sources', {}, h('button', { disabled: !!why, onclick: bring }, 'Bring in passwords (CSV)…'), h('button', { disabled: !!why || !all.logins.length, onclick: send }, 'Export…')),
        h('p.fine', {}, 'Reads the files that Chrome, Brave, Edge, Firefox, Bitwarden and 1Password export.')];
    },
    passkeys: () => {
      const rows = all.passkeys.filter(p => hits(p.rp + ' ' + p.user));
      return [h('label.set', {}, h('span', {}, h('b', {}, 'Offer to keep passkeys here'), h('small', {}, 'When a site asks for one. Off, only security keys are used.')), toggle(store.state.settings.passkeys, 'Offer to keep passkeys here', on => act('set', 'passkeys', on))),
        h('div.rows', {}, rows.map(p => h('div.item', {}, h('button.go', link(e => act('visit', `https://${p.rp}/`, e)), h('b', {}, p.rp), h('span.where', {}, p.user || p.display)), h('span.where', {}, p.used ? `Used ${ago(p.used)}` : `Made ${ago(p.created)}`), twice('Delete', async () => { await act('vault:removePasskey', p.id); void load(); }))),
          !rows.length && none('None yet. When a site offers to make a passkey, Kudzu asks whether to keep it here.')), all.passkeys.length > 0 && h('p.fine', {}, 'A deleted passkey cannot be brought back. Remove it at the site as well, and be sure you have another way in.')];
    },
    cards: () => {
      const make = (c: { id?: number; name: string; month: number; year: number; number: string }) => form([text('number', 'Number', c.number.replace(/(\d{4})(?=\d)/g, '$1 '), { inputmode: 'numeric' }), text('name', 'Name on it', c.name),
        h('label', {}, 'Ends', h('span.pair', {}, h('select', { name: 'month', 'aria-label': 'Month' }, ...Array.from({ length: 12 }, (_, i) => h('option', { value: i + 1, selected: i + 1 === c.month }, String(i + 1).padStart(2, '0')))), h('select', { name: 'year', 'aria-label': 'Year' }, ...Array.from({ length: 18 }, (_, i) => new Date().getFullYear() - 2 + i).map(y => h('option', { value: y, selected: y === c.year }, String(y))))))],
        { label: c.id ? 'Edit card' : 'New card', save: v => act('vault:saveCard', { ...v, id: c.id, month: +v.month, year: +v.year }), done, remove: c.id ? () => act('vault:drop', 'cards', c.id) : undefined });
      return [editing === 'new' && make({ name: '', month: 1, year: new Date().getFullYear() + 1, number: '' }), h('div.rows', {}, all.cards.filter(c => hits(c.label + ' ' + c.name)).map(c => { const row = h('div.item', {}, h('span.icon', {}, line('card')), h('span.go', {}, h('b', {}, c.label), h('span.where', {}, `${c.name ? c.name + ', ' : ''}ends ${c.month}/${c.year}`)), h('button', { onclick: trying(body, async () => { const full = await act('vault:card', c.id); if (full) row.replaceWith(make(full)); }) }, 'Edit')); return row; }), !all.cards.length && none('None yet.')),
        h('p.fine', {}, 'The number is encrypted like a password. The code on the back is never kept: sites ask for it to know that you hold the card.')];
    },
    addresses: () => {
      const make = (a: Address) => form([text('name', 'Name', a.name), text('organization', 'Company', a.organization), h('label.tall', {}, 'Street', h('textarea', { name: 'street', rows: 2 }, a.street)), text('city', 'City', a.city), text('state', 'State', a.state), text('postal', 'Postcode', a.postal),
        h('label', {}, 'Country', h('select', { name: 'country' }, h('option', { value: '' }, ''), ...countries().map(c => h('option', { value: c.code, selected: c.code === a.country }, c.name)))), text('phone', 'Phone', a.phone), text('email', 'Email', a.email)],
        { label: a.id ? 'Edit address' : 'New address', save: v => act('vault:saveAddress', { ...v, id: a.id }), done, remove: a.id ? () => act('vault:drop', 'addresses', a.id) : undefined });
      const here = (navigator.language.split('-')[1] ?? '').toUpperCase();
      return [editing === 'new' && make({ name: '', organization: '', street: '', city: '', state: '', postal: '', country: here, phone: '', email: '' }), h('div.rows', {}, all.addresses.filter(a => hits(Object.values(a).join(' '))).map(a => { const row = h('div.item', {}, h('span.icon', {}, line('home')), h('span.go', {}, h('b', {}, a.name || a.organization || a.email || a.phone), h('span.where', {}, [a.street.split('\n')[0], a.city, [a.state, a.postal].filter(Boolean).join(' ')].filter(Boolean).join(', '))), h('button', { onclick: () => row.replaceWith(make(a)) }, 'Edit')); return row; }), !all.addresses.length && none('None yet.')),
        h('p.fine', {}, 'Kept on this computer as they are, not encrypted, like your history.')];
    },
    check: () => {
      const run = trying(body, async () => { const old = new Map(verdicts?.map(v => [v.id, v.times])); verdicts = (await act('vault:check') as Verdict[]).map(v => ({ ...v, times: old.get(v.id) })); draw(); });
      if (!verdicts) { if (!asked && !all.shut && all.logins.length) { asked = true; void run(); return []; } return [all.logins.length ? h('button.main', { onclick: run }, 'Check them') : none('There is nothing to check yet.')]; }
      const by = new Map(all.logins.map(l => [l.id, l])), group = (title: string, hint: string, list: Verdict[], says: (v: Verdict) => string) => list.length > 0 && h('section', {}, h('h2', {}, `${title} (${list.length})`), h('p.fine', {}, hint), h('div.rows', {}, list.flatMap(v => by.has(v.id) ? [loginRow(by.get(v.id)!, says(v))] : [])));
      const bad = verdicts.filter(v => v.weak || v.reused.length || v.old || v.times), leaks = verdicts.some(v => v.times !== undefined);
      const ask = h('button', { onclick: trying(body, async () => { ask.textContent = 'Asking…'; try { const got = await act('vault:leaked') as { id: number; times: number }[]; verdicts = verdicts!.map(v => ({ ...v, times: got.find(g => g.id === v.id)?.times ?? 0 })); draw(); } finally { ask.textContent = 'Ask Have I Been Pwned'; } }) }, 'Ask Have I Been Pwned');
      return [h('p.lead', {}, bad.length ? `${plural(bad.length, 'login')} of ${verdicts.length} could do with a new password. Open the site and change it there; Kudzu offers to save the new one.` : `All ${verdicts.length} look good.`),
        group('Known from leaks', 'These passwords are in lists that people try everywhere. Change them first.', verdicts.filter(v => v.times), v => `Seen ${v.times!.toLocaleString()} times`),
        group('Used more than once', 'When one of these sites leaks, the others are open too.', verdicts.filter(v => v.reused.length), v => `Also at ${v.reused.slice(0, 2).join(', ')}${v.reused.length > 2 ? ` and ${v.reused.length - 2} more` : ''}`),
        group('Easy to guess', 'Short, or built from words and rows that are tried first.', verdicts.filter(v => v.weak), () => 'Weak'), group('Old', 'Not changed here for three years. No reason to worry alone.', verdicts.filter(v => v.old), v => `Since ${new Date(by.get(v.id)?.changed ?? 0).getFullYear()}`),
        h('p.fine', {}, 'All of this was worked out on this computer.'),
        h('div.ask', {}, h('p', {}, leaks ? 'Asked just now. ' : '', 'Have I Been Pwned knows about a billion leaked passwords. Asking sends the first five characters of each password’s SHA-1 hash, which thousands of others share, and nothing else: no password, name or site. It does see your address on the network.'), ask)];
    },
  };
  const bring = async () => { try { const r = await act('vault:import'); if (r) tell(r); } catch (e) { tell(said(e)); } };
  const send = async () => { try { const r = await act('vault:export'); if (r) tell(r); } catch (e) { tell(said(e)); } };
  const draw = () => {
    const tabs: [Kind, string, Line, number | null][] = [['logins', 'Passwords', 'key', all.logins.length], ['passkeys', 'Passkeys', 'finger', all.passkeys.length], ['cards', 'Cards', 'card', all.cards.length], ['addresses', 'Addresses', 'home', all.addresses.length], ['check', 'Check-up', 'shield', null]];
    nav.replaceChildren(...tabs.map(([k, name, i, n]) => h('button' + (k === kind ? '.on' : ''), { 'aria-current': k === kind ? 'page' : null, onclick: () => { kind = k; editing = null; draw(); } }, icon(null, line(i)), name, n ? h('span.fine', {}, String(n)) : null)));
    add.hidden = kind === 'passkeys' || kind === 'check'; find.hidden = kind === 'check';
    const now = body.contains(document.activeElement) ? null : document.activeElement as HTMLElement | null;
    body.replaceChildren(...[...kinds[kind](), pass()].filter((n): n is Node => !!n));
    now?.focus();
  };
  /** The passphrase, and what it is good for. */
  const pass = () => kind !== 'logins' || query || why ? null : h('section.lockbox', {}, h('h2', {}, 'Passphrase'),
    h('p.fine', {}, all.passphrase ? 'Passwords, passkeys and card numbers are encrypted with your passphrase on top of the system keyring. Locked, nobody can read them, not even a program running as you. Unlocked, or once such a program watches you type, that no longer holds.'
      : 'Your system keyring opens these passwords for as long as you are signed in to this computer, to anyone who sits at it and to every program running as you. A passphrase locks them again after a while.'),
    h('div.sources', {}, h('button', { onclick: trying(body, async () => { await act('vault:passphrase'); redraw(); }) }, all.passphrase ? 'Change it…' : 'Set a passphrase…'), all.passphrase && h('button', { onclick: trying(body, async () => { await act('vault:passphrase', false); redraw(); }) }, 'Take it away…'), all.passphrase && !all.shut && h('button', { onclick: async () => { await act('vault:lock'); redraw(); } }, 'Lock now'),
      all.passphrase && h('label.pair', {}, 'Locks after', h('select', { 'aria-label': 'Locks after', onchange: (e: Event) => act('set', 'vaultMinutes', +(e.target as HTMLSelectElement).value) }, ...[1, 5, 10, 30, 120].map(m => h('option', { value: m, selected: m === store.state.settings.vaultMinutes }, m < 60 ? plural(m, 'minute') : plural(m / 60, 'hour')))))));
  const add = h('button.main', { disabled: !!why, onclick: () => edit('new') }, 'Add…'), find = search('Search', q => { query = q; draw(); });
  void load();
  return page('Passwords', [find, add], note(), h('p.lead', {}, why ?? 'Encrypted on this computer with a key from your system keyring. A site with a saved password is a kept site.'), nav, body);
}
