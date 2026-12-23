import type { ExtensionInfo } from '../shared/types.ts';
import { $, act, ago, button, h, icon, line, store } from './dom.ts';

interface Detail { path: string; hosts: string[]; sites: string[] | null; errors: { at: number; text: string }[]; programs: string[]; holds: string[]; newTab: boolean | null; panel: boolean }
const HOLDS: Record<string, string> = { 'proxy.settings': 'how you connect', 'privacy.services.passwordSavingEnabled': 'whether passwords are saved', 'privacy.services.searchSuggestEnabled': 'whether searches are suggested', 'privacy.network.webRTCIPHandlingPolicy': 'whether calls and games see your addresses' };

let last: { id: string; d: Detail } | null = null; // drawn at once, so that the page does not jump while the new one is on its way

/** The page about one extension. `run` does something and shows what came of it. */
export function extensionPage(x: ExtensionInfo, o: { back(): void; run(fn: () => Promise<unknown>): void; toggle(on: boolean, label: string, fn: (on: boolean) => void): HTMLInputElement; told: Node | false | null }): HTMLElement {
  const box = h('div.about-ext'), { run } = o, section = (name: string, ...kids: (Node | string | false | null)[]) => h('section', {}, h('h2', {}, name), ...kids);
  const row = (name: Node | string, hint: string, ...ends: (Node | false)[]) => h('div.set', {}, h('span', {}, h('b', {}, name), hint && h('small', {}, hint)), h('span.pair', {}, ...ends));
  const draw = (d: Detail) => {
    const add = h('input', { type: 'text', placeholder: 'example.com', 'aria-label': 'A site it may be on', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') more(); } }) as HTMLInputElement;
    const more = () => { const site = add.value.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/[/:].*$/, ''); if (site) run(() => act('ext:sites', x.id, [...new Set([...d.sites ?? [], site])])); };
    const where = h('select', { 'aria-label': 'Where it may be', onchange: () => run(() => act('ext:sites', x.id, where.selectedIndex ? [] : null)) }, h('option', { selected: !d.sites }, 'On every site it asks for'), h('option', { selected: !!d.sites }, 'Only on the sites below')) as HTMLSelectElement;
    box.replaceChildren(...[
      section('What it may do', x.permissions.length ? h('ul', {}, ...x.permissions.map(p => h('li', {}, p))) : h('p.fine', {}, 'Nothing out of the ordinary.')),
      d.hosts.length > 0 && x.store && section('Where it may be', row('Read and change pages', 'It starts again when you change this.', where),
        !!d.sites && h('div.sites', {}, ...d.sites.map(s => h('span.chip', {}, s, h('button', { 'aria-label': `Remove ${s}`, title: `Remove ${s}`, onclick: () => run(() => act('ext:sites', x.id, d.sites!.filter(o => o !== s))) }, line('close')))), add, h('button', { onclick: more }, 'Add')),
        !!d.sites && h('p.fine', {}, 'Filter rules it brings still count everywhere.')),
      (d.programs.length > 0 || d.holds.length > 0 || !!x.allowed?.length || d.newTab !== null) && section('What you let it',
        ...(x.allowed ?? []).map(a => row(a.text[0]!.toUpperCase() + a.text.slice(1), '', h('button', { onclick: () => run(() => act('ext:disallow', x.id, a.what)) }, 'Take back'))),
        ...d.programs.map(p => row('Talk to a program on this computer', p, h('button', { onclick: () => run(() => act('ext:forbid', x.id, p)) }, 'Take back'))),
        d.newTab !== null && h('label.set', {}, h('span', {}, h('b', {}, 'Show its page in new tabs')), o.toggle(d.newTab, 'Show its page in new tabs', on => run(() => act('ext:newTab', x.id, on)))),
        d.holds.length > 0 && h('p.fine', {}, `It decides ${d.holds.map(n => HOLDS[n] ?? n).join(', ')}. Turned off, it lets go.`)),
      x.shortcuts.length > 0 && section('Keys', ...x.shortcuts.map(c => row(c.description || c.name, '', keys(x, c, run))), h('p.fine', {}, 'Press the button, then the keys. Backspace takes them away. Kudzu’s own shortcuts go first.')),
      section('Errors since the start', d.errors.length ? h('div.errors', {}, ...d.errors.toReversed().map(e => h('div', {}, h('time', {}, ago(e.at)), h('pre', {}, e.text)))) : h('p.fine', {}, 'None.')),
      section('For its makers', row('Id', '', h('code', {}, x.id)), row('Folder', '', h('code', {}, d.path)), h('div.sources', {}, h('button', { onclick: () => run(() => act('ext:reload', x.id)) }, 'Load again'), x.enabled && x.hasPopup && h('button', { onclick: () => act('ext:inspect', x.id) }, 'Inspect its pop-up'), h('button', { onclick: () => act('ext:folder', x.id) }, 'Show the folder'))),
    ].filter((n): n is HTMLElement => !!n));
  };
  if (last?.id === x.id) draw(last.d);
  void act('ext:detail', x.id).then((d: Detail) => { if (last?.id === x.id && JSON.stringify(last.d) === JSON.stringify(d)) return; last = { id: x.id, d }; draw(d); }, () => {});
  return h('div.page', {}, h('header', {}, button('back', 'All extensions', o.back), h('span.icon', {}, icon(x.icon, line('puzzle'))), h('h1', {}, x.name), h('span.where', {}, x.version),
    x.enabled && x.optionsUrl && h('button', { onclick: () => act('ext:options', x.id) }, 'Options'), h('button.danger', { onclick: () => { o.back(); run(() => act('ext:remove', x.id)); } }, 'Remove'), o.toggle(x.enabled, `${x.name} on`, on => run(() => act('ext:enable', x.id, on)))),
    o.told, x.wants?.length ? h('p.told', {}, `Its new version wants more, so it is off: ${x.wants.join('; ')}. Turn it on if that is all right.`) : null, x.error && h('p.error', {}, x.error), x.description && h('p.lead', {}, x.description), box);
}
function keys(x: ExtensionInfo, c: { name: string; keys: string }, run: (fn: () => Promise<unknown>) => void) {
  const b = h('button.keys', { 'aria-label': `Keys: ${c.keys || 'none'}`, onclick: () => { b.textContent = 'Press the keys'; b.dataset.on = 'yes'; }, onblur: () => { delete b.dataset.on; b.textContent = c.keys || 'None'; },
    onkeydown: (e: KeyboardEvent) => {
      if (!b.dataset.on || ['Control', 'Alt', 'Shift', 'Meta', 'Tab'].includes(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      const name = /^(?:Key|Digit)(\w)$/.exec(e.code)?.[1] ?? ({ ',': 'Comma', '.': 'Period', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', ' ': 'Space' } as Record<string, string>)[e.key] ?? e.key;
      const text = e.key === 'Backspace' ? '' : [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Command', name].filter(Boolean).join('+');
      delete b.dataset.on; run(() => act('ext:keys', x.id, c.name, text));
    } }, c.keys || 'None');
  return b;
}

/** The head of the side panel. What is under it is the extension's own page, laid over the window. */
export function beside() {
  const { beside: p } = store.state.win;
  let box = $('beside');
  document.documentElement.style.setProperty('--beside', `${p?.width ?? 0}px`);
  if (!p) return box?.remove();
  if (!box) {
    box = h('aside', { id: 'beside', 'aria-label': 'Side panel' });
    const grip = h('div.grip', { title: 'Drag to resize' });
    grip.addEventListener('pointerdown', e => {
      grip.setPointerCapture(e.pointerId);
      const move = (m: PointerEvent) => void act('ext:panelWidth', innerWidth - m.clientX);
      grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', () => grip.removeEventListener('pointermove', move), { once: true });
    });
    box.append(grip, h('b'), button('close', 'Close the side panel', () => act('ext:unpanel')));
    document.body.append(box);
  }
  const name = box.querySelector('b')!; if (name.textContent !== p.title) name.textContent = p.title;
}
