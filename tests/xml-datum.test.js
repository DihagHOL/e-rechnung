// node tests/xml-datum.test.js
// js/xmlinvoice.js: Ein Datum vor 1900 (Platzhalter 00010101 mancher Rechnungsprogramme) gilt als fehlend.
// Anlass 21.12.2026: ZAI-Rechnung mit Fälligkeit 0001-01-01, SharePoint lehnte die Eigenschaften ab,
// die Rechnung lag ohne Daten im Monitoring. Braucht api/node_modules (@xmldom/xmldom).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { DOMParser } = require(path.join(__dirname, '../api/node_modules/@xmldom/xmldom'));

const ctx = { console, window: {}, DOMParser, Math, Date, JSON, RegExp, String, Number, Array, Object, Set, Map, parseFloat, parseInt, isNaN, isFinite };
vm.createContext(ctx);
for (const f of ['xrechnung.js', 'xmlinvoice.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../js', f), 'utf8'), ctx);
vm.runInContext('this.buildXML = buildXML; this.parseInvoiceXML = parseInvoiceXML;', ctx);

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };
const basis = {
  verkaeufer: 'Muster GmbH', verkaeufstrasse: 'Weg 1', verkaeufplz: '12345', verkaeufstadt: 'Musterstadt', verkaeufland: 'DE',
  verkaeufervat: 'DE111111125', verkaeufkontakt: 'Erika Muster', verkaeuftel: '+49 1 2', verkaeuferemail: 'a@muster.example',
  iban: 'DE02120300000000202051', bic: 'BYLADEM1001',
  kaeufer: 'Kunde GmbH', kaeuferstrasse: 'Gasse 2', kaeuferplz: '54321', kaeuferstadt: 'Kundenstadt', kaeuferland: 'DE',
  kaeufermail: 'rechnung@kunde.example', rechnungsnummer: 'RE1', rechnungsdatum: '2026-10-27', faelligkeitsdatum: '2026-11-26',
  notiz: 'Rechnung', positionen: [{ beschreibung: 'Guss', menge: 1, einheit: 'Stk', einzelpreis: 10, mwst: 19 }],
};
const xml = ctx.buildXML(basis, 'xrechnung');
assert.ok(xml.includes('>20261126<'), 'Vorlage enthält die Fälligkeit');
let r = ctx.parseInvoiceXML(xml);
gleich([r.rechnungsdatum, r.faelligkeitsdatum], ['2026-10-27', '2026-11-26'], 'CII: echte Daten bleiben');
r = ctx.parseInvoiceXML(xml.replace('>20261126<', '>00010101<'));
gleich([r.rechnungsdatum, r.faelligkeitsdatum], ['2026-10-27', ''], 'CII: Fälligkeit 00010101 gilt als fehlend');
r = ctx.parseInvoiceXML(xml.replace('>20261126<', '>18991231<'));
gleich(r.faelligkeitsdatum, '', 'CII: vor 1900 fehlt');
r = ctx.parseInvoiceXML(xml.replace('>20261126<', '>19000101<'));
gleich(r.faelligkeitsdatum, '1900-01-01', 'CII: ab 1900 bleibt');
console.log(`xml-datum: ${n} Prüfungen grün`);
