export type Purpose = 'name' | 'given-name' | 'family-name' | 'organization' | 'street-address' | 'address-line1' | 'address-line2' | 'address-level2' | 'address-level1' | 'postal-code' | 'country' | 'tel' | 'email'
  | 'cc-name' | 'cc-number' | 'cc-exp' | 'cc-exp-month' | 'cc-exp-year';
export type Values = Partial<Record<Purpose, string>>;
export interface Rect { x: number; y: number; width: number; height: number }
/** What a page's field asks for. It comes from the page's process, so none of it is to be trusted. */
export interface Asked {
  id: number; rect: Rect; kind: 'user' | 'pass' | 'new' | 'card' | 'address'; typed: string; /** What the name's field holds already. */ name: string; has: { user: boolean; pass: boolean };
  /** For a new password: how long it may be, and whether it is surely a new one. */ max: number; sure: boolean;
  /** For cards and addresses: what this field is for, then what the others around it are for. */ purposes: Purpose[];
  /** The page takes a passkey here. */ passkey: boolean;
}

export function luhn(number: string) {
  if (!/^\d{12,19}$/.test(number)) return false;
  let sum = 0;
  for (let i = 0; i < number.length; i++) { let d = +number[number.length - 1 - i]; if (i % 2 && (d *= 2) > 9) d -= 9; sum += d; }
  return sum % 10 === 0;
}
const BRANDS: [string, RegExp][] = [['Visa', /^4/], ['Mastercard', /^(5[1-5]|2[2-7])/], ['American Express', /^3[47]/], ['Discover', /^6(011|5|4[4-9])/], ['Diners Club', /^3(0|6|8)/], ['JCB', /^35/], ['UnionPay', /^62/]];
export const cardLabel = (number: string) => `${BRANDS.find(([, r]) => r.test(number))?.[0] ?? 'Card'} ending ${number.slice(-4)}`;
/** A month and a year from what was typed as a card's end: 4/28, 04/2028, 2028-04. */
export function cardEnd(v: Values): { month: number; year: number } | null {
  const both = /^\s*(\d{4})-(\d{1,2})\s*$/.exec(v['cc-exp'] ?? ''), parts = both ? [both[2], both[1]] : /^\s*(\d{1,2})\s*[/\- ]?\s*(\d{4}|\d{2})\s*$/.exec(v['cc-exp'] ?? '')?.slice(1);
  const month = +(v['cc-exp-month'] ?? parts?.[0] ?? NaN), year = +(v['cc-exp-year'] ?? parts?.[1] ?? NaN);
  return month >= 1 && month <= 12 && year >= 0 && year < 2100 ? { month, year: year < 100 ? 2000 + year : year } : null;
}
