import { chmodSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Kudzu } from './kudzu.ts';
import { searchUrl } from '../shared/settings.ts';
import { asUrl } from '../shared/site.ts';

const clean = (s: string) => s.replace(/[\x00-\x1f\x7f]+/g, ' ');

/** `kudzu tabs | grep youtube | kudzu close`: one JSON line in, tab-separated lines out, on a socket only you can open. */
export function serveCli(kudzu: Kudzu, path: string) {
  const tabs = () => [...kudzu.tabs()].filter(t => !t.win.private), find = (id: string) => tabs().find(t => t.id === Number(id));
  const answer = (cmd: string, args: string[]): string[] => {
    switch (cmd) {
      case 'tabs': return tabs().map(t => [t.id, clean(t.label()), t.inner ? '' : t.shown].join('\t'));
      case 'close': for (const a of args) find(a)?.close(); return [];
      case 'show': { const t = find(args[0]); if (t) { t.win.show(t); t.win.base.focus(); } return []; }
      case 'open': for (const a of args) kudzu.normal.visit(asUrl(a) ? a : searchUrl(a, kudzu.store.settings), true); return [];
      case 'search': return kudzu.store.search(args.join(' '), 50).map(p => [new Date(p.at).toISOString().slice(0, 10), clean(p.title), p.url].join('\t'));
      case 'text': return [kudzu.store.lastPage(args[0] ?? '')?.text ?? ''];
      case 'history': return kudzu.store.history(args.join(' '), Infinity, 500).map(v => [new Date(v.at).toISOString().slice(0, 16), clean(v.title), v.url].join('\t'));
      case 'trails': return kudzu.store.all<{ id: number; title: string; opened_at: number; closed_at: number | null }>('select * from trails where tracked order by id')
        .map(t => [t.id, new Date(t.opened_at).toISOString().slice(0, 10), t.closed_at ? 'closed' : 'open', clean(t.title)].join('\t'));
    }
    throw new Error(`kudzu: no command "${cmd}"`);
  };
  rmSync(path, { force: true });
  const server = createServer(sock => {
    let buf = '';
    sock.on('error', () => {});
    sock.on('data', d => {
      buf += d;
      if (!buf.includes('\n')) return;
      let out: object;
      try { const { cmd, args } = JSON.parse(buf.split('\n')[0]); out = { lines: answer(String(cmd), (args as unknown[]).map(String)) }; }
      catch (e) { out = { error: (e as Error).message }; }
      sock.end(JSON.stringify(out));
    });
  });
  const mask = process.umask(0o077);
  server.listen(path, () => { process.umask(mask); chmodSync(path, 0o600); });
  server.on('error', e => { process.umask(mask); console.error('command line:', e.message); });
  return () => { server.close(); rmSync(path, { force: true }); };
}
