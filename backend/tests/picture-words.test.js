'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { wrongWords, wordsOf, linesOf, placesIn, changesIn, isFigure, mistakes, spelled } = require('../src/services/media/picture-words');

/** «Mistura→MISTRUA»: what was wanted and what was read, for each word that is not right. */
const wrong = (wanted, ...lines) => [].concat(wanted)
  .flatMap((text, _, all) => wrongWords(text, lines.map((line) => ({ text: line })), all)).map(({ word, read }) => `${word}→${read}`);

test('a letter that is other, missing, left over or the wrong way round is told with what was painted', () => {
  assert.deepEqual(wrong('Mistura 2027', 'MISTRUA 2027'), ['Mistura→MISTRUA']);
  assert.deepEqual(wrong('Panadería Doña Rosa', 'PANADERÍA', 'DONA ROSA'), ['Doña→DONA'], 'an ñ is another letter');
  assert.deepEqual(wrong('Feliz cumpleaños', 'Feliz cumpleanos'), ['cumpleaños→cumpleanos']);
  assert.deepEqual(wrong('Del 5 al 12 de setiembre', 'Del 5 al 21 de setiembre'), ['12→21']);
  assert.deepEqual(wrong('Luces de Navidad', 'LÚCES DE NAVIDAD'), ['Luces→LÚCES'], 'an accent that is left over');
  assert.deepEqual([wrong('Feliz lunes', 'Feilz lunes'), wrong('Feliz lunes', 'FEILZ LUNES')], [['Feliz→Feilz'], ['Feliz→FEILZ']], 'an i is not an l');
  assert.deepEqual(wrong('Gran Remate Hoy', 'GRAN HOY'), ['Remate→null'], 'a word that is nowhere');
  assert.deepEqual(wrong('14 de marzo, 7 pm', '14 de marzo'), ['7→null'], 'a number, however short');
  // Another number, in the only line that has the rest of it.
  assert.deepEqual([wrong('S/ 30', 'CEVICHE', 'S/ 25'), wrong('30% de descuento', '15% DE DESCUENTO'), wrong('Sábado 14 de mayo', 'SÁBADO 21 DE MAYO')], [['S/ 30→S/ 25'], ['30%→15%'], ['14→21']]);
  assert.deepEqual([wrong('S/ 30', 'Ceviche S/ 25', 'Causa S/ 18'), wrong('S/ 30', 'Mesa 12'), wrong('30', '25')], [['S/ 30→null'], ['S/ 30→null'], ['30→null']]);
  // Each one writes these signs in its own way.
  for (const [wanted, read] of [
    ['Horario 9:00–18:00', 'HORARIO 9:00 - 18:00'], ['Promo 2x1', 'PROMO 2×1'], ['1° de Mayo', '1º de Mayo'], ['Nº 5', 'No. 5'], ['120 m²', '120 m2'], ['Tel. 987-654-321', 'Tel. 987 654 321'],
    ['@pasteles_lucia', '@pasteles_lucia'], ['新年快乐', '新 年 快 乐'], ['С Новым годом', 'С НОВЫМ ГОДОМ'],
  ]) assert.deepEqual(wrong(wanted, read), [], `${wanted} | ${read}`);
  for (const [wanted, read, expected] of [
    ['Horario 9:00–18:00', 'HORARIO 9:00-19:00', '18:00→19:00'], ['Promo 2x1', 'PROMO 3x1', '2x1→3x1'], ['@pasteles_lucia', '@pastles_lucia', '@pasteles_lucia→@pastles_lucia'], ['新年快乐', '新年快东', '新年快乐→新年快东'],
  ]) assert.deepEqual(wrong(wanted, read), [expected]);
});

test('an hour, a price and a date are the same however they are written', () => {
  for (const [wanted, ...lines] of [
    ['7 pm', 'HORA: 7:00 PM'], ['7pm', '7:00 p. m.'], ['7:30 pm', '07:30 PM'], ['7.30 p.m.', '7:30PM'], ['9 am - 6 pm', '9:00 AM – 6:00 PM'], ['de 9 a 5', 'DE 9:00 A 5:00'], ['9:00–18:00', '9 - 18'],
    ['17:00', '5:00 PM'], ['5 pm', '17:00 H'], ['A las 8 de la noche', 'A LAS 8:00 PM'], ['Desde las 17 horas', 'DESDE LAS 5 DE LA TARDE'],
    ['S/ 25', 'S/ 25.00'], ['S/25', 's/. 25'], ['25 soles', 'S/ 25.00'], ['$1200', '$ 1,200.00'], ['S/ 1,200.50', 'S/ 1.200,50'], ['5 de marzo', '05 DE MARZO'], ['05/03/2027', '5/3/2027'],
  ]) assert.deepEqual(wrong(wanted, 'GRAN PARRILLADA', ...lines), [], `${wanted} / ${lines.join(' / ')}`);
  for (const [wanted, line, ...expected] of [
    ['7 pm', '7:30 PM', '7→7:30'], ['7 pm', '7 AM', '7 pm→7 AM'], ['S/ 25', 'S/ 28.00', 'S/ 25→S/ 28.00'], ['S/ 25', 'S/ 250', 'S/ 25→S/ 250'], ['S/ 25.50', 'S/ 25', 'S/ 25.50→S/ 25'], ['$1,200', '$ 1,300', '$1,200→$ 1,300'],
    ['17:00', '6:00 PM', '17:00→6:00'], ['S/ 17', 'S/ 5', 'S/ 17→S/ 5'], ['25 soles', '25 SLOES', 'soles→SLOES'], ['Noche de talentos, 14 de mayo', 'DE TALENTOS 14 DE MAYO', 'Noche→null'],
  ]) assert.deepEqual(wrong(wanted, line), expected, `${wanted} / ${line}`);
});

test('a word is the one that is in the place of another only where its text is, or by itself', () => {
  const flyer = ['PARRILLA EL TORO', 'SÁBADO 14 DE FEBRERO', 'ENTRADA: S/ 20'];
  const menu = ['MENÚ DEL DÍA', 'AJÍ DE GALLINA S/ 28', 'CEVICHE S/ 33', 'LOMO SALTADO S/ 32'];
  for (const [wanted, lines, ...expected] of [
    // «Cambia la hora a 7 pm»: neither the «S/» of the price, nor the day.
    ['7 pm', [...flyer, 'HORA: 8:00 PM'], '7→8:00'], ['10 pm', [...flyer, 'HORA: 11:00 PM'], '10→11:00'], ['7 pm', flyer, '7→null'], ['Sábado 21, 7 pm', [...flyer, '8 PM'], '21→14', '7→8'],
    // The price of one dish is not the one of another.
    ['S/ 38', menu, 'S/ 38→null'], ['Ceviche S/ 38', menu, 'S/ 38→S/ 33'], ['S/ 38', menu.slice(1, 2), 'S/ 38→S/ 28'], [['S/ 25', 'S/ 50'], ['GENERAL S/ 35', 'VIP S/ 50'], 'S/ 25→S/ 35'],
    ['Reservas 999 888 777', ['Reservas: 987 654 321', 'S/ 25'], '999 888 777→987 654 321'],
    // The title is not the name of the shop.
    ['Gran parrillada', flyer, 'Gran→null', 'parrillada→null'], ['Gran parrillada', ['GRAN PARILLADA', ...flyer], 'parrillada→PARILLADA'], ['Casa Luna', ['CADA DÍA', 'LUNA'], 'Casa→null'], ['Casa', ['CAZA', ...flyer], 'Casa→CAZA'],
    ['Bienvenidos', ['BIENVENDIOS A LA FERIA'], 'Bienvenidos→BIENVENDIOS'], ['30%', ['HOY 50% DE DESCUENTO', 'S/ 20'], '30%→50%'], ['Desde 1985', ['CAFÉ', 'DESDE 1986'], '1985→1986'],
    ['Mesa 5', ['MESA 6', 'MESA 7'], '5→null'], ['S/ 38', ['AJÍ S/ 28', 'CEVICHE S/ 3_']],
  ]) assert.deepEqual(wrong(wanted, ...lines), expected, `${wanted} / ${lines.join(' / ')}`);
});

test('a number is the one of a text only when it is the same thing: an hour, a day, a price', () => {
  for (const [wanted, lines, ...expected] of [
    // The 7 of the day, and the 20 of the years, are not the ones of the hour and of the price.
    [['Sábado 7 de marzo', '7:00 pm'], ['SÁBADO 7 DE MARZO', '1:00 PM'], '7:00→1:00'], [['Más de 20 años contigo', 'Ceviche S/ 20.00'], ['MÁS DE 20 AÑOS CONTIGO', 'CEVICHE S/ 26.00'], 'S/ 20.00→S/ 26.00'],
    ['S/ 3', ['VIERNES 03 DE MAYO | S/ 5'], 'S/ 3→S/ 5'], [['S/. 51', '55% de descuento'], ['S/. 51', '51%', 'DE DESCUENTO'], '55%→51%'], ['7 pm', ['SÁBADO 7 DE MARZO'], '7→null'],
    // Twelve more is the same hour, not the same day nor as long.
    [['Sábado 20 de febrero', '8:00 pm'], ['SÁBADO 26 DE FEBRERO - 8:00 PM'], '20→26'], ['Atención 24 horas', ['ATENCIÓN 12 HORAS'], '24→12'], ['12:30 am', ['12:30 PM'], '12:30 am→12:30 PM'],
    ['8 am - 7 pm', ['8 AM - 8 PM'], '7→8'], ['11 am - 11 pm', ['11 AM - 91 PM'], '11→91'], ['7 am - 7 pm', ['7AM-1PM'], '7→1'], ['6:00 pm', ['A LAS 5 DE LA TARDE'], '6:00→5'],
  ]) assert.deepEqual(wrong(wanted, ...lines), expected, `${wanted} / ${lines.join(' / ')}`);
  for (const [wanted, ...lines] of [
    ['8:00 - 20:00', '8 AM - 8 PM'], ['8 am - 7 pm', '8:00 A.M. A 7:00 P.M.'], ['de 5 a 7 pm', 'DE 17:00 A 19:00'], ['0:30', '12:30 AM'], ['Sábado 14 de marzo, 7 pm', 'SÁBADO', '14', 'MARZO', '7:00', 'P. M.'],
    ['Entrada S/ 20', 'ENTRADA', 'S/', '20'], ['S/ 1200', 'S/ 1 200.00'], ['20 % de descuento', '20', '%', 'DE DESCUENTO'], ['14/03/2027', '14.03.27'],
    ['Pedidos 987654321', 'PEDIDOS: 987-654-321'], ['Pedidos 987 654 321', 'PEDIDOS 2027 987 654 321'], [['Mesa 4', '4 pm'], 'MESA 4', 'PUERTAS: 4:00 PM'],
    ['a las 6 de la tarde', '6:00 PM'], ['Sábado 14, 7 pm', 'SÁBADO 14 A LAS 19:00'],
    ['14/03/2027', '14 | 03 | 2027'], ['14-03-2027', '14/3/27'], ['Menú S/ 9.90', 'MENÚ S/ 9⁹⁰'], ['5 de setiembre', '5 DE SEPTIEMBRE'], ['www.cafeaurora.pe', 'CAFEAURORA.PE'], ['1ro de mayo', '1° DE MAYO'],
    ['7:30 pm', '19h30'], ['19h', '7 PM'], ['8 am - 3 pm, 15% de descuento', '08:00 - 15:00', '15% DE DESCUENTO'], ['½ pollo', '1/2 POLLO'], ['March 14', 'MARCH 14TH'], ['N.º 1 en ventas', 'Nº1 EN VENTAS'], ['Abierto 24/7', 'ABIERTO 24 / 7'], ['12 500 soles', 'S/ 12,500'],
  ]) assert.deepEqual(wrong(wanted, ...lines), [], `${wanted} / ${lines.join(' / ')}`);
  // A telephone is told whole, whichever its groups are.
  assert.deepEqual(wrong('Pedidos: 987 654 321', 'PEDIDOS: 987-654-327'), ['987 654 321→987-654-327']);
});

test('a label is not of the number before it, and an icon may say it', () => {
  const event = ['Fecha: 14/03/2027', 'Hora: 7:00 pm', 'Entrada: S/ 20'];
  assert.deepEqual(wrong(event, 'FECHA: 14/03/2027', 'HORA: 7:00 PM', 'ENTRADA: S/ 20'), []);
  assert.deepEqual(wrong(['Entrada: S/ 20', 'Hora: 7 pm'], 'ENTRADA: S/ 28', 'HORA: 7 PM'), ['S/ 20→S/ 28'], 'it is told with what is written there');
  assert.deepEqual(wrong([...event, 'WhatsApp 987 654 321'], '14/03/2027', '7:00 PM', 'S/ 20', '987 654 321'), [], 'a calendar, a clock and a telephone say the rest');
  assert.deepEqual([wrong('No fumar', 'FUMAR'), wrong('Lugar: Club Lima', 'LUGAR: CLUB')], [['No→null'], ['Lima→null']]);
  // No icon says these, and without them nobody knows what the price, the hour or the telephone is of.
  assert.deepEqual(wrong(['Adultos: S/ 20', 'Niños: S/ 10'], 'ADULTOS S/ 20', 'S/ 10'), ['Niños→null']);
  assert.deepEqual(wrong(['Lunes a viernes: 9 am - 6 pm', 'Sábados: 9 am - 1 pm'], 'LUNES A VIERNES', '9 AM - 6 PM', '9 AM - 1 PM'), ['Sábados→null']);
  assert.deepEqual(wrong(['Ventas: 987 654 321', 'Reservas: 912 345 678'], 'VENTAS 987 654 321', '912 345 678'), ['Reservas→null']);
  assert.deepEqual(wrong(['Reservas: 987 654 321', 'Café Aurora'], 'CAFÉ AURORA', '987 654 321'), [], 'there is no other telephone');
  // A calendar, a pin and a telephone say these too.
  assert.deepEqual(wrong(['Bautizo de Mateo', 'Cuándo: sábado 14 de marzo', 'Dónde: Club Miraflores'], 'BAUTIZO DE MATEO', 'SÁBADO 14 DE MARZO', 'CLUB MIRAFLORES'), []);
  for (const label of ['Contáctanos', 'Escríbenos', 'Haz tu pedido', 'Call now']) assert.deepEqual(wrong(`${label}: 987 654 321`, '987 654 321'), [], label);
  assert.deepEqual([wrong('Visítanos: Av. Brasil 1200', 'AV. BRASIL 1200'), wrong('Don Lucho Delivery: 987 654 321', '987 654 321')], [[], ['Don→null', 'Lucho→null', 'Delivery→null']], 'a name is not a label');
  assert.deepEqual(wrong(['Llámanos: 987 654 321', 'Ventas: 912 345 678'], '987 654 321', 'VENTAS 912 345 678'), ['Llámanos→null']);
  // Whoever copies the logo of an icon writes its name, and that is not of which text the number is.
  assert.deepEqual(wrong('Informes: 921 536 838 y 939 696 494', 'CEL: 921 53 68 38', 'WHATSAPP: 939 69 64 94'), []);
  assert.deepEqual(wrong(['WhatsApp: 987 654 321', 'Teléfono: 445 778 899'], 'WHATSAPP 445 778 899', 'TELÉFONO 987 654 321').length, 2, 'unless somebody asked for it');
});

test('a row of sizes, of days or of instalments is not a date, whichever its signs are', () => {
  for (const [wanted, lines, ...expected] of [
    ['Tallas 28, 30 y 32', ['TALLAS', '28 / 30 / 32']], ['Tallas 28 / 30 / 32', ['TALLAS', '28', '30', '32']], ['Tallas 28, 30, 32', ['TALLAS 28/30/32']], ['Tallas 28, 30 y 32', ['TALLAS 28/30/34'], '32→34'],
    ['Sábados 7, 14, 21 y 28 de marzo', ['SÁBADOS', '7 · 14 · 21 · 28', 'DE MARZO']], ['12, 18 o 24 cuotas', ['12 / 18 / 24', 'CUOTAS']], ['Paquetes de 10, 20 y 30 sesiones', ['PAQUETES DE', '10/20/30', 'SESIONES']],
    ['14/03/2027', ['14 · 03 · 27']], ['03/14/2027', ['3-14-2027']], ['14/03/2027', ['14 | 04 | 2027'], '14/03/2027→14 | 04 | 2027'],
    // The day of a wedding, long ago.
    ['Bodas de plata 15/08/20', ['BODAS DE PLATA', '15.08.2020']], ['Desde 12/05/98', ['DESDE 12.05.98']], ['Tallas 10, 12 y 14', ['TALLAS 10/12/14']],
  ]) assert.deepEqual(wrong(wanted, ...lines), expected, `${wanted} / ${lines.join(' / ')}`);
});

test('the numbers of a poster keep their order, in rows and in columns: the one that is out of it is the wrong one', () => {
  const hours = ['Lunes a viernes de 9 am a 8 pm', 'Sábados de 9 am a 1 pm'];
  const services = ['Masaje relajante 60 minutos S/ 80', 'Limpieza facial 45 minutos S/ 65'];
  const drinks = ['Vaso Jarra', 'Chicha S/ 5 S/ 18', 'Limonada S/ 8 S/ 24'];
  for (const [wanted, lines, ...expected] of [
    [hours, ['LUNES A VIERNES', '9 AM - 8 PM', 'SÁBADOS', '9 AM - 1 PM']], [hours, ['LUNES A VIERNES', '8 AM - 8 PM', 'SÁBADOS', '9 AM - 1 PM'], '9→8'],
    [['Ceviche S/ 25', 'Lomo saltado S/ 28', 'Chicha S/ 8'], ['CEVICHE  LOMO SALTADO  CHICHA', 'S/ 25  S/ 35  S/ 8'], 'S/ 28→S/ 35'],
    // All the names, all the minutes and all the prices, with their signs or without them.
    [services, ['MASAJE RELAJANTE', 'LIMPIEZA FACIAL', '60 MIN', '45 MIN', 'S/ 80', 'S/ 65']], [services, ['MASAJE RELAJANTE', 'LIMPIEZA FACIAL', '60 MIN', '45 MIN', '80', '65']],
    [services, ['MASAJE RELAJANTE', 'LIMPIEZA FACIAL', '60 MIN', '30 MIN', 'S/ 80', 'S/ 65'], '45→30'], [services, ['MASAJE RELAJANTE', 'LIMPIEZA FACIAL', '60 MIN', '45 MIN', 'S/ 80', 'S/ 60'], 'S/ 65→S/ 60'],
    // What is written below each drink does not say which one it is.
    [drinks, ['CHICHA', 'VASO S/ 5', 'JARRA S/ 18', 'LIMONADA', 'VASO S/ 8', 'JARRA S/ 24']], [drinks, ['CHICHA', 'VASO S/ 5', 'JARRA S/ 13', 'LIMONADA', 'VASO S/ 8', 'JARRA S/ 24'], 'S/ 18→S/ 13'],
    [['Pollo 1 kilo S/ 12', 'Violencia no'], ['POLLO 1KG', 'S/ 12', 'VIOLENCIA', 'NO.']],
  ]) assert.deepEqual(wrong(wanted, ...lines), expected, `${[].concat(wanted).join(' + ')} / ${lines.join(' / ')}`);
});

test('a number that is missing is told beside another one that is wrong, and each of them is of its own text', () => {
  for (const [wanted, lines, ...expected] of [
    [['Gran Bingo', 'Sábado 14 de marzo a las 7:00 pm', 'Entrada S/ 20'], ['GRAN BINGO', 'SÁBADO 14 DE MARZO A LAS 8:00 PM', 'ENTRADA'], '7:00→8:00', 'S/ 20→null'], [['Tallas 28 / 30 / 32', 'S/ 79'], ['TALLAS 28 / 30 / 34'], '32→34', 'S/ 79→null'],
    // The 95 is not the price of the manicure too, whose 40 is the one of the first line, and the 48 is not the one of the causa.
    [['Corte S/ 40', 'Tinte S/ 90', 'Manicure S/ 40'], ['CORTE S/ 40', 'TINTE S/ 95', 'MANICURE'], 'S/ 90→S/ 95', 'S/ 40→null'], [['Causa S/ 15', 'Jalea S/ 40'], ['CAUSA', 'JALEA', 'S/ 48'], 'S/ 15→null', 'S/ 40→S/ 48'],
    [['Ceviche S/ 30'], ['CEVICHE', 'JALEA S/ 40'], 'S/ 30→null'],
    [['Sábados 8 am a 1 pm', 'Domingos 8 am a 1 pm'], ['SÁBADOS 8 AM A 1 PM', 'DOMINGOS A 1 PM'], '8 am→null'],
    // One that is of all of them, or that the list says twice, is not missing.
    [['Ceviche S/ 25', 'Jalea S/ 25', 'Causa S/ 25'], ['CEVICHE', 'JALEA', 'CAUSA', 'TODO A S/ 25']], [['Sábados 8 am a 1 pm', 'Domingos 8 am a 1 pm'], ['SÁBADOS Y DOMINGOS', '8 AM A 1 PM']],
    [['Sábado 14 de marzo, 7:00 PM', 'Sábado 14 de marzo, Club Miraflores'], ['SÁBADO 14 DE MARZO', '7:00 PM', 'CLUB MIRAFLORES']],
  ]) assert.deepEqual(wrong(wanted, ...lines), expected, `${wanted.join(' + ')} / ${lines.join(' / ')}`);
});

test('of a text that takes the place of another one, it is told what went and what came', () => {
  /** «S/ 35→S/ 25 @CEVICHE S/ 25 as it was»: what is wrong in each change, and where; «made» when nothing is. */
  const change = (its, theirs, there) => changesIn([].concat(its).map((one) => { const [text, was] = one.split(' <= '); return { text, was }; }), ...[there, theirs].map((lines) => lines.split(' / ').map((text) => ({ text }))))
    .map((one) => (one ? `${one.wrong.map(({ word, read }) => `${word}→${read}`).join(', ')} @${one.lines.map(({ text }) => text).join('+') || '?'}${one.isAsItWas ? ' as it was' : ''}${one.isLeftOut ? ', left out' : ''}` : 'made')).join(' ¦ ');
  const menu = 'CEVICHE S/ 25 / JALEA S/ 32 / CHAUFA S/ 25';
  const chain = ['Ceviche S/ 30 <= Ceviche S/ 25', 'Lomo S/ 35 <= Lomo S/ 30'];
  for (const [its, theirs, there, expected] of [
    // Not with the price of another dish, that was there.
    ['Ceviche S/ 35 <= Ceviche S/ 25', menu, menu, 'S/ 35→S/ 25 @CEVICHE S/ 25 as it was'], ['Ceviche S/ 35 <= Ceviche S/ 25', menu, 'CEVICHE S/ 35 / JALEA S/ 32 / CHAUFA S/ 25', 'made'],
    ['Ceviche S/ 35 <= Ceviche S/ 25', menu, 'CEVICHE S/ 38 / JALEA S/ 32 / CHAUFA S/ 25', 'S/ 35→S/ 38 @CEVICHE S/ 38'], ['Ceviche S/ 30 <= Ceviche S/ 25', menu, 'CEVICHE S/ 25 / JALEA S/ 32 / CHAUFA S/ 30', 'S/ 30→S/ 25 @CEVICHE S/ 25 as it was'],
    // Two dishes had that price, and nobody can tell which of them it is. When the wrong one is that of others too, it is the one that was another in its place.
    ['S/ 35 <= S/ 25', menu, menu, 'S/ 35→S/ 25 @? as it was'], ['S/ 21 <= S/ 16', 'CHAUFA S/ 29 / CEVICHE S/ 16 / LOMO S/ 29', 'CHAUFA S/ 29 / CEVICHE S/ 29 / LOMO S/ 29', 'S/ 21→S/ 29 @CEVICHE S/ 29'],
    // The text is not in one piece, or it says more than the one whose place it takes.
    ['Ceviche S/ 30 <= Ceviche S/ 25', 'CEVICHE / EL MEJOR DE LIMA / S/ 25', 'CEVICHE / EL MEJOR DE LIMA / S/ 25', 'S/ 30→S/ 25 @S/ 25 as it was'],
    ['Sábado 21 de marzo, 7:00 PM <= Sábado 14 de marzo, 8:00 PM', 'SÁBADO 14 DE MARZO / 8:00 PM', 'SÁBADO 21 DE MARZO / 8:00 PM', '7:00→8:00 @8:00 PM as it was'],
    ['Pollo a la brasa S/ 70 <= S/ 65', 'POLLO A LA BRASA / S/ 65', 'POLLO A LA BRASA / S/ 65', 'S/ 70→S/ 65 @S/ 65 as it was'], ['Bodega Doña Rosita <= Yolyta', 'BODEGA / YOLYTA', 'BODEGA / YOLYTA', 'Doña Rosita→YOLYTA @YOLYTA as it was'],
    [chain, 'CEVICHE S/ 25 / LOMO S/ 30', 'CEVICHE S/ 25 / LOMO S/ 30', 'S/ 30→S/ 25 @CEVICHE S/ 25 as it was ¦ S/ 35→S/ 30 @LOMO S/ 30 as it was'], [chain, 'CEVICHE S/ 25 / LOMO S/ 30', 'CEVICHE S/ 30 / LOMO S/ 35', 'made ¦ made'],
    // Something is added, or something goes.
    ['Valentina y Mateo <= Valentina', 'BAUTIZO DE / VALENTINA', 'BAUTIZO DE / VALENTINA & MATEO', 'made'], ['Valentina y Mateo <= Valentina', 'BAUTIZO DE / VALENTINA', 'BAUTIZO DE / VALENTINA & MATHEO', 'Mateo→MATHEO @VALENTINA & MATHEO'],
    ['Ceviche S/ 30 <= Ceviche', 'CEVICHE / PESCADO FRESCO / JALEA', 'CEVICHE / PESCADO FRESCO / S/ 38 / JALEA', 'S/ 30→S/ 38 @S/ 38'],
    ['Luis <= Luis Pérez', 'MIS 50 / LUIS PÉREZ', 'MIS 50 / LUIS PÉREZ', 'Luis→LUIS PÉREZ @LUIS PÉREZ as it was'], ['Luis <= Luis Pérez', 'MIS 50 / LUIS PÉREZ', 'MIS 50 / LUIS', 'made'],
    // The same number in another money, or of the other half of the day, and the same word with its accent.
    ['Jalea S/ 32 <= Jalea $ 32', 'JALEA $ 32', 'JALEA $ 32', 'S/ 32→$ 32 @JALEA $ 32'], ['Show 7 pm <= Show 7 am', 'SHOW 7 AM', 'SHOW 7 AM', '7 pm→7 AM @SHOW 7 AM as it was'],
    ['Panadería El Sol <= Panaderia El Sol', 'PANADERIA EL SOL', 'PANADERIA EL SOL', 'Panadería→PANADERIA @PANADERIA EL SOL as it was'], ['Luis Ramírez <= Juan Pérez', 'JUAN PÉREZ', 'LUIS PÉREZ', 'Ramírez→PÉREZ @LUIS PÉREZ as it was'],
    // What is said does what was asked for: not «Pérez» for all of the name because another line has a «Juan», nor «saltado de pollo».
    ['Juan Pérez <= Thiago Soto', 'THIAGO SOTO / JR. SAN JUAN 123', 'THIAGO SOTO / JR. SAN JUAN 123', 'Juan Pérez→THIAGO SOTO @THIAGO SOTO as it was'],
    ['Pollo saltado S/ 30 <= Chicharrón de pollo S/ 25', 'CHICHARRÓN DE POLLO S/ 25', 'CHICHARRÓN DE POLLO S/ 30', 'Pollo saltado→CHICHARRÓN DE POLLO @CHICHARRÓN DE POLLO S/ 30 as it was'],
    ['Pollo saltado <= Chicharrón de pollo', 'CHICHARRÓN DE POLLO', 'CHICHARRÓN DE POLLO', 'Pollo saltado→CHICHARRÓN DE POLLO @CHICHARRÓN DE POLLO as it was'], ['Causa limeña <= Causa de pollo', 'CAUSA DE POLLO', 'CAUSA DE POLLO', 'limeña→DE POLLO @CAUSA DE POLLO as it was'],
    ['Jalea mixta S/ 51 <= Jalea S/ 38', 'JALEA S/ 38 / LOMO S/ 40', 'JALEA S/ 38 / LOMO S/ 40', 'Jalea mixta S/ 51→JALEA S/ 38 @JALEA S/ 38 as it was'],
    // Theirs goes without the accents that the list has.
    ['Thiago <= María José', 'Bautizo de / Maria Jose', 'Bautizo de / Maria Jose', 'Thiago→Maria Jose @Maria Jose as it was'],
    ['Domingo 15 de marzo <= Sábado 14 de marzo', 'Feria / Sabado 14 de marzo', 'Feria / Sabado 14 de marzo', 'Domingo 15 de marzo→Sabado 14 de marzo @Sabado 14 de marzo as it was'],
    // Something had to be added: a «marzo» is not a «Mateo» badly written, and the one of another dish is not of this one.
    ['Cumpleaños de Sofía y Mateo <= Cumpleaños de Sofía', 'CUMPLEAÑOS DE SOFÍA / 14 DE MARZO', 'CUMPLEAÑOS DE SOFÍA / 14 DE MARZO', 'Cumpleaños de Sofía y Mateo→CUMPLEAÑOS DE SOFÍA @CUMPLEAÑOS DE SOFÍA as it was, left out'],
    ['Pizza familiar S/ 25 <= Pizza S/ 25', 'PIZZA S/ 25 / LASAÑA FAMILIAR S/ 40', 'PIZZA S/ 25 / LASAÑA FAMILIAR S/ 40', 'Pizza familiar S/ 25→PIZZA S/ 25 @PIZZA S/ 25 as it was, left out'],
    ['Pollería Don Lucho Delivery 987 654 321 <= Pollería Don Lucho', 'POLLERÍA DON LUCHO', 'POLLERÍA DON LUCHO / DELIVERY', '987 654 321→null @POLLERÍA DON LUCHO, left out'],
    // A dish that gets its price, said in short.
    ['Lomo S/ 37 <= Lomo saltado', 'LOMO SALTADO', 'LOMO SALTADO S/ 37', 'made'], ['Entrada S/ 20 <= Entrada libre', 'ENTRADA LIBRE', 'ENTRADA LIBRE', 'Entrada S/ 20→ENTRADA LIBRE @ENTRADA LIBRE as it was, left out'],
    // Two prices in a column: the 44 is of the second one, though it is more like the first one than the 29 is. And the dish in whose line the price is.
    [['Ceviche S/ 34 <= Ceviche S/ 30', 'Jalea S/ 44 <= Jalea S/ 40'], 'CEVICHE / JALEA / CAUSA / S/ 30 / S/ 40 / S/ 18', 'CEVICHE / JALEA / CAUSA / S/ 29 / S/ 44 / S/ 18', 'S/ 34→S/ 29 @S/ 29 ¦ made'],
    ['Ají de gallina 28 soles <= Ají de gallina 25 soles', 'LOMO SALTADO 25 SOLES / AJÍ DE GALLINA 25 SOLES', 'LOMO SALTADO 25 SOLES / AJÍ DE GALLINA 25 SOLES', '28→25 @AJÍ DE GALLINA 25 SOLES as it was'],
    ['Ají de gallina S/ 28 <= Ají de gallina S/ 25', 'LOMO SALTADO / S/ 25 / AJÍ DE GALLINA / S/ 25.00', 'LOMO SALTADO / S/ 25 / AJÍ DE GALLINA / S/ 25.00', 'S/ 28→S/ 25.00 @S/ 25.00 as it was'],
  ]) assert.equal(change(its, theirs, there), expected, `${its} / ${theirs} / ${there}`);
});

test('a number is of what it goes with, in one line, in two or in a row of them', () => {
  for (const [wanted, lines, ...expected] of [
    [['Adultos S/ 20', 'Niños S/ 10'], ['ADULTOS   NIÑOS', 'S/ 20   S/ 10']], [['Ceremonia 4:00 pm', 'Recepción 6:00 pm'], ['CEREMONIA   RECEPCIÓN', '4:00 PM   6:00 PM']],
    [['Adultos 150', 'Niños 200', 'Bebés 100', 'Reservas 987 654 321'], ['ADULTOS NIÑOS BEBÉS', '150 200 100', 'RESERVAS 987 654 321']],
    [['Masaje 60 min S/ 70', 'Masaje 90 min S/ 95', 'Limpieza facial S/ 60'], ['MASAJE 60 MIN', 'S/ 70', 'MASAJE 90 MIN   LIMPIEZA FACIAL', 'S/ 95   S/ 60']],
    ['Lunes a viernes 9:00 am - 6:00 pm', ['LUNES A VIERNES', '9:00 AM - 8:00 PM'], '6:00→8:00'], ['Ceviche mixto S/ 40', ['CEVICHE SIMPLE S/ 45', 'CEVICHE MIXTO S/ 35'], 'S/ 40→S/ 35'],
    [['Pizza mediana S/ 28', 'Pizza familiar S/ 42'], ['PIZZA MEDIANA S/ 42', 'PIZZA FAMILIAR S/ 28'], 'S/ 28→S/ 42', 'S/ 42→S/ 28'], ['Sábado 14 de marzo', ['DOMINGO 14 DE MARZO'], 'Sábado→DOMINGO'],
  ]) assert.deepEqual(wrong(wanted, ...lines), expected, `${wanted} / ${lines.join(' / ')}`);
});

test('a telephone is in one piece, also when a digit of it is lost', () => {
  for (const written of ['987 654 21', '987 65 321', '98 654 321']) assert.deepEqual(wrong('Delivery 987 654 321', `DELIVERY ${written}`), [`987 654 321→${written}`]);
  assert.deepEqual([wrong('Tel. 445-7788', 'TEL. 445-778'), wrong('Cel. 987 654 321', 'CEL. 912 345 678')], [['445-7788→445 778'], ['987 654 321→912 345 678']]);
  for (const lines of [['RESERVAS', '987 654 321', '912 345 678'], ['RESERVAS 987654321', '912-345-678']]) assert.deepEqual(wrong('Reservas: 987 654 321 / 912 345 678', ...lines), [], lines.join(' / '));
  // The day before it and the hour after it are not its digits.
  assert.deepEqual(wrong(['Friday, April 7', '911 994 881'], 'FRIDAY, APRIL 7', '911 994', '881 AV. LA MARINA'), []);
  assert.deepEqual(wrong(['949 265 052', '7 am - 9 pm'], '949 265', '052', '7 AM - 9 PM'), []);
  assert.deepEqual(wrong('Tallas: 36 / 38 / 40', 'TALLAS', '36', '38', '40'), [], 'three sizes are not a date');
});

test('the same number with another sign, or of the other half of the day, is another thing', () => {
  for (const [wanted, line, ...expected] of [
    ['Ceviche S/ 25', 'CEVICHE $ 25', 'S/ 25→$ 25'], ['US$ 350', 'S/ 350', 'US$ 350→S/ 350'], ['Ceviche S/ 25', 'CEVICHE $/ 25'], ['Ceviche S/ 25', 'CEVICHE 25'],
    ['de 8 am a 1 pm', 'DE 8 AM A 1 AM', '1 pm→1 AM'], ['Misa: 8 de la mañana', 'MISA: 8 DE LA NOCHE', '8 de la mañana→8 DE LA NOCHE'], ['Desde las 12:00 m.', 'DESDE LAS 12:00 PM'], ['Desde las 12:00 m.', 'DESDE LAS 12:00 AM', '12:00 m.→12:00 AM'],
  ]) assert.deepEqual(wrong(wanted, line), expected, `${wanted} / ${line}`);
});

test('of two texts that are nearly the same, the one that is right is not taken for the other', () => {
  for (const [wanted, lines, ...expected] of [
    [['Sábado 14 de marzo', 'Sábado 21 de marzo'], ['SÁBADO 14 DE MARZO', 'SÁBADO 24 DE MARZO'], '21→24'], [['Talla S S/ 45', 'Talla M S/ 48'], ['TALLA S S/ 45 - TALLA M S/ 43'], 'S/ 48→S/ 43'],
    [['Ceviche S/ 20', 'Lomo S/ 26'], ['CEVICHE', 'S/ 26', 'LOMO', 'S/ 26'], 'S/ 20→S/ 26'], [['Pollo S/ 14', 'S/ 14'], ['POLLO S/ 14', 'S/ 11'], 'S/ 14→S/ 11'], [['8:30 am', '4:30 am'], ['4:30 AM', '4:30 AM'], '8:30→4:30'],
    [['Calle Lima 12', 'Calle Cusco 15'], ['CALLE LIMA 12', 'CAALE CUSCO 15'], 'Calle→CAALE'], [['Sábado 14 de marzo', '14 de marzo'], ['SÁBADO 14 DE MARZO']],
  ]) assert.deepEqual(wrong(wanted, ...lines), expected, `${wanted} / ${lines.join(' / ')}`);
  const poster = ['TALLER', 'SÁBADO 14 DE MARZO', 'SÁBADO 24 DE MARZO'].map((text) => ({ text }));
  const placed = (text, others) => linesOf(text, poster, others).map((line) => line.text);
  assert.deepEqual(placed('Sábado 21 de marzo', ['Sábado 14 de marzo', 'Sábado 21 de marzo']), ['SÁBADO 24 DE MARZO']);
  assert.deepEqual(placed('Sábado 14 de marzo', ['Sábado 14 de marzo', 'Sábado 21 de marzo']), ['SÁBADO 14 DE MARZO']);
});

test('the title is not right because of a handle with the same letters', () => {
  for (const [wanted, lines, ...expected] of [
    ['Bodega Yolita', ['BODEGA YOLTA', '@bodegayolita'], 'Yolita→YOLTA'], ['Mistura', ['FERIA MISTRUA 2027', '#Mistura'], 'Mistura→MISTRUA'],
    [['Bodega Yolita', '@bodegayolita'], ['BODEGA YOLITA', '@bodegayolta'], '@bodegayolita→@bodegayolta'],
    // Nothing else is where it had to be: whoever wrote it down left the sign out.
    ['bodegayolita', ['SÍGUENOS: @bodegayolita']], ['Black Friday', ['#BLACKFRIDAY']], [['Bodega Yolita', 'Síguenos en @bodegayolita'], ['BODEGA YOLITA', 'SÍGUENOS EN @BODEGAYOLITA']],
  ]) assert.deepEqual(wrong(wanted, ...lines), expected, `${wanted} / ${lines.join(' / ')}`);
});

test('a short word badly written is told from another one', () => {
  for (const [wanted, line, ...expected] of [
    ['Luis', 'BODEGA LIUS', 'Luis→LIUS'], ['Ana', 'FELIZ DÍA ANNA', 'Ana→ANNA'], ['Casa', 'CADA DÍA MEJOR', 'Casa→null'], ['Café Aurora', 'COFE AURORA', 'Café→COFE'],
  ]) assert.deepEqual(wrong(wanted, line), expected, `${wanted} / ${line}`);
});

test('what is only lettering is right: capitals without their accents, lines, spaces, signs, an o that is a zero', () => {
  for (const [wanted, ...lines] of [
    ['Mistura 2027', 'MISTURA', '2027'],
    ['Panadería Doña Rosa', 'PANADERIA DOÑA ROSA'],
    ['Café Aurora', '“Café', 'Aurora”'],
    ['S/ 25.00', 's/25.00'],
    ['Logo 100', 'L0G0 1OO'],
    ['Feliz Solo 1 día', 'FeIiz S0LO l día'],
    ['ILUMINA', 'lLUMlNA'],
    ['¡No te lo pierdas!', 'NO TE LO PIERDAS'],
    ['Black Friday', 'BLACKFRIDAY'],
    ['pan y vino', 'pan vino'], // «y» is lost in a copy more often than in a picture
    // «QUE» is «qué» and «que», in one text or in two.
    ['¿Qué esperas? Que no te lo cuenten', '¿QUE ESPERAS? QUE NO TE LO CUENTEN'],
    [['Aquí está', 'Esta semana'], 'AQUI ESTA', 'ESTA SEMANA'],
    [['Té helado', 'Te esperamos'], 'TE HELADO', 'TE ESPERAMOS'],
  ]) assert.deepEqual(wrong(wanted, ...lines), [], `${wanted} / ${lines.join(' / ')}`);
  // In small letters it is another word, and an ñ is always another letter.
  assert.deepEqual(wrong(['Té helado', 'Te esperamos'], 'Te helado', 'Te esperamos'), ['Té→Te']);
  assert.deepEqual(wrong('Feliz año nuevo', 'FELIZ ANO NUEVO'), ['año→ANO']);
});

test('a letter that nobody could tell is not a mistake', () => {
  assert.deepEqual(wrong('Mistura', 'Mist_ra'), []);
  assert.deepEqual(wrong('Mistura', 'Mistrua'), ['Mistura→Mistrua']);
});

test('the words of another text of the picture are not taken for a misspelled one', () => {
  assert.deepEqual(wrong(['Casa', 'Caza'], 'Casa', 'Caza'), []);
  assert.deepEqual(wrong(['Casa', 'Caza'], 'Casa'), ['Caza→null']);
  const box = { x: 1, y: 2, width: 3, height: 4 };
  assert.deepEqual(wrongWords('Pan dulce', [{ text: 'PAN DULSE', box }, { text: 'VINO TINTO' }], ['Vino tinto']), [{ word: 'dulce', read: 'DULSE', box }]);
});

test('the lines where a text is written are found also when it is misspelled', () => {
  const copied = ['MISTRUA', 'del 5 al 12', '2027'].map((text) => ({ text }));
  assert.deepEqual(linesOf('Mistura 2027', copied).map(({ text }) => text), ['MISTRUA', '2027']);
  assert.deepEqual(linesOf('Panadería', copied), []);

  // Every poster has a «de». With the lines of others, the place of a title was half of the poster: too large to be read close up or put right.
  const poster = ['FERIA GASTRONÓMICA', 'DE AREQUIPA', 'DEL 5 AL 8 DE AGOSTO', 'PLAZA DE ARMAS', 'ENTRADA DE 9 A 5', 'SÍ'].map((text) => ({ text }));
  const placed = (text) => linesOf(text, poster).map((line) => line.text);
  assert.deepEqual(placed('Feria Gastronómica de Arequipa'), ['FERIA GASTRONÓMICA', 'DE AREQUIPA']);
  for (const text of ['Plaza de Armas', 'Del 5 al 8 de agosto', 'Entrada de 9 a 5', 'Sí']) assert.deepEqual(placed(text), [text.toUpperCase()]);
  // The «30» of another dish is like the «32» that is in its own line, and the 4 pm of a schedule is not the other one.
  const at = (text, lines, others) => linesOf(text, lines.map((line) => ({ text: line })), others).map((line) => line.text);
  assert.deepEqual(at('32', ['Ceviche', '30', 'Lomo saltado', '32']), ['32']);
  assert.deepEqual(at('4:00 pm', ['10 AM - 4 PM', '9:00 PM'], ['10 am - 4 pm', '4:00 pm']), []);
  assert.deepEqual(at('4:00 pm', ['LUNES - VIERNES 9 AM - 4 PM', '1:00 PM'], ['Lunes a viernes 9 am a 4 pm', '4:00 pm']), [], 'with its «a» or without it');
  // The price of a dish is beside it, and not the first one that is like it.
  assert.deepEqual(at('Causa S/ 15', ['CEVICHE', '18', 'JALEA', '45', 'CAUSA', '16'], ['Ceviche S/ 18', 'Jalea S/ 45', 'Causa S/ 15']), ['CAUSA', '16']);
  // Where it is whole, as it is written there.
  const places = placesIn('Sofía', [{ text: 'CUMPLEAÑOS DE SOFIA' }, { text: 'Sofía te espera' }, { text: 'SONIA' }]);
  assert.deepEqual(places.map(({ text, lines }) => [text, lines[0].text]), [['SOFIA', 'CUMPLEAÑOS DE SOFIA'], ['Sofía', 'Sofía te espera']]);
  // Not as a part of the one that it takes the place of.
  const shop = (...lines) => placesIn('Yolita', lines.map((line) => ({ text: line })), 'Bodega Yolita').length;
  assert.deepEqual([shop('BODEGA YOLITA'), shop('YOLITA'), shop('YOLITA', 'BODEGA YOLITA TE ESPERA'), shop('BODEGA', 'YOLITA')], [0, 1, 1, 0]);
  assert.deepEqual(['S/ 25', '8:00 PM', 'Sábado 14', 'Ceviche S/ 25', 'SALE'].map(isFigure), [true, true, true, false, false]);
  assert.deepEqual([mistakes('mistura', 'mistrua'), mistakes('', 'ab'), spelled('Año')], [1, 2, 'A-ñ-o']);
  assert.deepEqual(wordsOf('  «Año» — nuevo… ').map(({ word }) => word), ['año', 'nuevo']);
});
