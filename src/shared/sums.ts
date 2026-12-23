/** Sums and measures worked out in the address bar: "12*7+3", "15% of 80", "5 miles in km". Null when it is not one. */
const UNITS: [kind: string, name: string, size: number, words: string][] = [
  ['length', 'mm', .001, 'mm millimetre millimetres millimeter millimeters'], ['length', 'cm', .01, 'cm centimetre centimetres centimeter centimeters'], ['length', 'm', 1, 'm metre metres meter meters'], ['length', 'km', 1000, 'km kilometre kilometres kilometer kilometers'],
  ['length', 'in', .0254, 'in inch inches "'], ['length', 'ft', .3048, "ft foot feet '"], ['length', 'yd', .9144, 'yd yard yards'], ['length', 'miles', 1609.344, 'mi mile miles'], ['length', 'nautical miles', 1852, 'nmi'],
  ['weight', 'mg', 1e-6, 'mg milligram milligrams'], ['weight', 'g', .001, 'g gram grams gramme grammes'], ['weight', 'kg', 1, 'kg kilo kilos kilogram kilograms'], ['weight', 't', 1000, 't tonne tonnes'], ['weight', 'oz', .028349523125, 'oz ounce ounces'], ['weight', 'lb', .45359237, 'lb lbs pound pounds'], ['weight', 'st', 6.35029318, 'st stone stones'], ['weight', 'US tons', 907.18474, 'ton tons'],
  ['volume', 'ml', .001, 'ml millilitre millilitres milliliter milliliters'], ['volume', 'cl', .01, 'cl'], ['volume', 'l', 1, 'l litre litres liter liters'], ['volume', 'tsp', .00492892159375, 'tsp teaspoon teaspoons'], ['volume', 'tbsp', .01478676478125, 'tbsp tablespoon tablespoons'], ['volume', 'fl oz', .0295735295625, 'floz'], ['volume', 'cups', .2365882365, 'cup cups'], ['volume', 'pints', .473176473, 'pt pint pints'], ['volume', 'quarts', .946352946, 'qt quart quarts'], ['volume', 'gallons', 3.785411784, 'gal gallon gallons'],
  ['area', 'm²', 1, 'm2 sqm'], ['area', 'km²', 1e6, 'km2'], ['area', 'ha', 1e4, 'ha hectare hectares'], ['area', 'acres', 4046.8564224, 'acre acres'], ['area', 'sq ft', .09290304, 'sqft ft2'], ['area', 'sq miles', 2589988.110336, 'mi2'],
  ['speed', 'km/h', 1 / 3.6, 'km/h kmh kph'], ['speed', 'mph', .44704, 'mph mi/h'], ['speed', 'm/s', 1, 'm/s'], ['speed', 'knots', 1852 / 3600, 'kn knot knots'],
  ['time', 's', 1, 's sec secs second seconds'], ['time', 'minutes', 60, 'min mins minute minutes'], ['time', 'hours', 3600, 'h hr hrs hour hours'], ['time', 'days', 86400, 'd day days'], ['time', 'weeks', 604800, 'week weeks'], ['time', 'years', 31557600, 'year years'],
  ['data', 'B', 1, 'b byte bytes'], ['data', 'kB', 1e3, 'kb kilobyte kilobytes'], ['data', 'MB', 1e6, 'mb megabyte megabytes'], ['data', 'GB', 1e9, 'gb gigabyte gigabytes'], ['data', 'TB', 1e12, 'tb terabyte terabytes'], ['data', 'KiB', 1024, 'kib'], ['data', 'MiB', 1048576, 'mib'], ['data', 'GiB', 1073741824, 'gib'],
  ['heat', '°C', 0, 'c °c celsius centigrade'], ['heat', '°F', 0, 'f °f fahrenheit'], ['heat', 'K', 0, 'k kelvin'],
];
const unit = (word: string) => UNITS.find(u => u[3].split(' ').includes(word.toLowerCase()));
const kelvin = (n: number, u: string) => u === 'K' ? n : u === '°C' ? n + 273.15 : (n - 32) / 1.8 + 273.15, from = (k: number, u: string) => u === 'K' ? k : u === '°C' ? k - 273.15 : (k - 273.15) * 1.8 + 32;

export function show(n: number) {
  if (!Number.isFinite(n)) return null;
  const a = Math.abs(n), r = +n.toPrecision(12);
  return a && (a >= 1e15 || a < 1e-6) ? String(+n.toPrecision(7)).replace('e+', 'e') : r.toLocaleString('en-US', { maximumFractionDigits: a >= 100 ? 4 : 8 });
}

/** The usual order: brackets, powers, signs, times and by, plus and minus. A number followed by % is hundredths; "a + b%" adds that part of a. */
function work(text: string): number | null {
  const t = text.replace(/(\d),(?=\d{3}(\D|$))/g, '$1').replace(/[×·]/g, '*').replace(/÷/g, '/').replace(/[−–]/g, '-').replace(/\*\*/g, '^').replace(/\bof\b/gi, '*').replace(/(\d)\s*x\s*(?=\d)/gi, '$1*');
  const parts = t.match(/\d+\.?\d*(e[+-]?\d+)?|\.\d+|pi\b|π|sqrt\b|√|[-+*/^()%]|\S/gi) ?? [];
  let i = 0;
  const take = (c: string) => parts[i] === c && !!++i;
  const atom = (): number => {
    const p = parts[i++] ?? '';
    if (p === '(') { const n = sum(); if (!take(')') && i < parts.length) throw 0; return n; }
    if (/^(sqrt|√)$/i.test(p)) return Math.sqrt(atom());
    if (/^(pi|π)$/i.test(p)) return Math.PI;
    if (/^[\d.]/.test(p)) return +p;
    throw 0;
  };
  const power = (): number => { const n = atom(); return take('^') ? n ** sign() : n; };
  const sign = (): number => take('-') ? -sign() : take('+') ? sign() : power();
  let hundredths = false;
  const part = (): number => { const n = sign(); hundredths = take('%'); return hundredths ? n / 100 : n; };
  const times = (): number => { let n = part(); for (;;) if (take('*')) { n *= part(); hundredths = false; } else if (take('/')) { n /= part(); hundredths = false; } else return n; };
  const sum = (): number => { let n = times(); for (;;) { const by = take('+') ? 1 : take('-') ? -1 : 0; if (!by) { hundredths = false; return n; } const m = times(); n += by * (hundredths ? n * m : m); } };
  try { const n = sum(); return i === parts.length ? n : null; } catch { return null; }
}

export function answer(text: string): string | null {
  const t = text.trim().replace(/^=|=$/g, '').trim();
  if (!t || t.length > 200) return null;
  const m = /^(-?[\d.,]*\d(?:\s*[-+*/^]\s*[\d.]+)*)\s*([a-z°"'/]+\d?)\s+(?:in|to|as|into)\s+([a-z°"'/]+\d?)$/i.exec(t);
  if (m) {
    const n = work(m[1]), a = unit(m[2]), b = unit(m[3]);
    if (n === null || !a || !b || a[0] !== b[0] || a === b) return null;
    const got = show(a[0] === 'heat' ? +from(kelvin(n, a[1]), b[1]).toFixed(2) : +(n * a[2] / b[2]).toPrecision(6));
    return got && `${got} ${b[1]}`;
  }
  // Something has to be worked out: "2026", "24/7" on its own and a telephone number are not sums.
  if (!/\d/.test(t) && !/^(pi|π)/i.test(t) || !/[-+*/^×÷·%√]|sqrt|\d\s*x\s*\d|\bof\b/i.test(t.replace(/^[-+]/, ''))) return null;
  if (!text.includes('=') && (/^\d{1,2}\/\d{1,2}(\/\d+)?$/.test(t) || /^\+?\d+([- ]\d+)+$/.test(t))) return null;
  const n = work(t);
  return n === null ? null : show(n);
}
