// node tests/kundenmail.test.js
const assert = require('assert');
const { kundenMailFinden, kundenMailWahl, kundenBetreff, kundenMailIstEigen, kundenMailListe, kundenMailGueltig, kundenMailImKonzern,
  kundenMailAbweichung, kundenMailUebernehmen, kundenMailZeilen } = require('../js/kundenmail.js');

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };
const NL = String.fromCharCode(10);

const liste = [
  { werk: 'ZAI', kundennummer: '900001', vat: 'DE999999999', name: 'Beispielguss Muster GmbH', mail: 'rechnung@beispielguss.de' },
  { werk: 'ZAI', kundennummer: '900002', vat: '', name: 'Muster Motoren AG', mail: 'invoice@muster-motoren.de' },
  { werk: 'WGC', kundennummer: '900001', vat: '', name: 'Anderer Kunde GmbH', mail: 'buchhaltung@anderer.de' },
];

// Finden: Kunden-Nr. vor USt-IdNr. vor Name, immer im selben Werk
gleich(kundenMailFinden(liste, { gesellschaft: 'ZAI', kundennummer: '900001' }).mail, 'rechnung@beispielguss.de', 'Kunden-Nr. im Werk');
gleich(kundenMailFinden(liste, { gesellschaft: 'WGC', kundennummer: '900001' }).mail, 'buchhaltung@anderer.de', 'gleiche Nr. anderes Werk');
gleich(kundenMailFinden(liste, { gesellschaft: 'zai', kaeufervat: 'DE 999 999 999' }).mail, 'rechnung@beispielguss.de', 'USt-IdNr. mit Leerzeichen');
gleich(kundenMailFinden(liste, { gesellschaft: 'ZAI', kaeufer: 'muster  motoren ag' }).mail, 'invoice@muster-motoren.de', 'Name ohne Groß/klein');
gleich(kundenMailFinden(liste, { gesellschaft: 'SHB', kundennummer: '900001' }), null, 'anderes Werk ohne Eintrag');
gleich(kundenMailFinden(liste, { gesellschaft: 'ZAI', kundennummer: '123' }), null, 'unbekannter Kunde');
gleich(kundenMailFinden([], { gesellschaft: 'ZAI', kundennummer: '900001' }), null, 'leere Liste');

// Eigene Adresse: gleiche Domain wie der Verkäufer
gleich(kundenMailIstEigen('erika.muster@dihag-zaigler.com', 'vertrieb@dihag-zaigler.com'), true, 'eigene Domain');
gleich(kundenMailIstEigen('Erika.Muster@DIHAG-Zaigler.com ', 'vertrieb@dihag-zaigler.com'), true, 'eigene Domain, Groß/klein');
gleich(kundenMailIstEigen('rechnung@dihag-gienanth.com', 'vertrieb@dihag-zaigler.com'), false, 'Schwesterfirma ist Kunde');
gleich(kundenMailIstEigen('x@kunde.de', ''), false, 'ohne Verkäufer-Mail keine Aussage');
gleich(kundenMailIstEigen('x@sub.dihag-zaigler.com', 'vertrieb@dihag-zaigler.com'), false, 'nur exakt gleiche Domain');

// Übernehmen
const jetzt = '2026-10-26T10:00:00.000Z';
let neu = kundenMailUebernehmen(liste, { gesellschaft: 'ZAI', kundennummer: '900003', kaeufer: 'Neukunde GmbH',
  kaeufermail: 'eingang@neukunde.de', verkaeuferemail: 'vertrieb@dihag-zaigler.com' }, 'erika@dihag-zaigler.com', jetzt);
gleich(neu.length, 4, 'neuer Kunde angehängt');
gleich(neu[3], { werk: 'ZAI', kundennummer: '900003', vat: '', name: 'Neukunde GmbH', mail: 'eingang@neukunde.de', am: jetzt, von: 'erika@dihag-zaigler.com' }, 'Eintrag vollständig');
gleich(liste.length, 3, 'Ausgangsliste unverändert');

neu = kundenMailUebernehmen(liste, { gesellschaft: 'ZAI', kundennummer: '900001', kaeufermail: 'neu@beispielguss.de' }, '', jetzt);
gleich(neu.length, 3, 'geänderte Adresse ersetzt');
gleich([neu[0].mail, neu[0].name, neu[0].vat], ['neu@beispielguss.de', 'Beispielguss Muster GmbH', 'DE999999999'], 'Name und USt-IdNr. bleiben');

gleich(kundenMailUebernehmen(liste, { gesellschaft: 'ZAI', kundennummer: '900001', kaeufermail: 'RECHNUNG@beispielguss.de' }), null, 'Adresse schon bekannt');
gleich(kundenMailUebernehmen(liste, { gesellschaft: 'ZAI', kundennummer: '900009', kaeufermail: 'erika@dihag-zaigler.com',
  verkaeuferemail: 'vertrieb@dihag-zaigler.com' }), null, 'eigene Adresse wird nicht gemerkt');
gleich(kundenMailUebernehmen(liste, { gesellschaft: 'ZAI', kundennummer: '900009', kaeufermail: 'x@amt.de', leitwegid: '991-12345-67' }), null, 'Leitweg-ID statt Mail');
gleich(kundenMailUebernehmen(liste, { gesellschaft: 'ZAI', kaeufermail: 'x@kunde.de' }), null, 'ohne Kundenmerkmal');
gleich(kundenMailUebernehmen(null, { gesellschaft: 'shb', kaeufer: 'Kunde', kaeufermail: 'x@kunde.de' }, '', jetzt)[0].werk, 'SHB', 'Werk groß, leere Liste');

// Zeilen einlesen
const z = kundenMailZeilen([
  'Werk;Kunden-Nr.;Kunde;Mail',
  'ZAI;900001;Beispielguss Muster GmbH;rechnung@beispielguss.de',
  'zai\t900002\tMuster Motoren AG\tinvoice@muster-motoren.de',
  'ZAI, 900004, Komma GmbH, a@komma.de',
  '',
  'ZAI;900005;Ohne Mail GmbH;',
  'ZAI;900006;Kaputt;keine-mail',
].join(NL));
gleich(z.eintraege.length, 3, 'drei gültige Zeilen');
gleich(z.fehler, 2, 'zwei ohne gültige Mail');
gleich(z.eintraege[1], { werk: 'ZAI', kundennummer: '900002', vat: '', name: 'Muster Motoren AG', mail: 'invoice@muster-motoren.de' }, 'Tabulator aus Excel');
gleich(z.eintraege[2].name, 'Komma GmbH', 'Komma getrennt');

// Mehrere Adressen im Feld, Format
gleich(kundenMailListe('a@kunde.de; b@kunde.de'), ['a@kunde.de', 'b@kunde.de'], 'zwei Adressen');
gleich(kundenMailListe('a@kunde.de, b@kunde.de'), ['a@kunde.de', 'b@kunde.de'], 'mit Komma');
gleich(kundenMailListe(''), [], 'leer');
gleich(kundenMailGueltig('a@kunde.de; b@kunde.de'), true, 'zwei gültige');
gleich(kundenMailGueltig('DSFDSF'), false, 'keine Adresse');
gleich(kundenMailGueltig('a@kunde.de; DSFDSF'), false, 'eine ungültig');
gleich(kundenMailGueltig('a@kunde'), false, 'ohne Endung');

// Konzernadresse beim fremden Kunden
gleich(kundenMailImKonzern('jemand@dihag.com', 'Kunde AG'), true, 'Konzern, fremder Kunde');
gleich(kundenMailImKonzern('rechnung@dihag-beispiel.com', 'DIHAG Beispiel GmbH'), false, 'Konzern an Konzern');
gleich(kundenMailImKonzern('rechnung@kunde.de', 'Kunde AG'), false, 'Kundenadresse');
gleich(kundenMailUebernehmen(liste, { gesellschaft: 'ZAI', kundennummer: '900009', kaeufer: 'Kunde AG', kaeufermail: 'jemand@dihag.com', verkaeuferemail: 'x@werk.de' }), null, 'Konzernadresse wird nicht gemerkt');

// Abgleich mit dem Register
const ab = (d) => kundenMailAbweichung(liste, Object.assign({ gesellschaft: 'ZAI' }, d));
gleich(ab({ kundennummer: '900001', kaeufermail: 'rechnung@beispielguss.de' }), null, 'gemerkte Adresse');
gleich(ab({ kundennummer: '900001', kaeufermail: 'RECHNUNG@beispielguss.de' }), null, 'ohne Groß/klein');
gleich(ab({ kundennummer: '900002', kaeufer: 'Muster Motoren AG', kaeufermail: 'rechnung@beispielguss.de' }).art, 'gemerkt', 'Adresse eines anderen Kunden');
gleich(ab({ kundennummer: '900002', kaeufermail: 'rechnung@beispielguss.de' }).eintrag.mail, 'invoice@muster-motoren.de', 'nennt die gemerkte');
gleich(ab({ kundennummer: '900003', kaeufer: 'Neukunde AG', kaeufermail: 'rechnung@beispielguss.de' }).art, 'fremd', 'neuer Kunde mit fremder Adresse');
gleich(ab({ kundennummer: '900003', kaeufer: 'Beispielguss Werk 2 GmbH', kaeufermail: 'rechnung@beispielguss.de' }), null, 'gleiche Firma mit neuer Nummer');
gleich(ab({ kundennummer: '900003', kaeufer: 'Neukunde AG', kaeufermail: 'neu@neukunde.de' }), null, 'neuer Kunde, neue Adresse');
gleich(ab({ kundennummer: '900001', kaeufermail: 'x@y.de', leitwegid: '991-1' }), null, 'Leitweg-ID statt Mail');
gleich(ab({ kundennummer: '900001', kaeufermail: '' }), null, 'leer');
gleich(kundenMailAbweichung(liste, { gesellschaft: 'WGC', kundennummer: '900008', kaeufer: 'Neukunde AG', kaeufermail: 'rechnung@beispielguss.de' }), null, 'anderes Werk zählt nicht');

// Wahl fürs Formular: zuerst die gemerkte Adresse (an sie geht die Mail), dann die vom Beleg (07.12.2026)
const wahl = (d, beleg) => { const w = kundenMailWahl(liste.concat([{ werk: 'ZAI', kundennummer: '900004', name: 'Mit Kopie AG', mail: 'ap@kopie.example', cc: 'chef@kopie.example' }]), Object.assign({ gesellschaft: 'ZAI' }, d), beleg); return [w.mail, w.cc, w.quelle, w.beleg]; };
gleich(wahl({ kundennummer: '900001' }, 'andere@beispielguss.de'), ['rechnung@beispielguss.de', '', 'gemerkt', 'andere@beispielguss.de'], 'gemerkte vor Beleg, Beleg wird genannt');
gleich(wahl({ kundennummer: '900001' }, 'RECHNUNG@beispielguss.de'), ['rechnung@beispielguss.de', '', 'gemerkt', ''], 'Beleg gleich der gemerkten');
gleich(wahl({ kundennummer: '900001' }, ''), ['rechnung@beispielguss.de', '', 'gemerkt', ''], 'ohne Beleg');
gleich(wahl({ kundennummer: '900004' }, 'x@kopie.example'), ['ap@kopie.example', 'chef@kopie.example', 'gemerkt', 'x@kopie.example'], 'Kopie gehört zur gemerkten');
gleich(wahl({ kundennummer: '900099', kaeufer: 'Neu AG' }, 'rechnung@neu.example'), ['rechnung@neu.example', '', 'beleg', ''], 'ohne gemerkte gilt der Beleg');
gleich(wahl({ kundennummer: '900099', kaeufer: 'Neu AG' }, ''), ['', '', '', ''], 'nichts');
gleich(wahl({ gesellschaft: 'SHB', kundennummer: '900001' }, 'b@x.example'), ['b@x.example', '', 'beleg', ''], 'gemerkte im anderen Werk zählt nicht');

// Betreff je Kunde (EWA-Kundenliste: Wort oder Vorlage mit Platzhaltern)
const TAB = String.fromCharCode(9);
const bl = [
  { werk: 'EWA', kundennummer: '1099001', name: 'Muster Rail Ltd', mail: 'ap@muster-rail.example', betreff: 'Invoice' },
  { werk: 'EWA', kundennummer: '1099002', name: 'Muster Stapler AG & Co. KG', mail: '', betreff: 'AR_92xxxxxx_1099002_Datum' },
  { werk: 'EWA', kundennummer: '1099003', name: 'Ohne Vorgabe GmbH', mail: 'rechnung@ohne.example' },
];
const rg = (d) => Object.assign({ gesellschaft: 'EWA', rechnungsnummer: '92012345', rechnungsdatum: '2026-11-19', verkaeufer: 'Eisenwerk Arnstadt GmbH' }, d);
gleich(kundenBetreff(bl, rg({ kundennummer: '1099001' })), 'Invoice 92012345 – Eisenwerk Arnstadt GmbH', 'Wort ersetzt Rechnung');
gleich(kundenBetreff(bl, rg({ kundennummer: '1099002' })), 'AR_92012345_1099002_19.11.2026', 'Vorlage mit Nummer und Datum');
gleich(kundenBetreff(bl, rg({ kundennummer: '1099003' })), '', 'ohne Vorgabe der übliche Betreff');
gleich(kundenBetreff(bl, rg({ kundennummer: '1099001', gesellschaft: 'LEG' })), '', 'anderes Werk');
gleich(kundenBetreff(bl, rg({ kundennummer: '', kaeufer: 'muster rail ltd' })), 'Invoice 92012345 – Eisenwerk Arnstadt GmbH', 'über den Namen');
gleich(kundenMailFinden(bl, { gesellschaft: 'EWA', kundennummer: '1099002' }), null, 'Eintrag nur mit Betreff liefert keine Adresse');

// Export merkt die Adresse aus dem Beleg am Eintrag mit Betreff, der Betreff bleibt
const gemerkt = kundenMailUebernehmen(bl, { gesellschaft: 'EWA', kundennummer: '1099002', kaeufer: 'Muster Stapler AG & Co. KG',
  kaeufermail: 'e-rechnung@muster-stapler.example' }, 'x', '2026-11-19T10:00:00Z');
gleich(gemerkt.length, 3, 'kein zweiter Eintrag');
gleich([gemerkt[1].mail, gemerkt[1].betreff], ['e-rechnung@muster-stapler.example', 'AR_92xxxxxx_1099002_Datum'], 'Betreff bleibt');
const ersetzt = kundenMailUebernehmen(bl, { gesellschaft: 'EWA', kundennummer: '1099001', kaeufermail: 'neu@muster-rail.example' }, 'x', '2026-11-19T10:00:00Z');
gleich(ersetzt[0].betreff, 'Invoice', 'Betreff bleibt beim Adresswechsel');

// Import mit Betreff, Excel-Zeilen mit Tabulator und mehreren Adressen
const zb = kundenMailZeilen([
  'EWA;1099001;Muster Rail Ltd;ap@muster-rail.example;Invoice',
  ['EWA', '1099004', 'Zwei Adressen SA', 'a@zwei.example; b@zwei.example', 'Facture'].join(TAB),
  'EWA;1099002;Muster Stapler AG & Co. KG;;AR_92xxxxxx_1099002_Datum',
  'EWA;1099005;Weder noch GmbH;;',
].join(NL));
gleich(zb.fehler, 1, 'Zeile ohne Mail und Betreff');
gleich(zb.eintraege.map(e => [e.mail, e.betreff]), [['ap@muster-rail.example', 'Invoice'],
  ['a@zwei.example; b@zwei.example', 'Facture'], ['', 'AR_92xxxxxx_1099002_Datum']], 'Mail und Betreff');

// Kopie (Cc): Empfänger 1 bekommt die Mail, weitere Empfänger stehen in Kopie
const zc = kundenMailZeilen([
  ['EIS', '1099010', 'Muster Dichtungen GmbH', 'eingang@dichtung.example', '', 'zwei@dichtung.example; drei@dichtung.example'].join(TAB),
  'EIS;1099011;Ohne Kopie GmbH;rechnung@ohne-kopie.example',
  ['EIS', '1099012', 'Kopie ohne Mail', '', 'Invoice', 'zwei@kopie.example'].join(TAB),
  ['EIS', '1099013', 'Kopie ungültig', 'a@kopie.example', '', 'keine-adresse'].join(TAB),
].join(NL));
gleich(zc.fehler, 2, 'Cc ohne Mail und ungültiges Cc zählen als Fehler');
gleich(zc.eintraege.map(e => [e.mail, e.cc]), [['eingang@dichtung.example', 'zwei@dichtung.example; drei@dichtung.example'],
  ['rechnung@ohne-kopie.example', undefined]], 'Mail und Cc getrennt');
const reg = zc.eintraege;
gleich(kundenMailFinden(reg, { gesellschaft: 'EIS', kundennummer: '1099010' }).cc, 'zwei@dichtung.example; drei@dichtung.example', 'Cc am Eintrag');
// Export mit unveränderter Adresse und Cc: nichts zu merken; mit geändertem Cc wird gemerkt, Betreff bleibt
const dc = { gesellschaft: 'EIS', kundennummer: '1099010', kaeufer: 'Muster Dichtungen GmbH', kaeufermail: 'eingang@dichtung.example',
  kaeufermailCc: 'zwei@dichtung.example; drei@dichtung.example', verkaeuferemail: 'a@dihag-gienanth.com' };
gleich(kundenMailUebernehmen(reg, dc, 'x', '2026-12-02T10:00:00Z'), null, 'gleiche Adresse, gleiches Cc');
const anderesCc = kundenMailUebernehmen(reg, Object.assign({}, dc, { kaeufermailCc: 'vier@dichtung.example' }), 'x', '2026-12-02T10:00:00Z');
gleich([anderesCc.length, anderesCc[0].cc], [reg.length, 'vier@dichtung.example'], 'neues Cc wird gemerkt');
const ohneCc = kundenMailUebernehmen(reg, Object.assign({}, dc, { kaeufermailCc: '' }), 'x', '2026-12-02T10:00:00Z');
gleich(ohneCc[0].cc, undefined, 'Cc im Formular geleert: auch im Register weg');
const neuCc = kundenMailUebernehmen([], Object.assign({}, dc, { kaeufermailCc: 'eins@x.example,zwei@x.example' }), 'x', '2026-12-02T10:00:00Z');
gleich(neuCc[0].cc, 'eins@x.example; zwei@x.example', 'Cc als Liste mit Semikolon');

console.log(`kundenmail: ${n} Prüfungen grün`);
