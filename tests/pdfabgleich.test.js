// node tests/pdfabgleich.test.js
// api/src/pdfabgleich.js: Sichtbild gegen XML, keine Rückfrage bei Gutschrift, langer Rechnung oder anderer Schreibweise der Nummer.
const assert = require('assert');
const path = require('path');
require(path.join(__dirname, '../api/scripts/sync.js'));
const { PDFDocument, StandardFonts } = require('../api/node_modules/pdf-lib');
const { pdfXmlAbgleich } = require('../api/src/pdfabgleich');

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };

const FUELLER = 'Lieferung laut Auftrag vom Oktober, Abnahme durch den Kunden erfolgt, alle Angaben ohne Gewähr, Erfüllungsort ist der Sitz des Lieferanten.';

async function pdf(seiten) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const zeilen of seiten) {
    const s = doc.addPage([595, 842]);
    [FUELLER].concat(zeilen).forEach((z, i) => s.drawText(z, { x: 40, y: 800 - i * 16, size: 8, font }));
  }
  return Buffer.from(await doc.save());
}

(async () => {
  const daten = { nummer: '4711081', mwst: 2.84, brutto: 17.79 };

  let a = await pdfXmlAbgleich(await pdf([['Rechnung 4711081', 'Mehrwertsteuer 19 % 2,84 EUR', 'Gesamtbetrag 17,79 EUR']]), daten);
  gleich([a.status, a.materiell], ['ok', false], 'alles gleich');

  a = await pdfXmlAbgleich(await pdf([['Gutschrift 4711081', 'Mehrwertsteuer 19 % -2,84 EUR', 'Gesamtbruttobetrag -17,79 EUR']]), daten);
  gleich(a.status, 'ok', 'Gutschrift: negativ im Bild, positiv in der XML');

  const lang = [['Rechnung 4711081'], ['Seite 2'], ['Seite 3'], ['Seite 4'], ['Mehrwertsteuer 19 % 2,84 EUR', 'Gesamtbetrag 17,79 EUR']];
  a = await pdfXmlAbgleich(await pdf(lang), daten);
  gleich(a.status, 'ok', 'Summe auf Seite 5');

  a = await pdfXmlAbgleich(await pdf([['Beleg 10085621', 'MwSt. 2,84 EUR', 'Summe 17,79 EUR']]), { nummer: 'DRA/10085621', mwst: 2.84, brutto: 17.79 });
  gleich(a.status, 'ok', 'Nummer ohne Präfix im Bild');
  a = await pdfXmlAbgleich(await pdf([['Beleg 92658542', 'MwSt. 2,84 EUR', 'Summe 17,79 EUR']]), { nummer: '0092658542', mwst: 2.84, brutto: 17.79 });
  gleich(a.status, 'ok', 'führende Nullen');

  // Echte Abweichungen bleiben
  a = await pdfXmlAbgleich(await pdf([['Rechnung 4711081', 'MwSt. 3,84 EUR', 'Summe 18,79 EUR']]), daten);
  gleich([a.status, a.materiell, /Steuerbetrag/.test(a.hinweis), /Bruttobetrag/.test(a.hinweis)], ['abweichung', true, true, true], 'andere Beträge');
  a = await pdfXmlAbgleich(await pdf([['Rechnung 4711082', 'MwSt. 2,84 EUR', 'Summe 17,79 EUR']]), daten);
  gleich([a.status, /Rechnungsnummer/.test(a.hinweis)], ['abweichung', true], 'andere Nummer');

  // Seit 17.11.2026: Empfänger, Ort, Datum, IBAN (erfundene Firmen, Beispiel-IBANs mit gültiger Prüfziffer)
  const voll = { nummer: '4711081', mwst: 2.84, brutto: 17.79, empfaenger: 'Muster Gießerei GmbH & Co. KG', empfaengerOrt: 'Beispielstadt',
    datum: '2026-11-04', iban: 'DE89370400440532013000' };
  const kopf = ['MUSTER GIESSEREI GMBH', 'Am Werk 1', '12345 Beispielstadt', 'Rechnung 4711081 vom 04.11.2026'];
  const fuss = ['Mehrwertsteuer 19 % 2,84 EUR', 'Gesamtbetrag 17,79 EUR'];
  const bank = 'Bank: Beispielbank, IBAN DE89 3704 0044 0532 0130 00, BIC BEISDEXX';
  a = await pdfXmlAbgleich(await pdf([[...kopf, ...fuss, bank]]), voll);
  gleich(a.status, 'ok', 'Empfänger in anderer Schreibweise, Datum, IBAN in Gruppen');

  a = await pdfXmlAbgleich(await pdf([[...kopf, ...fuss, bank]]), Object.assign({}, voll, { empfaenger: 'Andere Hütte AG' }));
  gleich([a.status, a.materiell, /Empfänger „Andere Hütte AG“/.test(a.hinweis)], ['abweichung', true, true], 'anderer Empfänger');
  a = await pdfXmlAbgleich(await pdf([[...kopf, ...fuss, bank]]), Object.assign({}, voll, { empfaengerOrt: 'Musterhausen' }));
  gleich([a.status, /Ort des Empfängers/.test(a.hinweis)], ['abweichung', true], 'anderer Ort');

  a = await pdfXmlAbgleich(await pdf([[...kopf, ...fuss, bank]]), Object.assign({}, voll, { datum: '2026-11-03' }));
  gleich(a.status, 'ok', 'Datum einen Tag versetzt (Zeitzone)');
  a = await pdfXmlAbgleich(await pdf([[...kopf, ...fuss, bank]]), Object.assign({}, voll, { datum: '2026-10-28' }));
  gleich([a.status, /Rechnungsdatum 28\.10\.2026/.test(a.hinweis)], ['abweichung', true], 'anderes Datum');
  a = await pdfXmlAbgleich(await pdf([['MUSTER GIESSEREI GMBH', '12345 Beispielstadt', 'Rechnung 4711081', 'Invoice date: 4 November 2026', ...fuss, bank]]), voll);
  gleich(a.status, 'ok', 'Datum ausgeschrieben');

  a = await pdfXmlAbgleich(await pdf([[...kopf, ...fuss, 'IBAN DE02 1203 0000 0000 2020 51, BIC BEISDEXX']]), voll);
  gleich([a.status, a.bankverbindung, a.hinweis.startsWith('Bankverbindung vor der Zahlung klären: IBAN in der XML DE89 3704 0044 0532 0130 00, im PDF DE02 1203'),
    /bekannte Telefonnummer/.test(a.hinweis), /Gebucht wird aus der XML/.test(a.hinweis)], ['abweichung', true, true, true, false],
    'anderes Konto im Bild: vor der Zahlung klären, nicht aus der XML buchen');
  a = await pdfXmlAbgleich(await pdf([[...kopf, ...fuss, 'IBAN DE02 1203 0000 0000 2020 51, BIC BEISDEXX']]), Object.assign({}, voll, { datum: '2026-10-28' }));
  gleich([a.bankverbindung, /^Bankverbindung/.test(a.hinweis), /Außerdem: Rechnungsdatum 28\.10\.2026/.test(a.hinweis), a.hinweis.length <= 255],
    [true, true, true, true], 'Bankverbindung zuerst, weitere Abweichungen dahinter');
  a = await pdfXmlAbgleich(await pdf([[...kopf, ...fuss, 'Bitte überweisen Sie den Betrag ohne Abzug.']]), voll);
  gleich(a.status, 'ok', 'keine IBAN im Bild: keine Aussage');
  a = await pdfXmlAbgleich(await pdf([[...kopf, ...fuss, 'Bank: Beispielbank IBAN: DE89 3704', '0044 0532 0130 00 / BIC BEISDEXX', 'Zweitkonto IBAN DE02 1203 0000 0000 2020 51']]), voll);
  gleich(a.status, 'ok', 'IBAN umbrochen, zweites Konto daneben');
  a = await pdfXmlAbgleich(await pdf([[...kopf, ...fuss, 'COBA DE FF 683 DE89 3704 0044 0532 0130 00']]), voll);
  gleich(a.status, 'ok', 'BIC-Rest direkt vor der IBAN');
  a = await pdfXmlAbgleich(await pdf([[...kopf, ...fuss, 'IBAN DE02 1203 0000 0000 2020 52']]), voll);
  gleich(a.status, 'ok', 'IBAN im Bild mit falscher Prüfziffer zählt nicht');

  // Schlussrechnung nach Abschlägen (10.12.2026): mwst und brutto sind die Restbeträge
  const schluss = { nummer: 'S-26-0001', mwst: 10640, brutto: 66640, gezahlt: 204680, gesamtMwst: 43320, gesamtBrutto: 271320 };
  const abzuege = ['Abzüglich Rechnung A-1 netto -60.000,00 Mwst. -11.400,00 brutto -71.400,00', 'Abzüglich Rechnung A-2 netto -56.000,00 Mwst. -10.640,00 brutto -66.640,00'];
  a = await pdfXmlAbgleich(await pdf([['Schlussrechnung S-26-0001', ...abzuege, 'Restbetrag netto 56.000,00', 'Mwst. 19,00 % 10.640,00', 'Restbetrag brutto 66.640,00']]), schluss);
  gleich([a.status, a.materiell], ['ok', false], 'Schlussrechnung: Rest im Bild');
  a = await pdfXmlAbgleich(await pdf([['Schlussrechnung S-26-0001', 'Gesamt netto 228.000,00', 'Mwst. 19 % 43.320,00', 'Gesamt brutto 271.320,00', 'abzüglich Abschläge -204.680,00', 'Zu zahlen 66.640,00']]), schluss);
  gleich(a.status, 'ok', 'Schlussrechnung: Gesamt im Bild, Rest nur als Zahlbetrag');
  a = await pdfXmlAbgleich(await pdf([['Schlussrechnung S-26-0001', 'Mwst. 19 % 9.999,00', 'Zu zahlen 59.999,00']]), schluss);
  gleich([a.status, a.materiell], ['abweichung', true], 'Schlussrechnung: anderer Betrag bleibt Abweichung');
  a = await pdfXmlAbgleich(await pdf([['Rechnung 4711081', 'Mehrwertsteuer 19 % 43.320,00 EUR', 'Gesamtbetrag 271.320,00 EUR']]),
    { nummer: '4711081', mwst: 2.84, brutto: 17.79, gesamtMwst: 43320, gesamtBrutto: 271320, gezahlt: 0 });
  gleich(a.status, 'abweichung', 'ohne gezahlte Beträge zählen Gesamtbeträge nicht als Ersatz');

  console.log(`pdfabgleich: ${n} Prüfungen grün`);
})().catch(e => { console.error(e); process.exit(1); });
