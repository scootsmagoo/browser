import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import electron from 'electron';
import { join, dirname } from 'node:path';

const helper = join(dirname(electron), 'chrome-sandbox');
const restricted = () => { try { return readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim() === '1'; } catch { return false; } };
if (process.platform === 'linux' && restricted()) {
  const s = statSync(helper);
  if (s.uid !== 0 || !(s.mode & 0o4000)) {
    console.error(`Ubuntu does not let Chromium's sandbox start until its helper belongs to root. Run this once (and again after
Electron is reinstalled), then start Kudzu again:

  sudo chown root:root "${helper}" && sudo chmod 4755 "${helper}"
`);
    process.exit(1);
  }
}
spawn(electron, [join(import.meta.dirname, '..'), ...process.argv.slice(2)], { stdio: 'inherit' }).on('exit', code => process.exit(code ?? 0));
