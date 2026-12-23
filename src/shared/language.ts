/** The most ordinary words of languages written in Latin letters. No two lists are alike enough to be mixed up over a paragraph. */
const WORDS: Record<string, string> = {
  en: 'the of and to in is that for it with as was on be by this are have from at not you which but his they an or were has their been can more will we all about there would',
  es: 'de la que el en y los se del las un por con una su para es al lo como más pero sus le ha este ya cuando también fue está son entre muy sin sobre hay desde nos',
  fr: 'de la le et les des en un du une que est pour qui dans par plus pas sur au ne se ce il sont avec cette mais être ou aux ses comme nous leur été elle vous ont ces',
  de: 'der die und in den von zu das mit sich des auf für ist im dem nicht ein eine als auch es an werden aus er hat dass sie nach wird bei einer um am sind noch wie einem über einen so zum war',
  it: 'di che la il un è per in una sono del non con si le da della più nel dei alla come ha anche gli al ma delle lo i ed questo stato nella essere dal dalla cui ai',
  pt: 'de a o que e do da em um para é com não uma os no se na por mais as dos como mas foi ao ele das tem à seu sua ou ser quando muito há nos já está também são pelo pela',
  nl: 'de het een van en in is dat op te zijn met voor niet die aan er om ook als dan maar bij nog uit naar door over ze zich wordt was worden heeft wel deze werd kan geen',
  sv: 'och i att det som en på är av för med till den har de inte om ett han men var jag sig från vi så kan när år under också efter eller nu där mot ska skulle vid',
  da: 'og i at det en den til er som på de med han af for ikke der var et har men sig om vi så kan fra hvor efter også eller nu blev skulle hvad når ville være ud op',
  nb: 'og i det på som er en til å av for at med har ikke de den om et var men han fra seg så vi kan ble også etter eller når skal nå bli ut mot blir etter hva være',
  fi: 'ja on ei että oli se hän mutta ovat kuin myös joka niin mukaan sekä vain jo kun nyt tai sen ole hänen mitä tämä vuoden jos noin ollut ennen kanssa voi jälkeen olla',
  is: 'og að í á sem er var til það við um með hann en af fyrir ekki eru því þar hafa þeir frá verið svo hefur hún þetta voru eða',
  pl: 'w i na z do się nie to że jest o jak po co ale za od przez przy dla są tym był jego tylko tak już być oraz jej może które który było roku go ich ma',
  cs: 'a se v na je že o s z do i to k ve pro za by ale jsou po jako podle od však jeho který byl jen která bylo při které nebo být také již až roku má před',
  sk: 'a sa v na je že o s z do i to k vo pre za by ale sú po ako podľa od však jeho ktorý bol len ktorá bolo pri ktoré alebo byť aj už až roku má pred',
  hu: 'a az és hogy nem is egy meg de csak már ez volt el még van mint ki vagy azt azonban lehet kell nagyon ezt minden után pedig szerint között akkor aki majd',
  ro: 'de și în a la cu pe care nu o din că un se mai fi este pentru au o fost sunt sau ca dar această acest ce după lui prin fost aceasta fără între însă când',
  tr: 've bir bu da de için ile çok olarak daha gibi o en ne kadar olan sonra var ama değil her ki ise oldu olduğu bunu türk veya göre yeni iki diye şey ben',
  id: 'yang dan di dengan untuk ini dari itu dalam tidak pada akan adalah ke mereka karena juga telah oleh sebagai dia ada kami tersebut bisa atau saya lebih anda seorang satu dapat secara seperti banyak memiliki sebuah menjadi namun beberapa',
  ms: 'yang dan di dengan untuk ini dari itu dalam tidak pada akan adalah ke mereka kerana juga telah oleh sebagai dia ada kami tersebut boleh atau saya lebih anda seorang ialah iaitu bagi boleh daripada kepada sahaja merupakan serta manakala mempunyai',
  vi: 'và của là có trong được cho không một các với người đã những này để khi đến từ về tại theo như ra năm cũng ông vào sẽ nhiều sau',
  ca: 'de la i el que en a les per els un amb del una és no al es més dels com va seva han aquest són o ha també però aquesta seu entre molt fou anys',
  gl: 'de a o que e do da en un para é con non unha os no se na por máis as dos como pero foi ao das ten á seu súa ou ser cando moi tamén hai nos xa pola polo',
  eu: 'eta da ez bat du ere dira egin zuen izan den baina dute hau egiten bere beste behar hori ziren baino baita dela gero nahi arte berri oso urte',
  hr: 'i u je se na da su od za s a o koji ne kao iz što do bi će ali koja nije samo te ili po koje biti sam još bio prema prije kod godine može nakon',
  sl: 'in je v na se da so za ki pa ne z s bi po tudi od ni kot o ali še bil ko bilo lahko pri kar več leta ter med samo če sem njegov ima zelo tako oziroma vse kjer zaradi lahko pod sta drugi',
  et: 'ja on ei et see oli ta kui mis ka aga oma ning või siis nii välja seda mida kes selle aasta juba veel ole pole üle kuid pärast eesti mitte',
  lv: 'un ir ar no par ka uz bija kas lai gan bet arī tas tika vai to pēc tā kā gada viņš būt nav ko pie var tikai savu jau līdz šis',
  lt: 'ir yra į kad su iš tai buvo kaip o ne bet jis metų ar už jo nuo dėl po taip jau tik apie gali savo prie dar pagal jos kai iki',
  sq: 'të e në dhe i një për me nga që u se është ka më si do nuk ai kjo tij por janë ishte edhe pas kanë duke ky mund',
  az: 'və bir bu ki ilə üçün də da olan o ən daha sonra ildə çox var kimi isə onun edir olaraq görə idi lakin nə hər olub dən',
  af: 'die van en in is het nie n dat te wat hy vir op met sy was om aan as word sal ook deur by hulle maar kan een wees uit sê na tot ander baie meer of wanneer hierdie',
  tl: 'ang ng sa na mga at ay ni si para ito hindi siya kay niya may isang nang kanyang ko mo pa rin lang kung ako dahil nila',
};
const LISTS = Object.entries(WORDS).map(([code, words]) => [code, new Set(words.split(' '))] as const);
/** A word that few languages have says more than one that many share. */
const WEIGHT = new Map<string, number>();
for (const [, list] of LISTS) for (const w of list) WEIGHT.set(w, (WEIGHT.get(w) ?? 0) + 1);
for (const [w, n] of WEIGHT) WEIGHT.set(w, 1 / n);
/** Languages that share an alphabet, told apart by letters or words only they have. The first is what it is when nothing says otherwise. */
const has = (text: string, re: RegExp) => (text.match(re) ?? []).length;
function byLetters(text: string): string | null {
  const count = { cyrl: has(text, /\p{Script=Cyrillic}/gu), arab: has(text, /\p{Script=Arabic}/gu), kana: has(text, /[\u3040-\u30ff]/g), han: has(text, /\p{Script=Han}/gu), hang: has(text, /\p{Script=Hangul}/gu), deva: has(text, /\p{Script=Devanagari}/gu) };
  const all = has(text, /\p{L}/gu), most = (n: number) => n > 12 && n > all * 0.4;
  if (most(count.kana + count.han) && count.kana > count.han * 0.08) return 'ja';
  if (most(count.hang)) return 'ko';
  if (most(count.han)) return has(text, /[這個們來時會對學國說發經過還點為與關開問體現實點當將從]/g) > has(text, /[这个们来时会对学国说发经过还点为与关开问体现实当将从]/g) ? 'zh-Hant' : 'zh-Hans';
  if (most(count.cyrl)) return has(text, /ў/gi) ? 'be' : has(text, /[їєґі]/gi) > count.cyrl * 0.01 ? 'uk' : has(text, /[ђћљњџј]/gi) ? 'sr' : has(text, /[ыэё]/gi) ? 'ru' : has(text, /ъ|(?<!\p{L})(на|се|от|са|е|да|че)(?!\p{L})/gu) > text.length / 60 ? 'bg' : 'ru';
  if (most(count.arab)) return has(text, /[ٹڈڑںے]/g) ? 'ur' : has(text, /[ېۆۈۋ]/g) ? 'ug' : has(text, /[پچژگی]/g) > count.arab * 0.02 ? 'fa' : 'ar';
  if (most(count.deva)) return has(text, /ळ|(?<!\p{L})(आहे|आणि|होते|या|हे)(?!\p{L})/gu) > has(text, /(?<!\p{L})(है|और|के|में|की)(?!\p{L})/gu) ? 'mr' : 'hi';
  for (const [code, script] of [['el', 'Greek'], ['he', 'Hebrew'], ['th', 'Thai'], ['bn', 'Bengali'], ['ta', 'Tamil'], ['te', 'Telugu'], ['kn', 'Kannada'], ['ml', 'Malayalam'], ['gu', 'Gujarati']]) if (most(has(text, new RegExp(`\\p{Script=${script}}`, 'gu')))) return code;
  return null;
}
/** The language a text is in, or null when there is too little of it to say. */
export function detect(text: string): string | null {
  const letters = byLetters(text);
  if (letters) return letters;
  const words = text.toLowerCase().match(/\p{Script=Latin}[\p{Script=Latin}\p{M}]*/gu) ?? [];
  if (words.length < 12) return null;
  const score = LISTS.map(([code, list]) => { const hits = words.filter(w => list.has(w)); return { code, hits: hits.length, sum: hits.reduce((n, w) => n + 0.35 + WEIGHT.get(w)!, 0) }; }).sort((a, b) => b.sum - a.sum), [first, second] = score;
  if (first.hits < 4 || first.hits < words.length * 0.09) return null;
  return first.sum > second.sum * 1.04 ? first.code : null;
}
/** As the translator names them. */
export function normal(tag: string): string {
  const t = tag.trim().toLowerCase().replaceAll('_', '-'), code = t.split('-')[0];
  if (code === 'zh') return /hant|tw|hk|mo/.test(t) ? 'zh-Hant' : 'zh-Hans';
  if (code === 'sr' && /latn/.test(t)) return 'hr';
  return { no: 'nb', nn: 'nb', iw: 'he', in: 'id', fil: 'tl', sh: 'hr' }[code] ?? code;
}
/** What the page is in: its own words before what it says of itself, as many pages say English and are not. */
export function languageOf(declared: string, sample: string): string | null {
  const own = /^[a-z]{2,3}([-_][a-z0-9]+)*$/i.test(declared.trim()) ? normal(declared) : null, found = detect(sample);
  if (found && own && [['hr', 'sr', 'bs', 'sl'], ['id', 'ms'], ['nb', 'da'], ['cs', 'sk'], ['es', 'gl', 'ca', 'pt'], ['zh-Hans', 'zh-Hant'], ['ru', 'bg', 'be', 'uk', 'sr']].some(g => g.includes(own) && g.includes(found))) return own;
  return found ?? own;
}
