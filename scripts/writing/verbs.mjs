/**
 * Every form of a Spanish verb, from its infinitive: tenses, participles and
 * orders with pronouns («agrégaselo»). What changes in the stem is read from
 * the corpus (`count`) or listed in CHANGES and PREFIXED.
 */
const strip = (w) => w.normalize('NFD').replace(/[\u0300\u0301]/g, '').normalize('NFC')
const ACUTE = { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú' }
function nuclei(w) {
  // Positions of the vowel that carries each syllable.
  const out = []
  const s = w
  for (let i = 0; i < s.length; i += 1) {
    if (!/[aeiouáéíóúü]/.test(s[i])) continue
    if (s[i] === 'u' && /[gq]/.test(s[i - 1] || '') && /[eiéí]/.test(s[i + 1] || '')) continue
    let j = i
    while (j + 1 < s.length && /[aeiouáéíóúü]/.test(s[j + 1])) j += 1
    const run = s.slice(i, j + 1)
    // Split hiatuses between strong vowels.
    let strong = -1
    for (let k = 0; k < run.length; k += 1) {
      if (/[aeoáéóíú]/.test(run[k])) {
        if (strong >= 0) out.push(i + strong)
        strong = k
      }
    }
    out.push(i + (strong >= 0 ? strong : run.length - 1))
    i = j
  }
  return out
}
function stressOf(base) {
  const n = nuclei(base)
  const marked = [...base].findIndex((c) => /[áéíóú]/.test(c))
  if (marked >= 0) return marked
  if (n.length < 2) return n[0]
  return /[aeiouns]$/.test(base) ? n[n.length - 2] : n[n.length - 1]
}
function withClitics(base, clitics) {
  const at = stressOf(base)
  const bare = [...base]
  const hiatus = /[íú]/.test(bare[at]) && /[aeo]/.test((bare[at - 1] || '') + (bare[at + 1] || ''))
  if (hiatus) return base + clitics
  bare[at] = strip(bare[at])
  const word = bare.join('') + clitics
  const n = nuclei(word)
  const place = n.length - n.indexOf(at) // 1 = last syllable
  const needs = place >= 3 || (place === 2 && !/[aeiouns]$/.test(word)) || (place === 1 && /[aeiouns]$/.test(word) && n.length > 1)
  if (!needs || at === undefined || n.indexOf(at) < 0) return word
  return word.slice(0, at) + (ACUTE[word[at]] || word[at]) + word.slice(at + 1)
}
const ONE = ['me', 'te', 'se', 'lo', 'la', 'los', 'las', 'le', 'les', 'nos']
const TWO = ['me', 'te', 'se', 'nos'].flatMap((a) => ['lo', 'la', 'los', 'las'].map((b) => a + b)).concat(['seme', 'sete', 'sele', 'seles', 'senos'])
export const CLITICS = [...ONE, ...TWO]

function beforeE(stem, orig) { // -car -gar -zar -guar
  if (/gu$/.test(orig)) return stem.replace(/gu$/, 'gü')
  return stem.replace(/c$/, 'qu').replace(/g$/, 'gu').replace(/z$/, 'c')
}
function beforeA(stem, ending) { // -ger -gir -guir -quir -cer -cir
  if (/[aeiouáéíóú]c$/.test(stem)) return stem + '·' // -zco, handled apart
  return stem.replace(/([nr])c$/, '$1z').replace(/gu$/, 'g').replace(/qu$/, 'c').replace(/g$/, (m) => (ending === 'gu' ? m : 'j'))
}

const PREFIXED = {
  tener: { list: 'tener mantener obtener contener detener retener sostener abstener entretener atener', first: 'teng', pret: 'tuv', fut: 'tendr', imp: 'ten', change: 'tien' },
  venir: { list: 'venir prevenir intervenir convenir devenir provenir sobrevenir reconvenir', first: 'veng', pret: 'vin', fut: 'vendr', imp: 'ven', change: 'vien', ger: 'viniendo' },
  poner: { list: 'poner componer disponer exponer imponer proponer suponer oponer reponer deponer interponer contraponer anteponer sobreponer posponer recomponer descomponer yuxtaponer superponer presuponer', first: 'pong', pret: 'pus', fut: 'pondr', imp: 'pon', part: 'puesto' },
  hacer: { list: 'hacer rehacer deshacer', first: 'hag', pret: 'hic', fut: 'har', imp: 'haz', part: 'hecho' },
  decir: { list: 'decir contradecir predecir bendecir maldecir desdecir', first: 'dig', pret: 'dij', fut: 'dir', imp: 'di', change: 'dic', part: 'dicho', ger: 'diciendo' },
  traer: { list: 'traer atraer extraer contraer distraer sustraer abstraer retraer', first: 'traig', pret: 'traj', part: 'traído', ger: 'trayendo' },
  ducir: { list: 'traducir producir conducir introducir reducir deducir inducir reproducir seducir aducir', first: 'duzc', pret: 'duj', part: 'ducido', ger: 'duciendo' },
  salir: { list: 'salir sobresalir', first: 'salg', fut: 'saldr', imp: 'sal' },
  valer: { list: 'valer equivaler prevalecer', first: 'valg', fut: 'valdr', imp: 'vale' },
}
const J_PRET = /^(traj|dij|duj)$/
const tables = {
  ar: { pres: ['o', 'as', 'a', 'amos', 'áis', 'an', 'ás'], imp: ['aba', 'abas', 'ábamos', 'abais', 'aban'], pret: ['é', 'aste', 'ó', 'amos', 'asteis', 'aron'], subj: ['e', 'es', 'emos', 'éis', 'en', 'és'], past: ['ara', 'aras', 'áramos', 'arais', 'aran', 'ase', 'ases', 'ásemos', 'aseis', 'asen'], ger: 'ando', part: 'ado' },
  er: { pres: ['o', 'es', 'e', 'emos', 'éis', 'en', 'és'], imp: ['ía', 'ías', 'íamos', 'íais', 'ían'], pret: ['í', 'iste', 'ió', 'imos', 'isteis', 'ieron'], subj: ['a', 'as', 'amos', 'áis', 'an', 'ás'], past: ['iera', 'ieras', 'iéramos', 'ierais', 'ieran', 'iese', 'ieses', 'iésemos', 'ieseis', 'iesen'], ger: 'iendo', part: 'ido' },
}
tables.ir = { ...tables.er, pres: ['o', 'es', 'e', 'imos', 'ís', 'en', 'ís'] }
const FUT = ['é', 'ás', 'á', 'emos', 'éis', 'án', 'ía', 'ías', 'íamos', 'íais', 'ían']

const CHANGES = {
  ie: new Set('acertar apretar arrendar asentir atravesar calentar cerrar comenzar confesar consentir convertir defender despertar desmentir discernir disentir divertir empezar encender encerrar encomendar enmendar entender enterrar extender fregar gobernar helar herir hervir ingerir invertir manifestar mentir merendar negar nevar pensar perder preferir presentir querer recomendar referir regar resentir reventar segar sembrar sentar sentir serrar sugerir temblar tender transferir tropezar'.split(' ')),
  ue: new Set('acordar acostar almorzar apostar aprobar avergonzar colar colgar comprobar consolar contar costar demostrar descolgar desenvolver devolver doler dormir encontrar envolver esforzar forzar llover moler morder morir mostrar mover poder probar promover recordar reforzar remover renovar resolver revolver rodar rogar soler soltar sonar soñar tostar tronar volar volcar volver'.split(' ')),
  i: new Set('competir concebir conseguir corregir derretir despedir elegir freír impedir medir pedir perseguir proseguir reír rendir repetir seguir servir sonreír vestir'.split(' ')),
}
function plural(part) { return [part, part.slice(0, -1) + 'a', part + 's', part.slice(0, -1) + 'as'] }

/** All forms of one verb. `count(word)` is its frequency in the corpus. */
export function conjugate(infinitive, count) {
  const forms = new Set([infinitive])
  const add = (...w) => { for (const x of w) if (x && !x.includes('·')) forms.add(x) }
  const ending = infinitive.slice(-2).replace('í', 'i'); const stem = infinitive.slice(0, -2)
  const t = tables[ending]
  const imperatives = []
  const irregular = Object.entries(PREFIXED).find(([, v]) => v.list.split(' ').includes(infinitive))
  // Diphthongs and closings, read from the corpus or known.
  const seen = (s) => (ending === 'ar' ? count(s + 'a') + count(s + 'an') : count(s + 'e') + count(s + 'en'))
  let changed = stem; let closed = ''
  const last = stem.match(/^(.*)([eou])([^aeiouáéíóú]+(?:(?<=[gq])u)?)$/)
  if (last && !irregular) {
    const options = last[2] === 'e' ? ['ie', 'i'] : ['ue']
    for (const o of options) {
      if (o === 'i' && ending !== 'ir') continue
      let c = last[1] + o + last[3]
      if (/^(ie|ue)/.test(c)) c = c.startsWith('ie') ? 'y' + c.slice(1) : 'h' + c
      if ((seen(c) > seen(stem) * 1.5 && seen(c) >= 2) || CHANGES[o]?.has(infinitive)) { changed = c; break }
    }
    if (ending === 'ir') {
      const c = last[1] + (last[2] === 'e' ? 'i' : 'u') + last[3]
      if (last[2] !== 'u' && (changed !== stem || count(c + 'ió') > count(stem + 'ió'))) closed = c
    }
  }
  if (irregular) {
    const [base, v] = irregular; const prefix = infinitive.slice(0, -base.length)
    const p = (x) => prefix + x
    const present = v.change ? p(v.change) : stem
    add(...t.pres.map((e, i) => (i === 0 ? p(v.first) + 'o' : [1, 2, 5].includes(i) ? present + e : stem + e)))
    add(...t.imp.map((e) => stem + e))
    add(...t.subj.map((e) => p(v.first) + e))
    if (v.pret) {
      const s = p(v.pret); const j = J_PRET.test(v.pret)
      add(s + 'e', s + 'iste', (v.pret === 'hic' ? p('hiz') : s) + 'o', s + 'imos', s + 'isteis', s + (j ? 'eron' : 'ieron'))
      add(...t.past.map((e) => s + (j ? e.replace(/^i/, '').replace(/^é/, 'é') : e)))
    } else { add(...t.pret.map((e) => stem + e), ...t.past.map((e) => stem + e)) }
    add(...FUT.map((e) => (v.fut ? p(v.fut) : infinitive) + e))
    const part = v.part ? p(v.part) : stem + t.part; add(...plural(part))
    const ger = v.ger ? p(v.ger) : stem + t.ger; add(ger)
    const tu = v.imp ? p(v.imp) : present + 'e'
    const accent = prefix && /^(ten|ven|pon)$/.test(v.imp || '') ? tu.replace(/[eo](?=n$)/, (c) => ACUTE[c]) : tu
    add(accent, p(v.first) + 'a', p(v.first) + 'an', stem + (ending === 'er' ? 'é' : 'í'))
    imperatives.push(accent, p(v.first) + 'a', p(v.first) + 'an', p(v.first) + 'amos')
    withAll(forms, infinitive, ger, imperatives)
    return forms
  }
  const e = (s) => (ending === 'ar' ? beforeE(s, stem) : s)
  const zco = ending !== 'ar' && /[aeiouáéíóú]c$/.test(stem) && !/^(mec|coc|esc|rec|torc|hac)$/.test(stem.replace(/^(re|con)/, ''))
  const a = (s) => (zco ? s.replace(/c$/, 'zc') : beforeA(s, stem.endsWith('gu') ? 'gu' : '').replace('·', '').replace(/([aeiouáéíóú])c$/, '$1z'))
  const uir = ending === 'ir' && /[^gq]u$/.test(stem)
  const y = (s, x) => (uir && /^[aeoáéó]/.test(x) ? s + 'y' + x : s + x)
  // -iar / -uar that stress the weak vowel (envío, continúo).
  const weak = ending === 'ar' && /[iu]$/.test(stem) && !/[gq]u$/.test(stem) && seen(stem.slice(0, -1) + (stem.endsWith('i') ? 'í' : 'ú')) > seen(stem)
    ? stem.slice(0, -1) + (stem.endsWith('i') ? 'í' : 'ú') : ''
  const strongStem = weak || changed
  add(...t.pres.map((x, i) => (i === 0 ? (ending === 'ar' ? strongStem : uir ? stem + 'y' : a(strongStem)) + x
    : [1, 2, 5].includes(i) ? y(strongStem, x) : stem + x)))
  add(...t.imp.map((x) => stem + x))
  // Preterite: spelling, vowel stems (leyó, cayeron) and closed vowels (pidió, durmió).
  const vowel = ending !== 'ar' && /[aeo]$/.test(stem)
  const third = closed || stem
  const fix = (s, x) => {
    if ((vowel || uir) && /^i[eóo]/.test(x)) return s + 'y' + x.slice(1)
    if ((vowel || uir) && /^ié/.test(x)) return s + 'y' + x.slice(1)
    if (vowel && /^i/.test(x)) return s + 'í' + x.slice(1)
    if (/(ñ|ll)$/.test(s) && /^i[eéó]/.test(x)) return s + x.slice(1)
    return s + x
  }
  t.pret.forEach((x, i) => add(i === 0 ? (ending === 'ar' ? e(stem) + x : stem + x) : [2, 5].includes(i) ? fix(third, x) : fix(stem, x)))
  add(...t.past.map((x) => fix(third, x)))
  add(...FUT.map((x) => strip(infinitive) + x))
  const subj = (s, x) => (ending === 'ar' ? e(s) + x : uir ? s + 'y' + x : a(s) + x)
  t.subj.forEach((x, i) => add(subj([0, 1, 4].includes(i) ? strongStem : (closed || stem), x)))
  let part = stem + t.part
  if (vowel) part = stem + 'ído'
  add(...plural(part))
  const irregularPart = { abrir: 'abierto', cubrir: 'cubierto', descubrir: 'descubierto', escribir: 'escrito', describir: 'descrito', inscribir: 'inscrito', suscribir: 'suscrito', transcribir: 'transcrito', prescribir: 'prescrito', reescribir: 'reescrito', romper: 'roto', morir: 'muerto', volver: 'vuelto', devolver: 'devuelto', resolver: 'resuelto', envolver: 'envuelto', revolver: 'revuelto', disolver: 'disuelto', absolver: 'absuelto', freír: 'frito', imprimir: 'impreso', reabrir: 'reabierto', encubrir: 'encubierto', desenvolver: 'desenvuelto' }[infinitive]
  if (irregularPart) add(...plural(irregularPart))
  const ger = fix(third, t.ger); add(ger)
  const tu = ending === 'ar' ? strongStem + 'a' : y(strongStem, 'e')
  const usted = subj(strongStem, ending === 'ar' ? 'e' : 'a')
  add(tu, usted, usted + 'n', stem + (ending === 'ar' ? 'á' : ending === 'er' ? 'é' : 'í'))
  imperatives.push(tu, usted, usted + 'n')
  withAll(forms, infinitive, ger, imperatives)
  return forms
}
function withAll(forms, infinitive, ger, imperatives) {
  // «pasalo» (pasá + lo) is right only where people use vos: the corrector knows it apart.
  for (const c of CLITICS) for (const base of [infinitive, ger, ...imperatives]) forms.add(withClitics(base, c))
}
export { withClitics, strip }

/** The verbs that follow no pattern: what the corpus lacks of them (tú, yo, orders with pronouns). */
export const IRREGULAR = (() => {
  const orders = { dar: ['da', 'dé', 'den', 'dando', 'dar', 'dá'], ver: ['ve', 'vea', 'vean', 'viendo', 'ver'], ir: ['ve', 'vaya', 'vayan', 'yendo', 'ir', 'vamo', 'vayámono'], ser: ['sé', 'sea', 'ser', 'siendo'], oir: ['oye', 'oiga', 'oigan', 'oyendo', 'oír'], estar: ['está', 'esté', 'estén', 'estar', 'estando'], reir: ['ríe', 'ría', 'rían', 'reír', 'riendo'], poder: ['poder', 'pudiendo'], querer: ['querer', 'queriendo'], saber: ['saber', 'sabiendo', 'sepa', 'sepan'], caber: ['caber'], haber: ['haber', 'habiendo'], caer: ['caer', 'cayendo'] }
  const plain = `doy das da damos dais dan di diste dio dimos disteis dieron daba dabas dábamos dabais daban daré darás dará daremos darán daría darías daríamos darían dé des demos deis den diera dieras diéramos dieran dando dado dada dados dadas
    veo ves ve vemos veis ven vi viste vio vimos visteis vieron veía veías veíamos veían veré verás verá veremos verán vería verías veríamos verían vea veas veamos veáis vean viera vieras viéramos vieran viendo visto vista vistos vistas
    voy vas va vamos vais van fui fuiste fue fuimos fuisteis fueron iba ibas íbamos ibais iban iré irás irá iremos irán iría irías iríamos irían vaya vayas vayamos vayáis vayan fuera fueras fuéramos fueran fuese fuesen yendo ido
    soy eres es somos sois son sos era eras éramos erais eran seré serás será seremos serán sería serías seríamos serían sea seas seamos seáis sean siendo sido
    estoy estás está estamos estáis están estuve estuviste estuvo estuvimos estuvieron estaba estabas estábamos estaban estaré estarás estará estaremos estarán estaría estarías estaríamos estarían esté estés estemos estén estuviera estuvieras estuviéramos estuvieran estando estado
    he has ha hemos habéis han hay hube hubiste hubo hubimos hubieron había habías habíamos habían habré habrás habrá habremos habrán habría habrías habríamos habrían haya hayas hayamos hayan hubiera hubieras hubiéramos hubieran hubiese hubieses hubiesen habido habiendo
    puedo puedes puede podemos podéis pueden podés pude pudiste pudo pudimos pudieron podía podías podíamos podían podré podrás podrá podremos podrán podría podrías podríamos podrían pueda puedas podamos puedan pudiera pudieras pudiéramos pudieran podido
    quiero quieres quiere queremos queréis quieren querés quise quisiste quiso quisimos quisieron quería querías queríamos querían querré querrás querrá querremos querrán querría querrías querríamos querrían quiera quieras queramos quieran quisiera quisieras quisiéramos quisieran querido
    sé sabes sabe sabemos sabéis saben supe supiste supo supimos supieron sabía sabías sabíamos sabían sabré sabrás sabrá sabremos sabrán sabría sabrías sabríamos sabrían sepa sepas sepamos sepan supiera supieras supiéramos supieran sabido
    oigo oyes oye oímos oís oyen oí oíste oyó oyeron oía oías oíamos oían oiré oirás oirá oirán oiga oigas oigamos oigan oído oyendo
    quepo cabes cabe cabemos caben cupo cupieron cabía cabían cabrá cabrán cabría quepa quepan cabido
    río ríes ríe reímos ríen reí reíste rió rieron reía reías reíamos reían reiré reirás reirá reirán ría rías riamos rían riera rieran reído riendo sonrío sonríes sonríe sonreímos sonríen sonrió sonrieron sonreía sonría sonrían sonriendo sonreír sonreído frío fríes fríe fríen frió frieron fríe fría friendo freír frito
    caigo caes cae caemos caéis caen caí caíste cayó caímos cayeron caía caías caíamos caían caeré caerá caerán caiga caigas caigamos caigan cayera cayeran caído cayendo
    ando andas anda andamos andan anduve anduviste anduvo anduvimos anduvieron andaba andabas andaban andaré andará ande andes anden anduviera andado andando
    huelo hueles huele olemos huelen olió olía olían huela huelan olido oliendo`.split(/\s+/)
  const forms = new Set(plain)
  for (const list of Object.values(orders)) for (const base of list) for (const c of CLITICS) forms.add(withClitics(base, c))
  return forms
})()
