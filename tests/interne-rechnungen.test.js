// node tests/interne-rechnungen.test.js
// Rechnungen zwischen den eigenen Werken: Aussteller bleibt das Werk, dessen Formular es ist, auch wenn der
// Kunde ein Werk ist und seine Rechnungsmail unten gedruckt steht. Erfundene Belege, durch den ganzen Parser.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ctx = { console: { log() {}, warn() {}, error() {} }, window: {}, Math, Date, JSON, RegExp, String, Number, Array, Object, Set, Map, parseFloat, parseInt, isNaN };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/parser.js'), 'utf8')
  + '\nthis.parse = extractInvoiceDataFromItems; this.reg = _COMPANY_REGISTRY; this.werk = _detectCompany;', ctx);

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };
const PW = 595, PH = 842;
/** Seiten aus Textzeilen: oben beginnen, gleicher Abstand. „>“ am Anfang steht in der rechten Spalte. */
const lesen = (...seiten) => ctx.parse(seiten.flatMap((zeilen, s) => zeilen.map((zeile, i) => {
  const rechts = zeile.startsWith('>'), text = rechts ? zeile.slice(1) : zeile;
  return { text, x: rechts ? 380 : 40, y: 800 - i * (700 / Math.max(zeilen.length, 35)), pw: PW, ph: PH, w: text.length * 5, page: s + 1 };
})));

const MAIL = { WGC: 'rechnung@walze-coswig.de', SHB: 'rechnung@shb-guss.de', ZAI: 'rechnung@dihag-zaigler.com', EIS: 'rechnung@dihag-gienanth.com',
  LEG: 'rechnung@lintorfereg.de', EWA: 'rechnung@ewa-guss.de', MEG: 'erechnung@meuselwitz-guss.de' };
const WERKE = Object.keys(MAIL);
const anschrift = w => [ctx.reg[w].verkaeufer, ctx.reg[w].verkaeufstrasse, ctx.reg[w].verkaeufplz + ' ' + ctx.reg[w].verkaeufstadt];
const mailZeile = w => 'Rechnungsempfänger: ' + MAIL[w];
const FERIEN = ['Betriebsurlaub zum Jahreswechsel', ...Array.from({ length: 19 }, (_, i) => `Unser Betrieb bleibt geschlossen, Zeile ${i + 1}`)];

const FORMULAR = {
  // Briefkopf und Fuß sind Grafik, im Text verrät nur die AGB-Zeile und die Kontakt-Mail Zaigler
  ZAI: k => ['>Rechnung', anschrift(k)[0], '>(Original)', anschrift(k)[1], anschrift(k)[2], '>Kunden-Nr.: 900001',
    '>SAP-Nr.: 1009', '>Beleg-Nr.: 2026.009001', '>Beleg-Datum: 11.12.2026', '>Lieferanten-Nr.: 7700123', '>Ihre Ust.ID: ' + ctx.reg[k].verkaeufervat,
    '>Ansprechpartner: Muster Erika', '>Telefon: +49 9221 944-0', '>E-Mail: erika.muster@dihag-zaigler.com',
    'Pos. Bezeichnung Menge Einheit Einzelpreis EUR Gesamtpreis EUR', 'Best.Nr. 4500012345 Pos. 20',
    '1 Gehäuse GH 100 10 Stück 50,00 500,00', 'Lieferschein-Nr.: 2026.008001', 'Lieferdatum: 11.12.2026',
    'Nettobetrag MwSt. MwSt. -Betrag Rechnungsbetrag', '500,00 0,00 % 0,00 500,00',
    'Zahlungsbedingung: "Zahlbar ohne Abzug bis zum 21.12.2026!"',
    'Die AGB können auf unserer Homepage unter www.dihag-zaigler.com heruntergeladen werden.',
    'Es handelt sich um einen nicht steuerbaren Innenumsatz.', 'Leistungstag = Tag des Lieferscheins', 'Unsere Bankverbindung lautet:',
    'Sparkasse Muster - IBAN DE02 1203 0000 0000 2020 51 - BIC: BYLADEM1001', mailZeile(k)],
  EIS: k => ['DIHAG Gienanth GmbH | Ramsener Str. 1 | 67304 Eisenberg (Pfalz)', 'Konto bei Empfänger (2) Vermerk des Erhalts',
    '80299999', ...anschrift(k), 'Rechnung', 'Nummer', '90199998', 'Datum', '20.10.2026', 'Endbetrag 20,00',
    'Mail info@dihag-gienanth.com | Handelsregister Amtsgericht Kaiserslautern · HRB 34046', mailZeile(k)],
  SHB: k => ['RECHNUNG', anschrift(k)[0] + ' Rechnungs-Nr. : 2600901', anschrift(k)[1] + ' Re.-Datum : 25.09.2026', anschrift(k)[2],
    'Nettowert 100,00 €', 'Rechnungsbetrag 119,00 €', 'SHB Stahl- und Hartgusswerk Bösdorf GmbH | www.shb-guss.de', mailZeile(k)],
  MEG: k => ['Rechnung', anschrift(k)[0] + ' Rechnungs-Nr. 202609901', 'Datum 22.10.2026', 'UST-ID.Nr. DE150528912', ...anschrift(k).slice(1),
    'Ihre Kunden-Nr. Ihre Zeichen Ihre Bestell-Nr. Ihre Bestellung vom', '200001/60000001 Frau Muster 4500012345 22.08.2026', mailZeile(k)],
  WGC: k => ['Rechnung Nr: 4260901', ...anschrift(k), 'Pos Artikel Menge Einzelpreis Gesamt', '1 31857 1 Stück 100,00 100,00',
    'sales@walze-coswig.de', mailZeile(k)],
};
const sap = (fuss, w) => k => ['Rechnung', 'Nummer 92099001', ...anschrift(k), 'Datum 20.10.2026', 'Kundenauftrag 5398', 'Ihre UST-ID ' + ctx.reg[k].verkaeufervat,
  'Unsere UST-ID ' + ctx.reg[w].verkaeufervat, '10 Material 3009999 Gehäuse DN 50', 'Menge 3 ST', fuss, mailZeile(k)];
FORMULAR.EWA = sap('Mail info@ewa-guss.de | Handelsregister Amtsgericht Jena · HRB 110887', 'EWA');
FORMULAR.LEG = sap('Mail info@lintorfereg.de | Handelsregister Amtsgericht Düsseldorf · HRB 42982', 'LEG');

// 1) Jedes Werk an jedes andere, mit und ohne angehängte Zusatzseite (Betriebsurlaub)
for (const von of WERKE) for (const an of WERKE) {
  if (von === an) continue;
  for (const [art, seiten] of [['eine Seite', []], ['mit Zusatzseite', [FERIEN]]]) {
    const r = lesen(FORMULAR[von](an), ...seiten);
    gleich([r.gesellschaft, r.verkaeufervat], [von, ctx.reg[von].verkaeufervat], `${von} an ${an}, ${art}`);
  }
}

// 2) Der Fall aus der Praxis: Zaigler an Gienanth mit Betriebsurlaub auf Seite 2
const z = lesen(FORMULAR.ZAI('EIS'), FERIEN);
gleich([z.verkaeufer, z.verkaeufstadt, z.registernr], ['Dihag Zaigler GmbH', 'Kulmbach', 'HRB 291945'], 'Rechnungssteller Zaigler');
gleich([z.kaeufer, z.kaeufervat, z.kaeufermail], ['DIHAG Gienanth GmbH', 'DE368676368', 'rechnung@dihag-gienanth.com'], 'Kunde Gienanth mit gedruckter Rechnungsmail');
gleich(z.iban, 'DE02120300000000202051', 'gedruckte IBAN, nicht die aus den Stammdaten');

// 3) Ohne bekanntes Formular: Die Rechnungsmail des Kunden allein macht niemanden zum Aussteller
gleich(ctx.werk('Rechnung 4711\n' + mailZeile('EIS'), mailZeile('EIS')), null, 'nur Kundenmail: kein Werk');
gleich(ctx.werk('Rechnung 4711\nHRB 291945 DIHAG Zaigler GmbH\n' + mailZeile('EIS'), mailZeile('EIS')).gesellschaft, 'ZAI', 'Kundenmail im Fuß zählt nicht');
gleich(ctx.werk('Rechnung 4711\nRechnungs-Mail : ' + MAIL.SHB + '\nwww.dihag-zaigler.com', '').gesellschaft, 'ZAI', 'Rechnungs-Mail zählt nicht');

console.log(`interne-rechnungen: ${n} Prüfungen grün`);
