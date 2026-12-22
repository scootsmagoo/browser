import { chmodSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Browser } from './browser.ts';
import { asUrl, searchUrl } from '../shared/site.ts';

const clean = (s: string) => s.replace(/[\x00-\x1f\x7f]+/g, ' ');

/** `kudzu tabs | grep youtube | kudzu close`: one JSON line in, tab-separated lines out, on a socket only you can open. */
export function serveCli(browser: Browser, path: string) {
  const answer = (cmd: string, args: string[]): string[] => {
    const s = browser.state();
    switch (cmd) {
      case 'tabs': return s.trails.flatMap(t => t.leaves.map(l => {
        const n = t.nodes.find(n => n.id === l.node);
        return [l.id, clean(n?.title || '(new tab)'), n?.url ?? ''].join('\t');
      }));
      case 'close': for (const a of args) { const l = browser.leaves.get(Number(a)); if (l) browser.close(l); } return [];
      case 'show': { const l = browser.leaves.get(Number(args[0])); if (l) { browser.show(l); browser.win.focus(); } return []; }
      case 'open': for (const a of args) browser.plant(asUrl(a) ?? searchUrl(a)); return [];
      case 'search': return browser.store.search(args.join(' '), 50).map(p => [new Date(p.at).toISOString().slice(0, 10), clean(p.title), p.url].join('\t'));
      case 'text': return [browser.store.lastPage(args[0] ?? '')?.text ?? ''];
      case 'trails': return browser.store.all<{ id: number; title: string; opened_at: number; closed_at: number | null }>('select * from trails where tracked order by id')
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
