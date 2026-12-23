// Is a password easy to guess? A rough count of the guesses it takes someone who tries what people do first.
const COMMON = 'password passwort motdepasse contrasena qwerty qwertz azerty asdfgh zxcvbn iloveyou letmein welcome admin login dragon monkey football baseball basketball sunshine princess superman batman master shadow michael jordan ashley hunter ranger buster soccer hockey killer george summer winter spring autumn flower cheese freedom whatever trustno secret starwars pokemon computer internet google facebook samsung apple orange banana charlie daniel jessica thomas maggie pepper ginger cookie hello lovely jesus angel test guest root pass love abc'.split(' ');
const ROWS = ['abcdefghijklmnopqrstuvwxyz', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', '01234567890', '1qaz2wsx3edc4rfv5tgb', 'qazwsxedcrfv'].flatMap(r => [r, [...r].reverse().join('')]);
const plain = (s: string) => s.toLowerCase().replace(/[@4]/g, 'a').replace(/3/g, 'e').replace(/[1!]/g, 'i').replace(/0/g, 'o').replace(/[$5]/g, 's').replace(/7/g, 't');

/** About how many bits of guessing it takes. `known` is what anyone would try first here: the name, the site. */
export function guessBits(password: string, known: string[] = []): number {
  const kinds = [[/[a-z]/, 26], [/[A-Z]/, 26], [/\d/, 10], [/[^A-Za-z0-9]/, 33]] as const, size = kinds.reduce((n, [r, k]) => n + (r.test(password) ? k : 0), 0);
  const words = [...COMMON, ...known.flatMap(k => k.toLowerCase().split(/[^\p{L}\d]+/u)).filter(w => w.length > 2)].sort((a, b) => b.length - a.length);
  let bits = 0;
  for (let i = 0; i < password.length;) {
    const rest = password.slice(i), low = rest.toLowerCase(), word = words.find(w => low.startsWith(w) || plain(rest).startsWith(w));
    let n = 0;
    if (word && word.length > 2) { bits += 8; i += word.length; continue; }
    if (/^(19|20)\d\d/.test(rest)) { bits += 6; i += 4; continue; }
    for (const r of ROWS) { let l = 0; while (l < low.length && r.includes(low.slice(0, l + 1))) l++; n = Math.max(n, l); }
    const same = /^(.)\1*/.exec(rest)![0].length;
    if (Math.max(n, same) >= 3) { bits += 6; i += Math.max(n, same); continue; }
    if (i >= 3 && password.slice(0, i).toLowerCase().includes(low.slice(0, 3)) && low.length >= 3) { bits += 3; i += 3; continue; }
    bits += Math.log2(size); i++;
  }
  return bits;
}
export const weak = (password: string, known: string[] = []) => guessBits(password, known) < 45;
