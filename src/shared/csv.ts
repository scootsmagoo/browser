/** Logins as browsers and password managers write them to a file. */
export interface CsvLogin { origin: string; username: string; password: string; note: string; used: number | null; changed: number | null }

/** What the columns are called by Chrome, Brave and Edge; Firefox; Bitwarden; 1Password; and most others. */
const COLUMNS = {
  url: ['url', 'login_uri', 'website', 'urls', 'uri', 'web site', 'login url', 'site'], username: ['username', 'login_username', 'user name', 'login', 'login name', 'user'], email: ['email'],
  password: ['password', 'login_password'], note: ['note', 'notes', 'extra', 'comments'], used: ['timelastused'], changed: ['timepasswordchanged'],
};
const address = (text: string) => {
  const t = text.trim(), u = /^https?:\/\//i.test(t) ? t : /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]|$)/.test(t) ? 'https://' + t : ''; // the managers let an address go without its scheme
  return URL.canParse(u) ? new URL(u).origin : null;
};
export function readLogins(table: string[][]): { rows: CsvLogin[]; skipped: number } {
  const head = table[0]?.map(h => h.trim().toLowerCase()) ?? [], at = Object.fromEntries(Object.entries(COLUMNS).map(([k, names]) => [k, names.map(n => head.indexOf(n)).find(i => i >= 0) ?? -1])) as Record<keyof typeof COLUMNS, number>;
  if (at.url < 0 || at.password < 0 || at.username < 0 && at.email < 0) throw new Error('That file has no url, username and password columns.');
  const rows = new Map<string, CsvLogin>(), time = (s?: string) => Number(s) > 1e12 ? Number(s) : null;
  let skipped = 0;
  for (const r of table.slice(1)) {
    const username = (r[at.username] || r[at.email]) ?? '', password = r[at.password] ?? '';
    // One entry may be for several addresses. What is for an app, or has no password, stays behind.
    const origins = new Set((r[at.url] ?? '').split(/[\n,]\s*(?=\w)/).map(address).filter(o => o !== null));
    if (!password || !origins.size) { skipped++; continue; }
    for (const origin of origins) rows.set(`${origin} ${username}`, { origin, username, password, note: r[at.note] ?? '', used: time(r[at.used]), changed: time(r[at.changed]) });
  }
  return { rows: [...rows.values()], skipped };
}
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some(Boolean)) rows.push(row);
  return rows;
}
const cell = (s: string) => /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
/** As Chrome writes it, so that anything can read it. */
export const writeLogins = (all: { origin: string; username: string; password: string; note: string }[]) =>
  ['name,url,username,password,note', ...all.map(l => [l.origin.replace(/^https?:\/\/(www\.)?/, ''), l.origin + '/', l.username, l.password, l.note].map(cell).join(','))].join('\r\n') + '\r\n';
