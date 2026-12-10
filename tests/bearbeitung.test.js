// node tests/bearbeitung.test.js
// Bearbeitung von Eingangsrechnungen im Monitoring (js/bearbeitung.js)
const assert = require('assert');
const B = require('../js/bearbeitung.js');

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };
const wirft = (fn, re, m) => { assert.throws(fn, re, m); n++; };

// 1) Felder lesen: leer bleibt '' bzw. null, Booleans robust
let b = B.bhAusFeldern({ Varialnummer: '123456', GFGesehen: true, Genehmigt: 'Ja', GenehmigungAnfordern: '0' });
gleich(b.varial, '123456', 'Varialnummer');
gleich(b.gfGesehen, true, 'GF gesehen');
gleich(b.anfordern, false, 'Auslöser als Text 0');
gleich(b.kontierung, '', 'leere Kontierung');
gleich(b.abasGesendet, null, 'nie gesetzt = null');
gleich(B.bhAusFeldern(null).genehmigt, '', 'ohne Felder');

// 2) Zieldatei: Original-PDF, sonst lesbares PDF, sonst Original
const pdf = { ext: 'pdf', sidecar: '' }, xml = { ext: 'xml', sidecar: '' };
const lesbar = { ext: 'pdf', sidecar: 'lesbar' }, kosit = { ext: 'xml', sidecar: 'kosit' };
gleich(B.bhZiel([xml, pdf, kosit]), pdf, 'ZUGFeRD: Original-PDF');
gleich(B.bhZiel([kosit, xml, lesbar]), lesbar, 'XRechnung: lesbares PDF');
gleich(B.bhZiel([kosit, xml]), xml, 'nur XML');

// 3) Zusammenführen: Zieldatei zuerst, Lücken aus Geschwistern
const z = { bh: B.bhAusFeldern({ Varialnummer: '111', GFGesehen: false }) };
const g = { bh: B.bhAusFeldern({ Varialnummer: '999', Bestellnummer: 'B-7', GFGesehen: true }) };
const m = B.bhZusammen([g, z], z);
gleich(m.varial, '111', 'Ziel gewinnt');
gleich(m.bestellnr, 'B-7', 'Bestellnummer aus dem XML');
gleich(m.gfGesehen, false, 'gesetztes Nein am Ziel gewinnt');

// 4) Mailadressen
gleich(B.bhMails('a@x.de'), 'a@x.de', 'eine');
gleich(B.bhMails(' a@x.de ; b@y.com,'), 'a@x.de; b@y.com', 'mehrere');
gleich(B.bhMails('a@x'), '', 'ohne Domain');
gleich(B.bhMails('a@x.de; kaputt'), '', 'eine kaputt');
gleich(B.bhMails(''), '', 'leer');

// 5) Änderungen: nur was sich ändert, Auswahl leer = null, Text getrimmt
const alt = B.bhAusFeldern({ Varialnummer: '123', Kontierung: '4711 KST 10', Genehmigt: 'Nein', GFGesehen: false });
gleich(B.bhAenderungen(alt, { varial: '123', kontierung: '4711 KST 10', genehmigt: 'Nein', gfGesehen: false }), {}, 'nichts geändert');
gleich(B.bhAenderungen(alt, { varial: ' 124 ' }), { Varialnummer: '124' }, 'Varialnummer getrimmt');
gleich(B.bhAenderungen(alt, { genehmigt: '' }), { Genehmigt: null }, 'Auswahl geleert');
gleich(B.bhAenderungen(alt, { gfGesehen: true }), { GFGesehen: true }, 'GF gesehen an');
gleich(B.bhAenderungen(alt, { kontierung: '4711 KST 10\n4712 KST 20\n' }), { Kontierung: '4711 KST 10\n4712 KST 20' }, 'Kontierung mehrzeilig');
gleich(B.bhAenderungen(alt, { bstatus: 'Vorkasse erfaßt' }), { Bearbeitungsstatus: 'Vorkasse erfaßt' }, 'Status mit ß');
gleich(B.bhAenderungen(B.bhAusFeldern({}), { notiz: '   ' }), {}, 'leere Notiz bleibt leer');

// 6) Anforderung
const a = B.bhAnforderung({ genehmiger: 'chef@walze-coswig.de', kommentar: ' bitte prüfen ', abasInfo: true,
  abasInfoAn: 'kollege@walze-coswig.de', von: 'buha@walze-coswig.de', jetzt: '2026-10-26T10:00:00Z' });
gleich(a.GenehmigungAnfordern, true, 'Auslöser');
gleich(a.GenehmigungAn, 'chef@walze-coswig.de', 'Genehmiger');
gleich(a.AnforderungKommentar, 'bitte prüfen', 'Kommentar getrimmt');
gleich(a.AbasInfoAn, 'kollege@walze-coswig.de', 'abas-Info');
gleich(a.Genehmigt, 'Nein', 'Genehmigt = Nein bis zur Antwort');
gleich(a.Bearbeitungsstatus, 'In Genehmigung', 'Bearbeitungsstatus');
gleich(a.GenehmigtVon, '', 'altes Ergebnis geleert');
gleich(B.bhAnforderung({ genehmiger: 'chef@x.de', abasInfo: false, abasInfoAn: 'egal' }).AbasInfoAn, '', 'ohne abas-Info');
wirft(() => B.bhAnforderung({ genehmiger: '' }), /Genehmigers/, 'Genehmiger fehlt');
wirft(() => B.bhAnforderung({ genehmiger: 'chef@x.de', abasInfo: true, abasInfoAn: 'kaputt' }), /Info an Einkauf/, 'Adresse für die Info an Einkauf kaputt');

// 7) Stand und „in Genehmigung“
const s = f => B.bhAusFeldern(f);
gleich(B.bhGenehmigungsStand(s({})), '', 'nie angefordert');
gleich(B.bhGenehmigungsStand(s({ GenehmigungAnfordern: true, GenehmigungAn: 'chef@x.de' })), 'Angefordert bei chef@x.de, wartet auf den Flow', 'angefordert');
gleich(B.bhGenehmigungsStand(s({ Genehmigt: 'Nein', GenehmigungAn: 'chef@x.de', AngefordertAm: '2026-10-20T08:00:00Z' })), 'In Genehmigung bei chef@x.de seit 20.10.2026', 'beim Genehmiger');
gleich(B.bhGenehmigungsStand(s({ Genehmigt: 'Ja', GenehmigtVon: 'Max Chef', GenehmigtAm: '2026-10-21T09:00:00Z' })), 'Genehmigt von Max Chef am 21.10.2026', 'genehmigt');
gleich(B.bhGenehmigungsStand(s({ Genehmigt: 'Abgelehnt', GenehmigtVon: 'Max Chef' })), 'Abgelehnt von Max Chef', 'abgelehnt');
gleich(B.bhInGenehmigung(s({ Genehmigt: 'Nein' })), false, 'Nein ohne Genehmiger zählt nicht');
gleich(B.bhInGenehmigung(s({ Genehmigt: 'Nein', GenehmigungAn: 'chef@x.de' })), true, 'Nein mit Genehmiger');
gleich(B.bhInGenehmigung(null), false, 'Ausgang ohne Bearbeitung');

// 7b) Kopfdaten fürs lesbare PDF: nur was dort fehlt
const zeile = { listId: 'L', itemId: '1', nummer: '123456', steller: 'Test GmbH', netto: 500, brutto: 595, waehrungFeld: 'EUR' };
gleich(B.bhKopfdaten(zeile, { listId: 'L', itemId: '2', titel: '', steller: '', netto: null, brutto: null, waehrungFeld: '' }),
  { Title: '123456', Rechnungssteller: 'Test GmbH', Nettobetrag: 500, Bruttobetrag: 595, Waehrung: 'EUR' }, 'alles fehlt');
gleich(B.bhKopfdaten(zeile, { listId: 'L', itemId: '2', titel: 'X', steller: 'Y', netto: 1, brutto: 2, waehrungFeld: 'GBP' }), {}, 'nichts überschreiben');
gleich(B.bhKopfdaten(zeile, { listId: 'L', itemId: '1' }), {}, 'Zieldatei ist die Rechnung selbst');
gleich(B.bhKopfdaten(zeile, { listId: 'L', itemId: '2', titel: '123456_DE811979246', nummerAusDatei: true, steller: 'Y', netto: 1, brutto: 2, waehrungFeld: 'EUR' }),
  { Title: '123456' }, 'Dateiname im Title wird ersetzt');

// 7a) Rechnungsnummer und Lieferant korrigieren
const vorher = { nummer: '700000080043', lieferant: 'Stadtwerke Elbtal GmbH' };
gleich(B.bhKopfAenderungen(vorher, { nummer: ' 700000080043 ', lieferant: 'Stadtwerke Elbtal GmbH' }), { felder: {}, merken: false, name: 'Stadtwerke Elbtal GmbH' }, 'nichts geändert');
gleich(B.bhKopfAenderungen(vorher, { nummer: '700000080044', lieferant: 'Stadtwerke Elbtal GmbH' }).felder, { Title: '700000080044' }, 'Nummer korrigiert');
gleich(B.bhKopfAenderungen(vorher, { nummer: '', lieferant: '' }).felder, {}, 'leere Felder ändern nichts');
let k = B.bhKopfAenderungen({ nummer: '1', lieferant: 'Sparkasse Meissen' }, { nummer: '1', lieferant: ' Muster  Werkzeuge GmbH ' });
gleich([k.merken, k.felder], [true, { Rechnungssteller: 'Muster Werkzeuge GmbH' }], 'geänderter Lieferant wird gemerkt');
k = B.bhKopfAenderungen(vorher, { nummer: '700000080043', lieferant: 'Stadtwerke Elbtal GmbH', bestaetigen: true });
gleich([k.merken, k.felder], [true, { Rechnungssteller: 'Stadtwerke Elbtal GmbH' }], 'Haken bestätigt den gelesenen Namen');

// 7b) Hinweis zur Herkunft
const pdfZeile = { steller: 'Stadtwerke Elbtal GmbH', format: 'PDF', ext: 'pdf' };
global.ugMitXml = r => r.ext === 'xml';
gleich(B.bhKopfHinweis(pdfZeile, { name: '', quelle: '' }, true),
  'Die Rechnungsnummer ist aus dem PDF-Text gelesen. Lieferant aus dem PDF-Text gelesen, bitte prüfen. Ein geänderter Lieferant wird für die nächsten Rechnungen gemerkt.', 'PDF-Text');
gleich(B.bhKopfHinweis({ ext: 'xml', nummerAusDatei: true }, { name: 'X', quelle: 'xml' }, false),
  'Die Rechnungsnummer ist aus dem Dateinamen abgeleitet. Der Lieferant steht so in der E-Rechnung.', 'XML');
gleich(B.bhKopfHinweis(pdfZeile, { name: 'X', quelle: 'rechnung', bestaetigt: true, eintrag: { bestaetigtVonName: 'Erika Muster', bestaetigtAm: '2026-10-29T10:00:00Z' } }, false),
  'Die Rechnungsnummer ist aus dem PDF-Text gelesen. Lieferant an dieser Rechnung eingetragen. Geprüft und bestätigt von Erika Muster am 29.10.2026.', 'bestätigt');
gleich(B.bhKopfHinweis(pdfZeile, { name: 'X', quelle: 'rechnung', bestaetigt: false, eintrag: {} }, false),
  'Die Rechnungsnummer ist aus dem PDF-Text gelesen. Lieferant an dieser Rechnung eingetragen. Noch nicht bestätigt.', 'eingetragen, ohne Siegel');
gleich(/über die USt-IdNr\./.test(B.bhKopfHinweis(pdfZeile, { name: 'X', quelle: 'register', eintrag: { treffer: 'vat' } }, false)), true, 'Register');
delete global.ugMitXml;

// 7c) Zurückgewiesene Rechnungen: keine Genehmigung
gleich(B.bhOhneGenehmigung({ buchung: 'Zurueckgewiesen' }), true, 'zurückgewiesen (ue)');
gleich(B.bhOhneGenehmigung({ buchung: 'zurückgewiesen' }), true, 'zurückgewiesen (ü)');
gleich(B.bhOhneGenehmigung({ buchung: 'Unter Vorbehalt' }), false, 'unter Vorbehalt');
gleich(B.bhOhneGenehmigung({ buchung: '' }), false, 'ohne Buchungsweg');
gleich(B.bhOhneGenehmigung(null), false, 'ohne Zeile');
global._esc = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const laufend = B.bhAusFeldern({ Genehmigt: 'Nein', GenehmigungAn: 'chef@x.de', Bearbeitungsstatus: 'In Genehmigung', GFGesehen: true });
gleich(/In Genehmigung/.test(B.bhZelle({ buchung: 'Automatik', bh: laufend })), true, 'Spalte: sonst In Genehmigung');
const zelleRot = B.bhZelle({ buchung: 'Zurueckgewiesen', bh: laufend });
gleich(/Genehmig/.test(zelleRot), false, 'Spalte: zurückgewiesen ohne Genehmigung');
gleich(/GF/.test(zelleRot), true, 'Spalte: GF gesehen bleibt');
gleich(B.bhZelle({ buchung: 'Zurueckgewiesen', bh: B.bhAusFeldern({ Genehmigt: 'Ja', Bearbeitungsstatus: 'Mahnung' }) }).includes('Mahnung'), true, 'Spalte: Bearbeitungsstatus bleibt');
delete global._esc;

// 7d) Status: ohne Eintrag „Offen“ (automatisch), von Hand gesetzt kräftig
gleich(B.bhStatus(B.bhAusFeldern({})), { text: 'Offen', auto: true, farbe: 'grau' }, 'leer = Offen automatisch');
gleich(B.bhStatus(B.bhAusFeldern({ Bearbeitungsstatus: 'Offen' })), { text: 'Offen', auto: false, farbe: 'grau' }, 'Offen von Hand');
gleich(B.bhStatus(B.bhAusFeldern({ Bearbeitungsstatus: 'In Genehmigung', AngefordertAm: '2026-11-05T10:00:00Z' })).auto, true, 'In Genehmigung durch die Anforderung');
gleich(B.bhStatus(B.bhAusFeldern({ Bearbeitungsstatus: 'In Genehmigung' })).auto, false, 'In Genehmigung von Hand');
gleich(B.bhStatus(B.bhAusFeldern({ Bearbeitungsstatus: 'Gebucht (m. Prüfg rechn & Stammd)' })).farbe, 'gruen', 'Gebucht grün');
gleich(B.bhStatus(B.bhAusFeldern({ Bearbeitungsstatus: 'In Klärung' })).farbe, 'orange', 'In Klärung orange');
gleich(B.bhStatus(null), null, 'ohne Bearbeitung kein Status');
global._esc = x => String(x == null ? '' : x);
gleich(/bh-st-auto/.test(B.bhStatusZelle(B.bhAusFeldern({}))) && />Offen</.test(B.bhStatusZelle(B.bhAusFeldern({}))), true, 'Zelle hell mit Offen');
const gebucht = B.bhStatusZelle(B.bhAusFeldern({ Bearbeitungsstatus: 'Gebucht (m. Prüfg rechn & Stammd)' }));
gleich([/>Gebucht</.test(gebucht), /title="Gebucht \(m\. Prüfg rechn (&amp;|&) Stammd\)\./.test(gebucht)], [true, true], 'Tabelle kurz, voller Wert im Tooltip');
gleich(/bh-st-auto/.test(B.bhStatusZelle(B.bhAusFeldern({ Bearbeitungsstatus: 'Mahnung' }))), false, 'Zelle kräftig, wenn von Hand');
delete global._esc;

// 8) Werte wie in der alten Liste
gleich(B.BH_GENEHMIGT.length, 9, 'Genehmigt: 9 alte Werte');
gleich(B.BH_STATUS.includes('Gebucht (m. Prüfg rechn & Stammd)'), true, 'Status Gebucht wie alt');

// 9) Mahnung und Information: alle Werke außer SCH, SHB und WGC
gleich(['DSO', 'eis', 'EWA', 'HOL', 'LEG', 'ZAI', 'MEG', 'SCH', 'SHB', 'WGC', ''].map(B.bhMarkierenAn),
  [true, true, true, true, true, true, true, false, false, false, false], 'welche Werke');
gleich(B.bhStatusWerte('WGC'), B.BH_STATUS, 'WGC: alte Liste');
const megWerte = B.bhStatusWerte('MEG');
gleich([megWerte.length, ...megWerte.slice(megWerte.indexOf('Mahnung') + 1, megWerte.indexOf('Mahnung') + 3)], [B.BH_STATUS.length + 2, 'Zahlungsavis', 'Information'], 'MEG: Zahlungsavis und Information hinter Mahnung');
gleich(B.BH_STATUS.includes('Information'), false, 'alte Liste selbst unverändert');
gleich(['Mahnung', 'Zahlungsavis', 'Information', 'Keine RG', '', null].map(B.bhMarkierung), ['Mahnung', 'Zahlungsavis', 'Information', '', '', ''], 'Markierung aus dem Status');
gleich(B.BH_STATUS.includes('Zahlungsavis'), false, 'Zahlungsavis nicht in der alten Liste (SCH, SHB, WGC)');
gleich(B.bhWarnungen({ richtung: 'Eingang', info: true }).map(x => x.text), ['Als Information markiert, keine Rechnung. Nicht buchen.'], 'Warnung im Dialog');
gleich(B.bhWarnungen({ richtung: 'Eingang', info: true, avis: true }).map(x => x.text), ['Als Zahlungsavis markiert, keine Rechnung. Nicht buchen.'], 'Warnung Zahlungsavis');

console.log(`bearbeitung: ${n} Prüfungen grün`);
