#!/usr/bin/env node
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HELP = `kudzu tabs                 every open tab: id, title, url
kudzu open <url|words>...  open in a new tab
kudzu show <id>            bring a tab to the front
kudzu close [id]...        close tabs; without ids, reads lines from "kudzu tabs"
kudzu search <words>       pages you have read: date, title, url
kudzu history [words]      where you have been
kudzu text <url>           the text of a page you have read
kudzu trails               all trails, open and closed

  kudzu tabs | grep -i youtube | kudzu close`;

const [cmd, ...args] = process.argv.slice(2);
if (!cmd || cmd === 'help' || cmd === '--help') { console.log(HELP); process.exit(0); }
if (cmd === 'close' && !args.length && !process.stdin.isTTY) {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  args.push(...text.split('\n').map(l => l.split('\t')[0]).filter(id => /^\d+$/.test(id)));
}
const dir = process.env.KUDZU_DIR ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'Kudzu');
const sock = connect(join(dir, 'kudzu.sock'));
sock.on('error', () => { console.error('kudzu: the browser is not running'); process.exit(1); });
sock.on('connect', () => sock.write(JSON.stringify({ cmd, args }) + '\n'));
let out = '';
sock.on('data', d => out += d);
sock.on('end', () => {
  const { lines, error } = JSON.parse(out);
  if (error) console.error(error); else if (lines.length) console.log(lines.join('\n'));
  process.exit(error ? 1 : 0);
});
