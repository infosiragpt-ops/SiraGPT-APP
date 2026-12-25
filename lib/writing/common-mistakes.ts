/** Mistakes everybody makes: the right writing, and the ways it gets written. Own list. */
const byMistake = (text: string) => new Map(text.trim().split("\n").flatMap((line) => {
  const [right, wrong] = line.split(":").map((part) => part.trim())
  return wrong.split(" ").map((word): [string, string] => [word, right])
}))

export const COMMON_MISTAKES = {
  es: byMistake(`
    por favor: porfavor porfabor porfavot porfaovr porfavro porfaver
    a ver: aver
    no sé: nose nosé
    a lo mejor: alomejor
    o sea: osea oséa ocea
    en serio: enserio encerio
    a veces: aveces abeces
    es que: esque
    así que: asique asíque
    de repente: derrepente derepente
    de acuerdo: deacuerdo
    en vez: envez
    a través: atravez atravéz atraves
    a partir: apartir
    a pesar: apesar
    por si acaso: porsiacaso porciacaso
    sin embargo: sinembargo
    qué tal: quetal
    haya: haiga
    nadie: nadien naiden
    hiciste: hicistes icistes
    dijiste: dijistes
    pudiste: pudistes
    ahora: aora
    aquí: aki akí
    que: qe ke
    porque: porq xq porqe porke
    también: tmb tbn tambn
    hacer: aser hacér
    haciendo: asiendo aciendo
    hizo: hiso izo
    hice: hise ise
    hubiera: ubiera huviera uviera
    hubo: ubo huvo
    bien: vien
    iba: hiba
    vamos: bamos
    voy: voi
    entonces: entonses entoces entonce
    necesito: nesecito nececito nesesito
    gracias: grasias grasia
    cualquier: qualquier
    decir: desir
    después: despues depsues
  `),
  en: byMistake(`
    the: teh hte
    receive: recieve
    definitely: definately definatly definitly
    separate: seperate
    until: untill
    which: wich whcih
    because: becuase becasue beacuse
    a lot: alot
    don't: dont
    doesn't: doesnt
    didn't: didnt
    isn't: isnt
    wasn't: wasnt
    couldn't: couldnt
    shouldn't: shouldnt
    wouldn't: wouldnt
    aren't: arent
    haven't: havent
    hasn't: hasnt
    I'm: im
    I've: ive
    you're: youre
    that's: thats
    what's: whats
    I: i
  `),
}
