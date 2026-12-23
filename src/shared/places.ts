export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const STATES = 'AL Alabama,AK Alaska,AZ Arizona,AR Arkansas,CA California,CO Colorado,CT Connecticut,DE Delaware,DC District of Columbia,FL Florida,GA Georgia,HI Hawaii,ID Idaho,IL Illinois,IN Indiana,IA Iowa,KS Kansas,KY Kentucky,LA Louisiana,ME Maine,MD Maryland,MA Massachusetts,MI Michigan,MN Minnesota,MS Mississippi,MO Missouri,MT Montana,NE Nebraska,NV Nevada,NH New Hampshire,NJ New Jersey,NM New Mexico,NY New York,NC North Carolina,ND North Dakota,OH Ohio,OK Oklahoma,OR Oregon,PA Pennsylvania,PR Puerto Rico,RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,TX Texas,UT Utah,VT Vermont,VA Virginia,WA Washington,WV West Virginia,WI Wisconsin,WY Wyoming'
  .split(',').map(s => [s.slice(0, 2), s.slice(3)]);
const name = (code: string, language: string) => { try { return new Intl.DisplayNames([language], { type: 'region' }).of(code) ?? ''; } catch { return ''; } };
/** The ways a country is written in a list to choose from; or, given a country too, a state of the USA. */
export function regionNames(code: string, country?: string): string[] {
  if (country !== undefined) return country !== 'US' ? [] : STATES.find(s => s.some(n => n.toLowerCase() === code.trim().toLowerCase())) ?? [];
  const english = name(code, 'en');
  return [code, english, name(code, globalThis.navigator?.language ?? 'en'), ...(code === 'US' ? ['USA', 'United States of America'] : code === 'GB' ? ['UK', 'Great Britain'] : []), `${english} (${code})`];
}
const CODES = 'AD AE AF AG AI AL AM AO AR AT AU AW AZ BA BB BD BE BF BG BH BI BJ BM BN BO BR BS BT BW BY BZ CA CD CF CG CH CI CL CM CN CO CR CU CV CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FM FR GA GB GD GE GH GI GL GM GN GQ GR GT GW GY HK HN HR HT HU ID IE IL IN IQ IR IS IT JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MG MH MK ML MM MN MO MR MT MU MV MW MX MY MZ NA NE NG NI NL NO NP NR NZ OM PA PE PG PH PK PL PR PS PT PW PY QA RO RS RU RW SA SB SC SD SE SG SI SK SL SM SN SO SR SS ST SV SY SZ TD TG TH TJ TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VN VU WS XK YE ZA ZM ZW'.split(' ');
export const countries = () => CODES.map(code => ({ code, name: name(code, 'en') || code })).sort((a, b) => a.name.localeCompare(b.name));
export const countryCode = (text: string) => { const t = text.trim().toLowerCase(); return !t ? '' : CODES.find(c => regionNames(c).some(n => n.toLowerCase() === t)) ?? ''; };
