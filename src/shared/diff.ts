/** Passages (paragraphs) that are only in one of the two texts, in reading order. */
export function passageDiff(before: string, after: string) {
  const split = (t: string) => t.split(/\n+/).map(s => s.replace(/\s+/g, ' ').trim()).filter(s => s.length > 24);
  // Numbers tick over on every load (views, "3 minutes ago"); they are not news.
  const key = (s: string) => s.toLowerCase().replace(/\d+/g, '#');
  const a = split(before), b = split(after);
  const inA = new Set(a.map(key)), inB = new Set(b.map(key));
  return { added: b.filter(s => !inA.has(key(s))), removed: a.filter(s => !inB.has(key(s))) };
}
