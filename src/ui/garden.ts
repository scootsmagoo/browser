import type { SiteInfo } from '../shared/types.ts';

/**
 * The start page: every site you visit is a building beside a Georgia road. The more you go, the bigger it stands; leave
 * it alone and the kudzu has it in a couple of months. Sites you keep have their lights on, and the vine on them flowers.
 */
type C2 = CanvasRenderingContext2D;
type RGB = [number, number, number];
interface Sky { top: RGB; low: RGB; far: RGB; mid: RGB; field: RGB; near: RGB; road: RGB; light: number }
const hex = (h: string): RGB => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)) as RGB;
const sky = (s: string, light: number): Sky => { const [top, low, far, mid, field, near, road] = s.split(' ').map(hex); return { top, low, far, mid, field, near, road, light }; };
const NIGHT = sky('0f1a2e 2a3a55 22324a 1b2c38 1c332c 14271f 2b2f3a', 0.36);
const DAWN = sky('6d86a8 f0c3a4 8d93ab 6c8583 7a9468 4f7048 6d6468', 0.82);
const NOON = sky('6fa6cf d6e6e4 9db8c6 7fa394 8fb06a 5f8a48 8b8583', 1);
const DUSK = sky('4a4a7c ee9668 77658c 54597a 5d6f52 3b5239 574e5c', 0.7);
const KEYS: [number, Sky][] = [[0, NIGHT], [5.4, NIGHT], [7, DAWN], [9.5, NOON], [16.5, NOON], [18.8, DUSK], [20.6, NIGHT], [24, NIGHT]];
const mix = (a: RGB, b: RGB, t: number) => a.map((v, i) => v + (b[i] - v) * t) as RGB;
const css = (c: RGB, a = 1) => `rgb(${c.map(Math.round).join(' ')} / ${a})`;
function skyAt(hour: number): Sky {
  const i = KEYS.findIndex(([h]) => h > hour), [h0, a] = KEYS[i - 1], [h1, b] = KEYS[i], t = (hour - h0) / (h1 - h0);
  return { top: mix(a.top, b.top, t), low: mix(a.low, b.low, t), far: mix(a.far, b.far, t), mid: mix(a.mid, b.mid, t), field: mix(a.field, b.field, t),
    near: mix(a.near, b.near, t), road: mix(a.road, b.road, t), light: a.light + (b.light - a.light) * t };
}
/** In the dark theme the day is an overcast one: a bright noon behind a dark window is a lamp in the face. */
const dimmed = (s: Sky, by: number): Sky => ({ top: mix(s.top, NIGHT.top, by), low: mix(s.low, NIGHT.low, by), far: mix(s.far, NIGHT.far, by), mid: mix(s.mid, NIGHT.mid, by), field: mix(s.field, NIGHT.field, by), near: mix(s.near, NIGHT.near, by), road: mix(s.road, NIGHT.road, by), light: s.light + (NIGHT.light - s.light) * by });
export function hash(s: string) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }
export function rng(seed: number) { let a = seed; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; }; }

/** 0 while you still come by, 1 when nobody has for two months. */
export const overgrowth = (last: number, now: number) => Math.max(0, Math.min(1, ((now - last) / 864e5 - 5) / 60));

// Buildings: drawn in a box from (-w/2, 0) up to (w/2, -h), in units of its size. Each returns [half width, height].
interface Paint { wall: string; trim: string; roof: string; dark: string; glow: string; metal: string }
type Build = (c: C2, p: Paint) => [number, number];
const box = (c: C2, f: string, x: number, y: number, w: number, h: number) => { c.fillStyle = f; c.fillRect(x, y, w, h); };
const poly = (c: C2, f: string, ...pts: number[]) => { c.fillStyle = f; c.beginPath(); for (let i = 0; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]); c.closePath(); c.fill(); };
const BUILDS: Build[] = [
  (c, p) => { // farmhouse with a porch
    box(c, p.wall, -.5, -.5, .8, .5); poly(c, p.roof, -.56, -.48, -.1, -.86, .36, -.48); box(c, p.trim, -.17, -.68, .13, .13);
    box(c, p.dark, -.42, -.32, .13, .32); box(c, p.glow, -.2, -.36, .14, .2); box(c, p.glow, .08, -.36, .14, .2);
    poly(c, p.roof, .26, -.4, .3, -.46, .62, -.32, .62, -.28); box(c, p.trim, .56, -.3, .03, .3); box(c, p.trim, .28, -.03, .34, .03); box(c, p.trim, .16, -.98, .09, .3);
    return [.6, .98];
  },
  (c, p) => { // barn
    poly(c, p.wall, -.5, 0, -.5, -.5, -.36, -.78, 0, -.94, .36, -.78, .5, -.5, .5, 0); c.strokeStyle = p.roof; c.lineWidth = .06; c.lineJoin = 'round';
    c.beginPath(); for (const [x, y] of [[-.55, -.46], [-.38, -.8], [0, -.97], [.38, -.8], [.55, -.46]]) c.lineTo(x, y); c.stroke();
    box(c, p.dark, -.18, -.42, .36, .42); c.strokeStyle = p.trim; c.lineWidth = .025; c.strokeRect(-.18, -.42, .36, .42); c.beginPath(); c.moveTo(-.18, -.42); c.lineTo(0, 0); c.lineTo(.18, -.42); c.stroke();
    box(c, p.glow, -.07, -.7, .14, .13); return [.55, 1];
  },
  (c, p) => { // water tower
    c.strokeStyle = p.metal; c.lineWidth = .035; c.beginPath(); for (const x of [-.26, .26]) { c.moveTo(x, 0); c.lineTo(x * .7, -.75); } c.moveTo(0, 0); c.lineTo(0, -.75); c.moveTo(-.24, -.2); c.lineTo(.21, -.5); c.moveTo(.24, -.2); c.lineTo(-.21, -.5); c.stroke();
    c.fillStyle = p.wall; c.beginPath(); c.ellipse(0, -.76, .34, .12, 0, 0, Math.PI); c.fill(); box(c, p.wall, -.34, -1.08, .68, .33); box(c, p.trim, -.34, -.98, .68, .1); poly(c, p.roof, -.37, -1.08, 0, -1.3, .37, -1.08);
    return [.37, 1.3];
  },
  (c, p) => { // filling station
    box(c, p.trim, .02, -.4, .6, .4); box(c, p.wall, .02, -.46, .6, .1); box(c, p.glow, .1, -.28, .22, .18); box(c, p.dark, .42, -.3, .13, .3);
    box(c, p.wall, -.7, -.62, .82, .1); box(c, p.metal, -.58, -.53, .04, .53); box(c, p.metal, -.06, -.53, .04, .53); box(c, p.wall, -.4, -.24, .11, .24); box(c, p.glow, -.385, -.2, .08, .07);
    return [.7, .62];
  },
  (c, p) => { // country church
    box(c, p.trim, -.3, -.42, .8, .42); poly(c, p.roof, -.32, -.41, -.2, -.66, .44, -.66, .54, -.41); box(c, p.trim, -.52, -.66, .26, .66); poly(c, p.roof, -.55, -.65, -.39, -1.25, -.23, -.65);
    box(c, p.wall, -.45, -.27, .12, .27); for (const x of [-.12, .1, .32]) { c.fillStyle = p.glow; c.beginPath(); c.arc(x, -.27, .045, Math.PI, 0); c.lineTo(x + .045, -.12); c.lineTo(x - .045, -.12); c.fill(); }
    return [.55, 1.25];
  },
  (c, p) => { // motel sign
    box(c, p.metal, -.2, -1.1, .05, 1.1); box(c, p.metal, .14, -1.1, .05, 1.1); box(c, p.wall, -.34, -1.12, .68, .34); box(c, p.glow, -.28, -1.06, .56, .1); box(c, p.trim, -.24, -.9, .48, .05);
    poly(c, p.roof, -.42, -1.22, .3, -1.22, .44, -1.13, .3, -1.05, -.05, -1.13); box(c, p.trim, -.26, -.7, .52, .14); return [.42, 1.22];
  },
  (c, p) => { // silo and crib
    box(c, p.metal, -.36, -.95, .34, .95); c.fillStyle = p.trim; c.beginPath(); c.arc(-.19, -.95, .17, Math.PI, 0); c.fill(); for (let i = 1; i < 6; i++) box(c, p.dark, -.36, -i * .16, .34, .012);
    box(c, p.wall, .0, -.42, .46, .42); poly(c, p.roof, -.03, -.42, .23, -.62, .49, -.42); box(c, p.dark, .14, -.28, .18, .28); return [.49, 1.12];
  },
  (c, p) => { // billboard
    for (const x of [-.4, 0, .4]) box(c, p.dark, x - .02, -.8, .04, .8); box(c, p.dark, -.64, -.96, 1.28, .56); box(c, p.trim, -.61, -.93, 1.22, .5); box(c, p.wall, -.55, -.87, .5, .38); box(c, p.dark, .05, -.82, .46, .06); box(c, p.dark, .05, -.7, .36, .05); box(c, p.glow, .05, -.58, .22, .07);
    return [.64, .96];
  },
  (c, p) => { // diner
    box(c, p.metal, -.65, -.42, 1.3, .42); c.fillStyle = p.wall; c.beginPath(); c.moveTo(-.68, -.4); c.quadraticCurveTo(-.66, -.54, -.5, -.54); c.lineTo(.5, -.54); c.quadraticCurveTo(.66, -.54, .68, -.4); c.fill();
    for (let i = 0; i < 6; i++) if (i !== 3) box(c, p.glow, -.57 + i * .2, -.34, .15, .15); box(c, p.dark, .03, -.34, .15, .34); box(c, p.wall, -.65, -.12, .68, .04); box(c, p.wall, .18, -.12, .47, .04); return [.68, .54];
  },
  (c, p) => { // pickup, parked for good
    c.fillStyle = p.wall; c.beginPath(); for (const [x, y] of [[-.55, -.12], [-.55, -.3], [-.02, -.3], [.05, -.5], [.27, -.5], [.35, -.31], [.55, -.27], [.57, -.12]]) c.lineTo(x, y); c.fill(); poly(c, p.glow, .06, -.31, .1, -.45, .24, -.45, .3, -.31); box(c, p.trim, -.55, -.22, .5, .025);
    for (const x of [-.34, .36]) { c.fillStyle = p.dark; c.beginPath(); c.arc(x, -.1, .1, 0, 7); c.fill(); c.fillStyle = p.metal; c.beginPath(); c.arc(x, -.1, .045, 0, 7); c.fill(); } return [.57, .5];
  },
];
const WALLS = ['a8402f', 'd9cfb8', '6f8f9c', 'c98a3a', '8a5a48', 'e3ddcf', '547a72', 'b86b4b'].map(hex);

/** One kudzu leaf: three broad lobes. */
function leafShape() {
  const p = new Path2D();
  p.moveTo(0, .5); p.bezierCurveTo(-.2, .5, -.62, .42, -.6, .02); p.bezierCurveTo(-.5, -.12, -.36, -.12, -.26, -.06); p.bezierCurveTo(-.34, -.36, -.12, -.6, 0, -.68);
  p.bezierCurveTo(.12, -.6, .34, -.36, .26, -.06); p.bezierCurveTo(.36, -.12, .5, -.12, .6, .02); p.bezierCurveTo(.62, .42, .2, .5, 0, .5); p.closePath();
  return p;
}

export interface Plot { site: SiteInfo; x: number; y: number; w: number; h: number }

export class Garden {
  canvas = document.createElement('canvas');
  plots: Plot[] = [];
  #sites: SiteInfo[] = [];
  #frame = 0;
  #leaf = leafShape();

  show(sites: SiteInfo[], grow: boolean) {
    this.#sites = sites;
    cancelAnimationFrame(this.#frame);
    const began = performance.now(), length = grow && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 900 : 0;
    const tick = () => {
      const t = length ? Math.min(1, (performance.now() - began) / length) : 1;
      this.#draw(1 - (1 - t) ** 3);
      if (t < 1) this.#frame = requestAnimationFrame(tick);
    };
    tick();
  }
  stop() { cancelAnimationFrame(this.#frame); }

  #draw(grown: number) {
    const cv = this.canvas, W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    const dpr = devicePixelRatio;
    if (cv.width !== Math.round(W * dpr)) cv.width = Math.round(W * dpr);
    if (cv.height !== Math.round(H * dpr)) cv.height = Math.round(H * dpr);
    const c = cv.getContext('2d')!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const now = new Date(), hour = now.getHours() + now.getMinutes() / 60, open = skyAt(hour), s = matchMedia('(prefers-color-scheme: dark)').matches ? dimmed(open, .5) : open, r = rng(7);
    const wash = c.createLinearGradient(0, 0, 0, H * .62);
    wash.addColorStop(0, css(s.top)); wash.addColorStop(1, css(s.low));
    c.fillStyle = wash; c.fillRect(0, 0, W, H);
    if (s.light < .6) for (let i = 0; i < 130; i++) { c.fillStyle = `rgb(235 238 255 / ${(.65 - s.light) * 2.4 * r()})`; c.fillRect(r() * W, r() * H * .5, 1.4, 1.4); }
    const day = (hour - 6) / 13, up = day > 0 && day < 1, arc = up ? day : ((hour + 5) % 24) / 11;
    c.fillStyle = up ? 'rgb(255 238 200 / .9)' : 'rgb(232 236 246 / .92)';
    c.beginPath(); c.arc(W * (.1 + .8 * arc), H * (.5 - .4 * Math.sin(arc * Math.PI)), up ? 24 : 15, 0, 7); c.fill();

    const ridge = (base: number, amp: number, step: number, colour: RGB, seed: number) => {
      const at = (x: number) => H * base - amp * (Math.sin(x / step + seed) + .5 * Math.sin(x / step * 2.3 + seed * 3) + .22 * Math.sin(x / step * 5.1 + seed));
      c.fillStyle = css(colour); c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 8; x += 8) c.lineTo(x, at(x)); c.lineTo(W, H); c.fill();
      return at;
    };
    ridge(.56, H * .035, 210, mix(s.far, s.low, .35), 1); ridge(.6, H * .022, 130, s.far, 4);
    const tree = ridge(.635, H * .01, 60, s.mid, 9);
    for (let x = 0; x < W; x += 9) { c.fillStyle = css(mix(s.mid, s.near, r() * .4)); c.beginPath(); c.ellipse(x, tree(x), 6 + r() * 6, 7 + r() * 13, 0, 0, 7); c.fill(); }

    // Three rows of ground, back to front. A site keeps its plot: rows fill in the order the sites were first seen.
    const wide = Math.max(1, W / H / 1.75), depth = [{ y: .7, size: .1, n: Math.round(7 * wide) }, { y: .8, size: .15, n: Math.round(6 * wide) }, { y: .93, size: .215, n: Math.round(5 * wide) }];
    const slots = depth.flatMap((d, row) => Array.from({ length: d.n }, (_, i) => ({ row, i }))).sort((a, b) => hash(`${a.row}.${a.i}`) - hash(`${b.row}.${b.i}`));
    // More sites than plots: the most visited ones stand, in the order they came.
    const standing = [...this.#sites].sort((a, b) => b.visits - a.visits).slice(0, slots.length).sort((a, b) => a.first - b.first);
    const placed = standing.map((site, k) => ({ site, ...slots[k] }));
    // The site's name picks its building; when others already have that kind, it takes the next one along.
    const built = new Map<number, number>();
    const kinds = new Map(standing.map(site => {
      const least = Math.min(...BUILDS.map((_, i) => built.get(i) ?? 0));
      let kind = hash(site.site) % BUILDS.length;
      while ((built.get(kind) ?? 0) > least) kind = (kind + 1) % BUILDS.length;
      built.set(kind, (built.get(kind) ?? 0) + 1);
      return [site.site, kind];
    }));
    this.plots = [];
    depth.forEach((d, row) => {
      const ground = ridge(d.y - .045, H * .007, 170, mix(s.field, s.near, row / 2), row * 2 + 3);
      if (row === 1) this.#road(c, W, H, s);
      const tuft = css(mix(mix(s.field, s.near, row / 2), s.light > .6 ? [225, 226, 150] : [40, 70, 60], .22), .7);
      c.strokeStyle = tuft; c.lineWidth = 1 + row * .5; c.beginPath();
      for (let i = 0; i < W / 9; i++) { const x = r() * W, y = ground(x) + r() * H * .1, t = 3 + row * 3; c.moveTo(x, y); c.lineTo(x - t * .4, y - t); c.moveTo(x, y); c.lineTo(x + t * .5, y - t * .9); }
      c.stroke();
      for (const p of placed.filter(p => p.row === row).sort((a, b) => a.i - b.i)) {
        const size = H * d.size * (.74 + .3 * Math.min(1, Math.log10(1 + p.site.visits) / 2.4)), rim = size * .7;
        const x = Math.max(rim, Math.min(W - rim, W * ((p.i + .5) / d.n) + (hash(p.site.site) % 100 / 100 - .5) * W / d.n * .28));
        this.#plot(c, p.site, x, ground(x) + H * .012, size, s, grown, row, kinds.get(p.site.site)!);
      }
    });
  }
  #road(c: C2, W: number, H: number, s: Sky) {
    const mid = (x: number) => H * .775 + H * .012 * Math.sin(x / 260 + 1);
    const band = (from: number, to: number, f: string) => { c.fillStyle = f; c.beginPath(); for (let x = 0; x <= W + 10; x += 10) c.lineTo(x, mid(x) + from); for (let x = W + 10; x >= 0; x -= 10) c.lineTo(x, mid(x) + to); c.fill(); };
    band(-H * .017, H * .021, css(mix(hex('a5533a'), s.near, 1 - s.light))); // red clay shoulders
    band(-H * .011, H * .014, css(s.road));
    c.strokeStyle = css(mix(hex('e2b53c'), s.road, 1 - s.light), .9); c.lineWidth = Math.max(1.2, H * .0022); c.setLineDash([H * .03, H * .03]); c.beginPath();
    for (let x = 0; x <= W + 10; x += 10) c.lineTo(x, mid(x) + H * .001);
    c.stroke(); c.setLineDash([]);
  }
  #plot(c: C2, site: SiteInfo, x: number, y: number, size: number, s: Sky, grown: number, row: number, kind: number) {
    const id = hash(site.site), wild = overgrowth(site.last, Date.now()), haze = (2 - row) * .13;
    const tone = (v: RGB) => css(mix(mix([10, 18, 34], v, .25 + .75 * s.light), s.low, haze));
    const lit = site.kept || wild < .08;
    const paint: Paint = { wall: tone(WALLS[(id >>> 8) % WALLS.length]), trim: tone([233, 228, 214]), roof: tone([84, 78, 84]), dark: tone([44, 42, 50]), metal: tone([150, 158, 162]),
      glow: s.light < .75 && lit ? 'rgb(255 208 122)' : tone([88, 112, 128]) };
    c.fillStyle = css([12, 24, 20], .22); c.beginPath(); c.ellipse(x, y, size * .62, size * .055, 0, 0, 7); c.fill();
    c.save(); c.translate(x, y); c.scale(size * (id & 1 ? -1 : 1), size);
    const [half, high] = BUILDS[kind](c, paint);
    c.restore();
    this.plots.push({ site, x: x - half * size, y: y - high * size, w: half * size * 2, h: high * size });

    // The vine climbs from the ground: a soft green mass first, then leaves over it, thinning towards the top.
    const cover = wild * grown;
    if (cover <= 0) return;
    const r = rng(id), leaf = Math.max(5, size * .085), wide = half * size * (1.08 + .42 * cover), top = high * size * Math.min(.9, .12 + cover * .85);
    // A blanket, not a bush: up the walls, sagging between the high points, trailing off along the ground, the roof still showing.
    const edge = (u: number) => {
      const a = Math.abs(u), wall = 1 / (1 + Math.exp((a - .7) * 16)), skirt = .16 * (1 - a);
      return top * (wall * (.8 + .13 * Math.sin(u * 6.5 + id % 7) + .09 * Math.sin(u * 15 + id % 5)) + skirt);
    };
    const green = (t: number) => mix(mix([10, 22, 24], mix([52, 92, 44], [138, 178, 78], t), .3 + .7 * s.light), s.low, haze);
    c.fillStyle = css(green(.05), .55 + .4 * cover); c.beginPath(); c.moveTo(x - wide, y + 2);
    for (let u = -1; u <= 1.001; u += .05) c.lineTo(x + u * wide, y - edge(u) * .93);
    c.lineTo(x + wide, y + 2); c.fill();
    const flowers: [number, number][] = [];
    const count = Math.round((wide * 2 * top) / (leaf * leaf) * 2.1 + 14 * cover);
    const spots = Array.from({ length: Math.min(900, count) }, () => { const u = r() * 2 - 1; return { u, v: r() ** .8, t: r(), a: (r() - .5) * 1.7, k: .7 + r() * .6 }; }).sort((a, b) => b.v - a.v);
    for (const { u, v, t, a, k } of spots) {
      const px = x + u * wide, py = y - edge(u) * v;
      c.save(); c.translate(px, py); c.rotate(a); c.scale(leaf * k, leaf * k); c.fillStyle = css(green(.15 + t * .5 + v * .35)); c.fill(this.#leaf); c.restore();
      if (site.kept && t > .93) flowers.push([px, py]);
    }
    for (const [fx, fy] of flowers) for (let i = 0; i < 6; i++) { c.fillStyle = css(mix([150, 62, 150], [214, 130, 200], i / 5)); c.beginPath(); c.arc(fx + (i % 2 ? 1.6 : -1.6), fy - i * leaf * .2, leaf * (.3 - i * .035), 0, 7); c.fill(); }
  }
}
