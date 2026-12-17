// node tests/eis-ausgang.test.js
// Ausgangsrechnung EIS (DIHAG Gienanth, SAP): erfundene Belege im Layout, das pdf.js liefert.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ctx = { console: { log() {}, warn() {}, error() {} }, window: {}, Math, Date, JSON, RegExp, String, Number, Array, Object, Set, Map, parseFloat, parseInt, isNaN };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/parser.js'), 'utf8')
  + '\nthis.eis = extractEis; this.block = _eisBestellblock; this.istEis = _isEisInvoice; this.mail = _eisKontaktMail; this.nurInland = werkNurInland; this.unterschrift = werkDrittlandUnterschrift;'
  + '\nthis.adresse = _eisAdresse; this.werkErkennen = _detectCompany; this.formel = werkMailGrussformel; this.absender = werkMailAbsenderUnterschrift;', ctx);

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };
const NL = String.fromCharCode(10);
const FUSS = [
  'DIHAG Gienanth GmbH· Ramsener Straße 1 · 67304 Eisenberg (Pfalz) |www.dihag-gienanth.com Tel+49 (0) 6351 408-0 ·Fax+49 (0) 6351 408-101',
  'Handelsregister Amtsgericht Kaiserslautern HRB 34046 · USt.-IdNr. DE368676368 · Deutsche Bank AG · BIC DEUTDE8EXXX',
  'IBAN DE46 8207 0000 0154 6985 01 | Geschäftsführung , Viktor Babushchak · Dr. Hans-Jürgen Brenninger',
];
const KOPF_BESTELLUNG = [
  '(10) Ihr Zeichen (11) Bestellnummer Datum (12) Ihr Kontakt (13) Durchwahl (14) Unsere', 'Auftragsnummer',
  '4500012345 Muster Erika 06351/408-999', '09.07.2026', '30009999',
  'frei (20) unfrei (15) Lieferbedingungen (19) Versandart (21) Verpackungsart (22) Versandzeichen (23) Brutto Gesamt- (24) Netto',
  'FCA Frei Frachtführer gewicht', 'X Eisenberg LKW 1.234 1.200',
];
const POS_KOPF = [
  '(27) (28) Bestellnummer/ Sach-Nr. (29) Bestellungsbezeichnung (30)Menge M (32) Preis (34)Gesamtpreis in EUR',
  'Pos. (21) Verpackungsart E (18) Einheit EUR',
];

// 1) Einzelrechnung Inland, abweichende Versandanschrift, Preis je 1000 Stück
const rechnung = [
  'DIHAG Gienanth GmbH | Ramsener Str. 1 | 67304 Eisenberg (Pfalz)',
  'Konto bei Empfänger (2) Vermerk des Erhalts und der Bearbeitung (3) Lieferscheinnummer',
  '777001 80299999',
  'Rechnungsadresse (4) Versanddatum', '19.10.2026',
  'Musterbremsen GmbH', 'Werkstraße 7', 'Rechnung', '12345 Musterstadt Nummer', '90199999', 'Datum', '20.10.2026',
  'Kundennummer Ihre UST-ID Seite1 / 1', '1099999 DE999999999',
  ...KOPF_BESTELLUNG,
  '(25) Versandanschrift (26) Abladestation Zahlungsbedingung',
  '1099990 Musterbremsen GmbH Werk Süd 54321 Beispielort 30 Tage netto nach Rechnungsd.',
  'Am Hafen 3 Fälligkeitsdatum: 19.11.2026',
  ...POS_KOPF,
  '010 51234 4711-20-Muster Belagtraeger 10.161 1 2.463,52 25.031,80',
  '60000-10 /1000 ST',
  'Summe Positionen 25.031,80', 'Umsatzsteuer 19,00 % 4.756,04', 'Endbetrag 29.787,84',
  'Lieferscheindatum = Leistungsdatum',
  ...FUSS,
].join(NL);

gleich(ctx.istEis(rechnung), true, 'Layout erkannt');
let r = ctx.eis(rechnung);
gleich([r.rechnungsart, r.rechnungsnummer, r.rechnungsdatum], ['380', '90199999', '2026-10-20'], 'Art, Nummer, Datum');
gleich([r.kaeufer, r.kaeuferstrasse, r.kaeuferplz, r.kaeuferstadt, r.kaeuferland], ['Musterbremsen GmbH', 'Werkstraße 7', '12345', 'Musterstadt', 'DE'], 'Rechnungsadresse');
gleich([r.kundennummer, r.kaeufervat, r.lieferantennummer], ['1099999', 'DE999999999', '777001'], 'Kunden-Nr., USt-IdNr., Konto bei Empfänger');
gleich([r.lieferscheinnummer, r.lieferdatum], ['80299999', '2026-10-19'], 'Lieferschein und Versanddatum');
gleich([r.bestellnummer, r.verkaeufkontakt, r.verkaeuftel], ['4500012345', 'Muster Erika', '06351/408-999'], 'Bestellung und Ansprechpartner');
gleich(r.verkaeuferemail, 'erika.muster@dihag-gienanth.com', 'Kontakt-Mail aus dem Ansprechpartner');
gleich([r.lieferName, r.lieferStrasse, r.lieferPlz, r.lieferStadt], ['Musterbremsen GmbH Werk Süd', 'Am Hafen 3', '54321', 'Beispielort'], 'Versandanschrift');
gleich(r.faelligkeitsdatum, '2026-11-19', 'Fälligkeit');
gleich([r.steuerkategorie, r.steuerbetrag, r.gesamtbetrag], ['S', 4756.04, 29787.84], 'Steuer und Summe');
gleich(r.positionen.length, 1, 'eine Position');
const p = r.positionen[0];
gleich([p.posnr, p.menge, p.mwst, p.details], ['10', 10161, 19, 'Sach-Nr. 60000-10'], 'Position');
gleich(Math.round(p.menge * p.einzelpreis * 100) / 100, 25031.8, 'Gesamtpreis wie gedruckt trotz Preis je 1000');
gleich(/Zahlungsbedingung: 30 Tage netto/.test(r.notiz) && /Bestellung 4500012345 vom 09.07.2026, unsere Auftragsnummer 30009999/.test(r.notiz), true, 'Hinweis mit Zahlung und Bestellung');
gleich(/Lieferbedingung: FCA Frei Frachtführer Eisenberg/.test(r.notiz), true, 'Lieferbedingung mit Ort');
gleich(/Lieferscheindatum = Leistungsdatum/.test(r.notiz) && !/Handelsregister/.test(r.notiz), true, 'Fußtext ohne Firmenfuß');

// 2) Gutschrift mit Bezug, Preis auf der Folgezeile, Lieferschein steht unter der Adresse
const gutschrift = [
  'DIHAG Gienanth GmbH | Ramsener Str. 1 | 67304 Eisenberg (Pfalz)',
  'Konto bei Empfänger (2) Vermerk des Erhalts und der Bearbeitung (3) Lieferscheinnummer',
  '777002', 'Rechnungsadresse', '80288888', '(4) Versanddatum',
  'Beispielguss Eisengießerei', 'GmbH & Co. KG', 'Gutschrift', 'Gießereiweg 15 Nummer', '35260 Musterhausen 90188888', 'Datum', '31.08.2026',
  'Kundennummer Ihre UST-ID Seite1 / 1', '1088888 DE888888888',
  ...KOPF_BESTELLUNG,
  '(25) Versandanschrift (26) Abladestation Zahlungsbedingung',
  '1088888 Beispielguss Eisengießerei GmbH & C 35260 Musterhausen 30 Tage netto nach Rechnungsd.',
  'Gießereiweg 15 Fälligkeitsdatum: 30.09.2026',
  ...POS_KOPF,
  'GS zu RE # 90177777 vom', '17.04.2026', 'Reklamation per Mail am 05.06.2026',
  '014 50000B 90000 Muster Belagtraeger 6.720 1', '264,05 17.744,16', 'B000000FN01 / 100 ST',
  'Summe Positionen 17.744,16', 'Umsatzsteuer 19,00 % 3.371,39', 'Endbetrag 21.115,55',
  ...FUSS,
].join(NL);
r = ctx.eis(gutschrift);
gleich([r.rechnungsart, r.rechnungsnummer], ['381', '90188888'], 'Gutschrift als 381');
gleich([r.vorrechnungsnummer, r.vorrechnungsdatum], ['90177777', '2026-04-17'], 'Bezug auf die Rechnung (BT-25/26)');
gleich([r.kaeufer, r.kaeuferstrasse, r.kaeuferplz], ['Beispielguss Eisengießerei GmbH & Co. KG', 'Gießereiweg 15', '35260'], 'Name über zwei Zeilen');
gleich([r.lieferantennummer, r.lieferscheinnummer], ['777002', '80288888'], 'Konto und Lieferschein getrennt');
gleich(r.lieferName, undefined, 'gleiche Kunden-Nr. in der Versandanschrift: keine Lieferanschrift');
gleich(Math.round(r.positionen[0].menge * r.positionen[0].einzelpreis * 100) / 100, 17744.16, 'Preis aus der Folgezeile');
gleich(/Reklamation per Mail/.test(r.notiz), true, 'Grund der Gutschrift im Hinweis');

// 3) EU: Rechnungsadresse im Inland, Lieferung nach Rumänien, Zuschläge in der Position
const eu = [
  'DIHAG Gienanth GmbH | Ramsener Str. 1 | 67304 Eisenberg (Pfalz)',
  'Konto bei Empfänger (2) Vermerk des Erhalts und der Bearbeitung (3) Lieferscheinnummer',
  '777003 80277777', 'Rechnungsadresse (4) Versanddatum', '14.10.2026',
  'Muster Friction Products', 'International GmbH', 'Rechnung', 'Musterweg 9 Nummer', '99999 Beispielstadt 90177778', 'Datum', '14.10.2026',
  'Kundennummer Ihre UST-ID Seite1 / 2', '1077777 RO99999999',
  ...KOPF_BESTELLUNG,
  '(25) Versandanschrift (26) Abladestation Zahlungsbedingung',
  '1077770 Muster Friction Prods. 107025 Beispiel-Ort, Prahova 10 Tage netto', 'Fälligkeitsdatum: 24.10.2026',
  ...POS_KOPF,
  'Ship to adress:', 'Muster Friction Products', 'West Park 1', 'Romania',
  '010 50001 L-00001 Anpressplatte 48 1 9,19 441,12', '0400000000000 Stat. Warennummer 87089390 / 1 ST',
  'Metallteuerungszuschlag 0,72 34,42', 'Energieteuerungszuschlag 0,53 25,52', 'Gesamtnettowert 10,44 501,06',
  'Summe Positionen 501,06', 'Umsatzsteuer 0,00 0,00',
  ...FUSS,
  'Rechnung Nr. 90177778 vom 14.10.2026 Seite 2 / 2', 'Endbetrag 501,06', 'Steuerfreie Innergemeinschaftliche Lieferung',
  ...FUSS,
].join(NL);
r = ctx.eis(eu);
gleich([r.kaeuferland, r.lieferLand, r.steuerkategorie], ['DE', 'RO', 'K'], 'Anschrift Inland, Lieferung RO, innergemeinschaftlich');
gleich([r.positionen[0].mwst, r.gesamtbetrag], [0, 501.06], '0 % und Endbetrag von Seite 2');
gleich(Math.round(r.positionen[0].menge * r.positionen[0].einzelpreis * 100) / 100, 501.06, 'Gesamtnettowert inkl. Zuschlägen');
gleich(/Metallteuerungszuschlag/.test(r.positionen[0].details), true, 'Zuschläge in der Positionsbeschreibung');
gleich(/Seite 2/.test(r.notiz), false, 'Seitenkopf nicht im Hinweis');

// 4) Drittland, englisch: Schlussrechnung mit Anzahlung, Ansprechpartner ohne Durchwahl
const kopfEn = (titel, nr) => [
  'DIHAG Gienanth GmbH | Ramsener Str. 1 | 67304 Eisenberg (Pfalz)',
  'account number at recipient (2) notices of receipt and processing (3) delivery note no.',
  'invoice address (4) dispatch date',
  'Beispiel Casting Co., Ltd.', '1 Sample Road', titel, 'SAMPLETOWN 690-0000 no.', 'JAPAN ' + nr, 'date', '09.07.2026',
  'customer number at Gienanth your VAT-ID Page1 / 2', '1066666',
  '(10) your reference (11) order no date (12) your contact (13) direct dial (14) our order number',
];
const schluss = [
  ...kopfEn('Invoice', '90166666'),
  'IPD-026-099 Mustermann Jörg', '6173', '25.03.2026',
  'free (20) not free (15) Incoterms (19) disp.type (21) packing type (22) disp.character (23) gross total (24) net',
  'Free Carrier Eisenberg weight', 'X 0 0',
  '(25) shipping-address (26) receiving-/unloading pt terms of payment',
  '1066666 Beispiel Casting Co., Ltd. 6900000 Sampletown 60 days net after date of invoice',
  '1 Sample Road Due date: 07.09.2026',
  '(27) (28)order no./suppl.ref.no. (29) order description (30) quantity U (32) price (34)total EUR',
  'Pos. (21) packing type M (18) unit EUR',
  '010 MODELL HF 5 pairs of moulding boxes 1 1 175.000,00 175.000,00', '/ 1 PC', '70% final payment after release for production',
  'Total Amount Before Tax 175.000,00', 'German VAT 0,00 0,00', 'Total Amount 175.000,00',
  'payments received until date of final invoice', 'invoice no./date % net value VAT Final amount',
  '90165555/10.04.2026 0,00 52.500,00 0,00 52.500,00', 'total amount 0,00 52.500,00 0,00 52.500,00',
  'remaining amount net 122.500,00', 'VAT 0,00 %', 'due remaining amount 122.500,00',
  ...FUSS,
  'Invoice Nr. 90166666 from 09.07.2026 Page 2 / 2', 'Tax-Exempt Export',
  'Country of origin: Federal Republic of Germany', '----------------------------------', 'signat',
  ...FUSS,
].join(NL);
r = ctx.eis(schluss);
gleich([r.rechnungsart, r.rechnungsnummer, r.kaeuferland, r.steuerkategorie], ['380', '90166666', 'JP', 'G'], 'Drittland, Ausfuhr');
gleich([r.bestellnummer, r.verkaeufkontakt, r.verkaeuftel], ['IPD-026-099', 'Mustermann Jörg', '+49 6351 408-0'], 'Kontakt ohne Durchwahl, Zentrale');
gleich(r.verkaeuferemail, 'joerg.mustermann@dihag-gienanth.com', 'Kontakt-Mail auch ohne Durchwahl');
gleich([r.gezahlt, r.vorrechnungsnummer, r.vorrechnungsdatum], [52500, '90165555', '2026-04-10'], 'Anzahlung als bereits gezahlt (BT-113)');
gleich(/Anzahlungen: 90165555 vom 10.04.2026 über 52500,00 EUR/.test(r.notiz), true, 'Anzahlung im Hinweis');
gleich(/remaining|due remaining|total amount 0,00/i.test(r.notiz), false, 'Restbetragszeilen nicht im Hinweis');
gleich(/Country of origin/.test(r.notiz) && !/signat/.test(r.notiz), true, 'Ursprungsangabe im Hinweis, Unterschriftszeile nicht');

// 5) Gutschrift ins Drittland ohne Zahlungsziel, Durchwahl über zwei Zeilen
const gsEn = [
  ...kopfEn('Credit Memo', '90166667'),
  '95001460 Muster Hans (0) 6351 408', '34000262', '21.04.2026 262',
  'free (20) not free (15) Incoterms (19) disp.type (21) packing type (22) disp.character (23) gross total (24) net',
  'weight', 'X 0 0',
  '(25) shipping-address (26) receiving-/unloading pt terms of payment',
  '1066666 Beispiel Casting Co., Ltd. 6900000 Sampletown', '1 Sample Road Due date:',
  '(27) (28)order no./suppl.ref.no. (29) order description (30) quantity U (32) price (34)total EUR',
  'Pos. (21) packing type M (18) unit EUR',
  '010 99999QUHF Quality cost reimbursement 1 1 4.596,32 4.596,32', 'Code-No 84099900 / 1 PC',
  'Total Amount Before Tax 4.596,32', 'German VAT 0,00 0,00', 'Total Amount 4.596,32',
  ...FUSS,
].join(NL);
r = ctx.eis(gsEn);
gleich([r.rechnungsart, r.faelligkeitsdatum], ['381', undefined], 'Gutschrift ohne Fälligkeit');
gleich(/^Zahlungsbedingung: Gutschrift$/m.test(r.notiz), true, 'Zahlungshinweis für BR-CO-25');
gleich(r.verkaeuftel, '(0) 6351 408 262', 'Durchwahl aus zwei Zeilen');

// 5b) Auftragsnummer in der Zeile des Bestelldatums (17.12.2026): gehört nicht in die Telefonnummer
const mitDatumszeile = (...zeilen) => ctx.eis(rechnung.replace(['4500012345 Muster Erika 06351/408-999', '09.07.2026', '30009999'].join(NL), zeilen.join(NL)));
for (const [tel, nr] of [['06351/408-999', '6999'], ['06351/408-999', '30009999'], ['06351 408 999', '30009999'], ['06351/408-999', '999']]) {
  const x = mitDatumszeile('4500012345 Muster Erika ' + tel, '09.07.2026 ' + nr);
  gleich(x.verkaeuftel, tel, 'Durchwahl ohne Auftragsnummer ' + nr);
  gleich(x.notiz.includes('Bestellung 4500012345 vom 09.07.2026, unsere Auftragsnummer ' + nr), true, 'Auftragsnummer im Hinweis ' + nr);
}
r = mitDatumszeile('4500012345 Muster Erika', '09.07.2026 6999');
gleich(r.verkaeuftel, '+49 6351 408-0', 'ohne Durchwahl bleibt die Zentrale');
gleich(r.notiz.includes('unsere Auftragsnummer 6999'), true, 'ohne Durchwahl: Auftragsnummer im Hinweis');
r = mitDatumszeile('4500012345 Muster Erika (0) 6351 408', '09.07.2026 262 34000262');
gleich(r.verkaeuftel, '(0) 6351 408 262', 'Rest der Durchwahl und Auftragsnummer in einer Zeile');
gleich(r.notiz.includes('unsere Auftragsnummer 34000262'), true, 'beides in einer Zeile: Auftragsnummer im Hinweis');
r = mitDatumszeile('4500012345 Muster Erika (0) 6351 408', '09.07.2026 6999');
gleich(r.verkaeuftel, '(0) 6351 408', 'vierstellige Auftragsnummer ergänzt keine Durchwahl');

// 5c) Bestellblock nach Spalten (17.12.2026): Lage wie im Formular, w = Breite des Textes
const w = t => t.length * 5.56;
const feld = (text, x, y, page = 1) => ({ text, x, y, w: w(text), page, pw: 595, ph: 842 });
const blockItems = (werte, englisch) => [
  ...(englisch ? [['(10) your reference', 26], ['(11) order no', 136], ['date', 244], ['(12) your contact', 312], ['(13) direct dial', 386], ['(14) our order number', 451]]
    : [['(10) Ihr Zeichen', 26], ['(11) Bestellnummer', 136], ['Datum', 244], ['(12) Ihr Kontakt', 312], ['(13) Durchwahl', 386], ['(14) Unsere', 451]]).map(([t, x]) => feld(t, x, 582)),
  ...(englisch ? [] : [feld('Auftragsnummer', 451, 575)]),
  ...werte.map(([t, x, y]) => feld(t, x, y)),
  feld(englisch ? 'free' : 'frei', 26, 546), feld('(20)', 45, 546), feld('(19) Versandart', 193, 546), feld('X', 30, 530), feld('1.234', 467, 527),
];
const alsListe = b => (b ? [b.bestellnummer, b.datum, b.kontakt, b.durchwahl, b.auftrag] : b);
const kontakt = [['Muster Erika', 315, 573], ['06351/408-999', 388, 573]];
gleich(alsListe(ctx.block(blockItems([...kontakt, ['1599999901+1599999', 139, 570], ['6999', 462, 569], ['09.07.2026', 247, 565], ['902', 139, 558]], true))),
  ['1599999901+1599999902', '09.07.2026', 'Muster Erika', '06351/408-999', '6999'], 'umgebrochene Bestellnummer wird zusammengesetzt');
gleich(alsListe(ctx.block(blockItems([['Muster Erika', 315, 573], ['1/1 B99 49999', 139, 570], ['34009999', 462, 562]]))),
  ['1/1 B99 49999', '', 'Muster Erika', '', '34009999'], 'Bestellnummer mit Leerzeichen');
gleich(alsListe(ctx.block(blockItems([...kontakt, ['0009999938', 139, 570], ['281', 28, 565], ['01.01.2012', 247, 565], ['30009999', 462, 562]]))),
  ['0009999938', '01.01.2012', 'Muster Erika', '06351/408-999', '30009999'], '„Ihr Zeichen“ gehört nicht zur Bestellnummer');
gleich(alsListe(ctx.block(blockItems([['Muster Hans', 315, 573], ['(0) 6351 408', 388, 573], ['95009999', 139, 570], ['34009999', 462, 569], ['21.04.2026', 247, 565], ['262', 388, 561]], true))),
  ['95009999', '21.04.2026', 'Muster Hans', '(0) 6351 408 262', '34009999'], 'Durchwahl über zwei Zeilen');
gleich(ctx.block(blockItems([['Bestellung', 139, 570], ['Werk Nord', 139, 558]])).bestellnummer, 'Bestellung Werk Nord', 'Umbruch an einem Leerzeichen');
gleich(ctx.block(blockItems([['AB-2026-', 139, 570], ['0815', 139, 558]])).bestellnummer, 'AB-2026-0815', 'Umbruch nach einem Bindestrich');
gleich(ctx.block(blockItems([]).filter(i => !/^\(12\)/.test(i.text))), null, 'fehlt eine Beschriftung, zählt der Fließtext');
gleich([ctx.block([]), ctx.block(undefined)], [null, null], 'ohne Formular');
// Ganzer Weg: Die Spalten gehen vor, Telefon, Bestellung und Hinweis passen zusammen
r = ctx.eis(rechnung, ctx.block(blockItems([...kontakt, ['1599999901+1599999', 139, 570], ['6999', 462, 569], ['09.07.2026', 247, 565], ['902', 139, 558]], true)));
gleich([r.bestellnummer, r.verkaeufkontakt, r.verkaeuftel], ['1599999901+1599999902', 'Muster Erika', '06351/408-999'], 'Spalten gehen vor');
gleich(r.notiz.includes('Bestellung 1599999901+1599999902 vom 09.07.2026, unsere Auftragsnummer 6999'), true, 'Hinweis mit voller Bestellnummer');
gleich(ctx.eis(rechnung, { bestellnummer: 'X1', datum: '', kontakt: '', durchwahl: '', auftrag: '' }).verkaeuftel, '+49 6351 408-0', 'ohne Durchwahl die Zentrale');

// Kontakt-Mail und Umfang
gleich(ctx.mail('Müller Anna'), 'anna.mueller@dihag-gienanth.com', 'Umlaut');
gleich(ctx.mail('Mustermann Jörg'), 'joerg.mustermann@dihag-gienanth.com', 'ö');
gleich(ctx.mail('Weiß Max Peter'), 'max-peter.weiss@dihag-gienanth.com', 'ß und zwei Vornamen');
gleich(ctx.mail('Einzelname'), '', 'ohne Vornamen keine Mail');
gleich([ctx.nurInland('EIS'), ctx.nurInland('eis'), ctx.nurInland('ZAI')], [true, true, false], 'nur Inland bei EIS');

gleich([ctx.unterschrift('EIS'), ctx.unterschrift('EWA'), ctx.unterschrift('ZAI')], [true, false, false], 'unterschriebenes Original nur bei EIS');

// Anschrift im Vereinigten Königreich: Postleitzahl in eigener Zeile oder hinter dem Ort, Ort über mehrere Zeilen
const uk = (zeilen) => { const a = ctx.adresse(zeilen); return [a.kaeufer, a.kaeuferstrasse, a.kaeuferplz, a.kaeuferstadt, a.kaeuferland, a.kaeuferzusatz]; };
gleich(uk(['Muster Engines Ltd.', 'Yarm Road', 'DARLINGTON', 'DL1 4PW', 'UNITED KINGDOM']),
  ['Muster Engines Ltd.', 'Yarm Road', 'DL1 4PW', 'DARLINGTON', 'GB', undefined], 'britische Postleitzahl in eigener Zeile');
gleich(uk(['Muster Engines Ltd.', 'Yarm Road', 'DARLINGTON DL1 4PW', 'UNITED KINGDOM']),
  ['Muster Engines Ltd.', 'Yarm Road', 'DL1 4PW', 'DARLINGTON', 'GB', undefined], 'Ort und Postleitzahl in einer Zeile');
gleich(uk(['Muster Turbo Ltd', 'St Andrews Road', 'Huddersfield', 'West Yorkshire HD1 6RA', 'UNITED KINGDOM']),
  ['Muster Turbo Ltd', 'St Andrews Road', 'HD1 6RA', 'Huddersfield', 'GB', 'West Yorkshire'], 'Ort und Grafschaft');
gleich(uk(['Muster Engines Ltd.', 'Royal Oak Way South', 'Daventry', 'Northamptonshire', 'NN11 8NU', 'UNITED KINGDOM']),
  ['Muster Engines Ltd.', 'Royal Oak Way South', 'NN11 8NU', 'Daventry', 'GB', 'Northamptonshire'], 'Grafschaft zwischen Ort und Postleitzahl');
gleich(uk(['Muster BV', 'Dorpsstraat 1', '1234 AB Utrecht', 'NIEDERLANDE']), ['Muster BV', 'Dorpsstraat 1', '1234 AB', 'Utrecht', 'NL', undefined], 'niederländische Postleitzahl');
gleich(uk(['Muster Sp. z o.o.', 'ul. Testowa 5', '12-345 Warszawa', 'POLEN']), ['Muster Sp. z o.o.', 'ul. Testowa 5', '12-345', 'Warszawa', 'PL', undefined], 'polnische Postleitzahl');
gleich(uk(['Musterbremsen GmbH', 'Werkstraße 7', '12345 Musterstadt']), ['Musterbremsen GmbH', 'Werkstraße 7', '12345', 'Musterstadt', 'DE', undefined], 'deutsche Anschrift unverändert');

// Fall aus der Praxis (Rückmeldung Vertriebsinnendienst): Konto bei Empfänger mit Buchstaben vor dem Namen, Ort mit Kürzel
// der Grafschaft, Grafschaft, Postleitzahl ohne Leerzeichen, Land auf Deutsch
gleich(uk(['Muster Engines Ltd. (DAV)', 'Royal Oak Way South', 'DAVENTRY, NORTHANTS', 'Northamptonshire', 'NN118NU', 'VEREINIGTES KÖNIGREICH']),
  ['Muster Engines Ltd. (DAV)', 'Royal Oak Way South', 'NN11 8NU', 'DAVENTRY', 'GB', 'NORTHANTS, Northamptonshire'], 'Anschrift wie im Beleg, Land aus dem Deutschen');
const gb = [
  'DIHAG Gienanth GmbH | Ramsener Str. 1 | 67304 Eisenberg (Pfalz)',
  'Konto bei Empfänger (2) Vermerk des Erhalts und der Bearbeitung (3) Lieferscheinnummer',
  '80299999', 'Rechnungsadresse (4) Versanddatum', '19.10.2026',
  '120069EISE01 Muster Engines Ltd. (DAV)', 'Royal Oak Way South', 'Rechnung', 'DAVENTRY, NORTHANTS Nummer', '90199998', 'Northamptonshire',
  'NN118NU Datum', '20.10.2026', 'VEREINIGTES KÖNIGREICH',
  'Kundennummer Ihre UST-ID Seite1 / 1', '1099001 GB999999999',
  ...KOPF_BESTELLUNG,
  ...POS_KOPF,
  '010 51234 4711-20-Muster Belagtraeger 10 1 2,00 20,00', '60000-10 /1 ST',
  'Summe Positionen 20,00', 'Umsatzsteuer 0,00 0,00', 'Endbetrag 20,00', 'Tax-Exempt Export',
  ...FUSS,
].join(NL);
r = ctx.eis(gb);
gleich([r.kaeufer, r.kaeuferstrasse, r.kaeuferplz, r.kaeuferstadt, r.kaeuferland], ['Muster Engines Ltd. (DAV)', 'Royal Oak Way South', 'NN11 8NU', 'DAVENTRY', 'GB'], 'Beleg an Kunden im Vereinigten Königreich');
gleich([r.lieferantennummer, r.rechnungsnummer, r.kundennummer], ['120069EISE01', '90199998', '1099001'], 'Konto mit Buchstaben als Konto bei Empfänger');

// Werk des Belegs: Der Aussteller steht im Fuß. Ein Kunde aus dem Konzern im Anschriftfenster ändert das Werk nicht.
const anSHB = ['SHB Stahl- und Hartgusswerk Bösdorf GmbH', 'Musterweg 1', '04571 Rötha', ...FUSS].join(NL);
gleich(ctx.werkErkennen(anSHB, FUSS.join(NL)).gesellschaft, 'EIS', 'Rechnung von Gienanth an SHB bleibt EIS');
gleich(ctx.werkErkennen(anSHB).gesellschaft, 'SHB', 'ohne Fußtext gilt der erste Treffer wie bisher');
const fussSHB = ['Handelsregister Amtsgericht Chemnitz', 'shb-guss.de Stahl- und Hartgusswerk Bösdorf GmbH'].join(NL);
gleich(ctx.werkErkennen(['DIHAG Gienanth GmbH Kunde', 'dihag-gienanth.com', fussSHB].join(NL), fussSHB).gesellschaft, 'SHB', 'Rechnung von SHB: der Fuß gehört SHB');
gleich(ctx.werkErkennen('Rechnung ohne bekannten Aussteller', 'Fuß'), null, 'kein Werk erkannt');

// Rechnungsmail EIS: Schlussformel und Unterschrift des Absenders
gleich([ctx.formel('EIS'), ctx.formel('SHB')], ['Freundliche Grüße', 'Mit freundlichen Grüßen'], 'Schlussformel nur bei EIS');
gleich([...ctx.absender('EIS', 'Muster, Erika', 'erika.muster@dihag-gienanth.com')],
  ['Erika Muster', 'DIHAG Gienanth GmbH', 'Tel.: +49 6351 408-0', 'erika.muster@dihag-gienanth.com'], 'Name aus „Nachname, Vorname“');
gleich(ctx.absender('EIS', 'Erika Muster', 'erika.muster@dihag-gienanth.com')[0], 'Erika Muster', 'Name „Vorname Nachname“');
gleich(ctx.absender('EIS', 'erika.muster@dihag-gienanth.com', 'erika.muster@dihag-gienanth.com')[0], 'DIHAG Gienanth GmbH', 'Adresse als Anzeigename: ohne Namenszeile');
gleich([...ctx.absender('EIS', 'Muster, Erika', '')], [], 'ohne Adresse keine Absender-Unterschrift');
gleich([...ctx.absender('SHB', 'Muster, Erika', 'erika.muster@werk.example')], [], 'andere Werke behalten den Ansprechpartner');

console.log(`eis-ausgang: ${n} Prüfungen grün`);
