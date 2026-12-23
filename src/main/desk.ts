import { clipboard, dialog, net } from 'electron';
import { createHash } from 'node:crypto';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { strongPassword, type Kudzu } from './kudzu.ts';
import type { Win } from './window.ts';
import { parseCsv, readLogins, writeLogins } from '../shared/csv.ts';
import { cardLabel, luhn } from '../shared/forms.ts';
import { asUrl, hostName, isWeb, siteOf } from '../shared/site.ts';
import { weak } from '../shared/strength.ts';
import type { Address } from '../shared/types.ts';

const OLD = 3 * 365 * 864e5, LEAKS = process.env.KUDZU_TEST && process.env.KUDZU_LEAKS || 'https://api.pwnedpasswords.com/range/';
const sum = (s: string) => createHash('sha1').update(s).digest('hex').toUpperCase();
const field = (v: unknown, max = 300) => String(v ?? '').trim().slice(0, max);

/** What the passwords page asks for. Everything that shows or hands out a secret goes through the passphrase, where there is one. */
export async function vaultAct(k: Kudzu, win: Win, name: string, a: any[]): Promise<unknown> {
  const { vault, filler, sites } = k, open = async () => { if (!await filler.unlocked(win)) throw new Error(vault.locked() ?? 'The passwords stay locked.'); };
  const sure = async (title: string, text: string, ok: string) => await win.askFor({ title, text, ok, fields: [] }) !== null;
  switch (name) {
    case 'list': { const tab = filler.wanted; filler.wanted = null; return { logins: vault.list(), nevers: vault.nevers(), passkeys: vault.passkeys(), cards: vault.cards(), addresses: vault.addresses(), passphrase: vault.hasPassphrase, shut: vault.shut, open: tab }; }
    case 'get': await open(); return vault.get(a[0]);
    case 'reveal': await open(); return (await vault.get(a[0]))?.password;
    case 'copy': { await open(); const l = await vault.get(a[0]); if (l) k.copySecret(l.password); return; }
    case 'copyName': { const l = vault.list().find(l => l.id === a[0]); if (l) clipboard.writeText(l.username); return; }
    case 'strong': return strongPassword();
    case 'save': {
      const { id, url, username, password, note } = a[0] ?? {}, typed = field(url, 2000), to = asUrl(typed) ?? (/^[^\s:/?#]+(:\d+)?([/?#]\S*)?$/.test(typed) ? asUrl('https://' + typed) : null), login = { username: field(username), password: String(password ?? '').slice(0, 1000), note: String(note ?? '').trim().slice(0, 10_000) };
      if (!to || !isWeb(to)) throw new Error('That is not the address of a site.');
      if (!login.password) throw new Error('It has no password yet.');
      const origin = new URL(to).origin;
      await open();
      if (id) await vault.edit(id, { origin, ...login });
      else {
        if (vault.forOrigin(origin).some(l => l.username === login.username)) throw new Error('There is a login with that name for this site already.');
        await vault.save(origin, login.username, login.password, login.note);
        sites.keep(siteOf(origin), true);
      }
      return k.pushAll();
    }
    case 'remove': vault.remove(a[0]); return k.pushAll();
    case 'unnever': return vault.setNever(String(a[0]), false);
    case 'removePasskey': vault.removePasskey(a[0]); return;
    // Files
    case 'import': {
      await open();
      const { filePaths } = await dialog.showOpenDialog(win.base, { title: 'Passwords exported from another browser or password manager', filters: [{ name: 'CSV', extensions: ['csv'] }], properties: ['openFile'] });
      if (!filePaths[0]) return null;
      const { rows, skipped } = readLogins(parseCsv(await readFile(filePaths[0], 'utf8'))), { fresh, other, same } = await vault.compare(rows);
      const count = (n: number, one: string) => `${n} login${n === 1 ? ' is' : 's are'} ${one}`;
      const replace = other.length > 0 && await sure(`${count(other.length, 'here already with another password')}`, `${other.slice(0, 4).map(o => `${hostName(o.origin)}${o.username ? ` (${o.username})` : ''}`).join(', ')}${other.length > 4 ? ' and others' : ''}. Take the passwords from the file, or leave these as they are?`, 'Take the file’s');
      await vault.take(replace ? [...fresh, ...other] : fresh);
      for (const site of new Set(rows.map(r => siteOf(r.origin)))) sites.keep(site, true);
      k.pushAll();
      return [`${count(fresh.length, 'new')}.`, replace && `${count(other.length, 'replaced')}.`, !replace && other.length && `${count(other.length, 'left as they were')}.`, same && `${count(same, 'the same as here')}.`, skipped && `${skipped} ${skipped === 1 ? 'row has' : 'rows have'} no site address or no password.`,
        `The file still holds everything in plain text: delete ${filePaths[0]}`].filter(Boolean).join(' ');
    }
    case 'export': {
      await open();
      if (!await sure('Export all passwords?', 'The file will hold every password in plain text. Anyone who opens it can read them, and so can programs that look through your files or back them up. Delete it as soon as it has served.', 'Export')) return null;
      const { filePath } = await dialog.showSaveDialog(win.base, { defaultPath: 'passwords.csv' });
      if (!filePath) return null;
      const all = await vault.all();
      await writeFile(filePath, '', { mode: 0o600 }); await chmod(filePath, 0o600); // also one that was there before
      await writeFile(filePath, writeLogins(all));
      return `${all.length} login${all.length === 1 ? '' : 's'} written to ${filePath}, in plain text. Delete it as soon as it has served.`;
    }
    // The check: only what is wrong leaves here, never the passwords
    case 'check': {
      await open();
      const all = await vault.all(), changed = new Map(vault.list().map(l => [l.id, l.changed])), used = new Map<string, Set<string>>();
      for (const l of all) used.set(l.password, (used.get(l.password) ?? new Set()).add(siteOf(l.origin)));
      return all.map(l => ({ id: l.id, weak: weak(l.password, [l.username, siteOf(l.origin)]), reused: [...used.get(l.password)!].filter(s => s !== siteOf(l.origin)), old: Date.now() - changed.get(l.id)! > OLD }));
    }
    case 'leaked': {
      await open();
      const by = new Map<string, Map<string, number[]>>(), out: { id: number; times: number }[] = [];
      for (const l of await vault.all()) { const s = sum(l.password), rest = by.get(s.slice(0, 5)) ?? new Map<string, number[]>(); rest.set(s.slice(5), [...rest.get(s.slice(5)) ?? [], l.id]); by.set(s.slice(0, 5), rest); }
      const todo = [...by];
      await Promise.all(Array.from({ length: 6 }, async () => {
        for (let next = todo.pop(); next; next = todo.pop()) {
          const res = await net.fetch(LEAKS + next[0], { headers: { 'Add-Padding': 'true' }, credentials: 'omit', signal: AbortSignal.timeout(15_000) }).catch(() => null);
          if (!res?.ok) throw new Error('Have I Been Pwned did not answer. Nothing was found out; try again later.');
          for (const line of (await res.text()).split(/\r?\n/)) { const [rest, times] = line.split(':'); if (+times > 0) for (const id of next[1].get(rest) ?? []) out.push({ id, times: +times }); }
        }
      }));
      return out;
    }
    // Cards and addresses
    case 'saveCard': {
      const { id, name, month, year } = a[0] ?? {}, number = String(a[0]?.number ?? '').replace(/\D/g, '');
      if (!luhn(number)) throw new Error('That is not a card number. Check the digits.');
      if (!(month >= 1 && month <= 12 && year >= 2000 && year < 2100)) throw new Error('Say when the card ends.');
      await open();
      return vault.saveCard({ name: field(name), number, month: +month, year: +year }, cardLabel(number), id);
    }
    case 'card': await open(); return vault.card(a[0]);
    case 'saveAddress': {
      const { id, ...v } = a[0] ?? {}, to: Address = { name: field(v.name), organization: field(v.organization), street: field(v.street), city: field(v.city), state: field(v.state), postal: field(v.postal), country: /^[A-Z]{2}$/.test(v.country) ? v.country : '', phone: field(v.phone), email: field(v.email) };
      if (!Object.entries(to).some(([k, v]) => v && k !== 'country')) throw new Error('It is empty.');
      return vault.saveAddress(to, id);
    }
    case 'drop': if (a[0] === 'cards' || a[0] === 'addresses') vault.drop(a[0], a[1]); return;
    // The passphrase
    case 'passphrase': {
      await open();
      const had = vault.hasPassphrase;
      if (a[0] === false) { if (await sure('Take the passphrase away?', 'From then on your system keyring alone opens the passwords.', 'Take it away')) await vault.passphrase(null); return; }
      for (let says = 'Asked for before passwords, passkeys and cards are shown, filled in or exported. They are encrypted with it as well: there is no way back in if you forget it.'; ;) {
        const v = await win.askFor({ title: had ? 'Change the passphrase' : 'Set a passphrase', text: says, ok: had ? 'Change' : 'Set', fields: [{ name: 'word', label: 'Passphrase', value: '', secret: true }, { name: 'again', label: 'Again', value: '', secret: true }] });
        if (!v) return;
        if (v.word.length < 8) says = 'Eight characters at least. A few words are easier to remember than signs.';
        else if (v.word !== v.again) says = 'The two are not the same.';
        else return vault.passphrase(v.word);
      }
    }
    case 'lock': return vault.relock();
  }
}
