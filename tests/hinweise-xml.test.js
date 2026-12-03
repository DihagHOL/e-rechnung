// node tests/hinweise-xml.test.js
// js/xmlinvoice.js liest alle Hinweise einer E-Rechnung (BT-22) und einer Position (BT-127), nicht nur den ersten.
// Anlass: Eingangsrechnung mit drei IncludedNote (Titel, Lieferschein, Amtsgericht), im lesbaren PDF stand nur „Rechnung“.
// Braucht api/node_modules (@xmldom/xmldom) wie tests/zahlung.test.js.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { DOMParser } = require(path.join(__dirname, '../api/node_modules/@xmldom/xmldom'));

const NL = String.fromCharCode(10);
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
  kaeufermail: 'rechnung@kunde.example', rechnungsnummer: 'RE1', rechnungsdatum: '2026-12-01', faelligkeitsdatum: '2026-12-01',
  notiz: 'Rechnung', positionen: [{ beschreibung: 'Guss', menge: 1, einheit: 'Stk', einzelpreis: 10, mwst: 19, positionsnotiz: 'P1' }],
};

// CII: drei Hinweise im Kopf, zwei an der Position
const note = t => `<ram:IncludedNote><ram:Content>${t}</ram:Content></ram:IncludedNote>`;
let xml = ctx.buildXML(basis, 'xrechnung');
assert.ok(xml.includes(note('Rechnung')) && xml.includes(note('P1')), 'Vorlage enthält beide Hinweise');
xml = xml.replace(note('Rechnung'), note('Rechnung') + note('Lieferschein-Nr.: 5545') + `<ram:IncludedNote><ram:Content>Amtsgericht Musterstadt</ram:Content><ram:SubjectCode>REG</ram:SubjectCode></ram:IncludedNote>`)
         .replace(note('P1'), note('P1') + note('  ') + note('P2'));
let r = ctx.parseInvoiceXML(xml);
gleich(r.notiz, ['Rechnung', 'Lieferschein-Nr.: 5545', 'Amtsgericht Musterstadt'].join(NL), 'CII: alle Kopfhinweise, Reihenfolge der XML');
gleich([r.positionen[0].note, r.positionen[0].positionsnotiz], ['P1' + NL + 'P2', 'P1' + NL + 'P2'], 'CII: alle Positionshinweise, leere fallen weg');

// CII mit nur einem Hinweis wie bisher
r = ctx.parseInvoiceXML(ctx.buildXML(basis, 'xrechnung'));
gleich([r.notiz, r.positionen[0].note], ['Rechnung', 'P1'], 'CII: ein Hinweis bleibt, wie er ist');

// UBL: mehrere cbc:Note, Peppol-Präfix fällt weg
const ubl = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
  xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
  xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:ID>U1</cbc:ID><cbc:IssueDate>2026-12-01</cbc:IssueDate><cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>
  <cbc:Note>#AAI#Lieferschein 7</cbc:Note><cbc:Note>Zweiter Hinweis</cbc:Note>
  <cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
  <cac:InvoiceLine><cbc:ID>1</cbc:ID><cbc:Note>PA</cbc:Note><cbc:Note>PB</cbc:Note>
    <cbc:InvoicedQuantity unitCode="H87">1</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="EUR">10</cbc:LineExtensionAmount>
    <cac:Item><cbc:Name>Guss</cbc:Name></cac:Item><cac:Price><cbc:PriceAmount currencyID="EUR">10</cbc:PriceAmount></cac:Price>
  </cac:InvoiceLine>
</Invoice>`;
r = ctx.parseInvoiceXML(ubl);
gleich(r.notiz, 'Lieferschein 7' + NL + 'Zweiter Hinweis', 'UBL: alle Kopfhinweise ohne #AAI#');
gleich(r.positionen[0].note, 'PA' + NL + 'PB', 'UBL: alle Positionshinweise');

console.log(`hinweise-xml: ${n} Prüfungen grün`);
