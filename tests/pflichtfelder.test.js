// node tests/pflichtfelder.test.js
// validateForm (js/app.js): Fälligkeit oder Zahlungsbedingung (EN 16931 BR-CO-25).
// Ohne beides lehnt KoSIT die Rechnung ab, der Generator (js/xrechnung.js) schreibt dann keine
// Zahlungsbedingungen. So kam die SHB-Testrechnung 2600678 rot ins Monitoring.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };

const app = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8');
const a = app.indexOf('function _zahlungszielFehlt(');
const b = app.indexOf('/* ── Export ── */', a);
assert.ok(a >= 0 && b > a, 'Abschnitt gefunden');

const ctx = vm.createContext({
  calcTotals: () => ({ grossTotal: 119 }),
  hasZeroRateO: () => false,
});
vm.runInContext(app.slice(a, b) + '\nthis.pruefen = validateForm; this.fehlt = _zahlungszielFehlt;', ctx);

const BR_CO_25 = 'Fälligkeitsdatum oder Zahlungsbedingung (EN 16931, BR-CO-25)';
const basis = () => ({
  verkaeufer: 'Werk GmbH', verkaeufstrasse: 'Werkstr. 1', verkaeufplz: '04249', verkaeufstadt: 'Leipzig', verkaeufervat: 'DE123456789',
  verkaeufkontakt: 'Vertrieb', verkaeuftel: '+49 341 1', verkaeuferemail: 'vertrieb@werk.example',
  kaeufer: 'Kunde AG', kaeuferstrasse: 'Hauptstr. 2', kaeuferplz: '6710', kaeuferstadt: 'Nenzing', kaeufermail: 'rechnung@kunde.example',
  rechnungsnummer: '2600678', rechnungsdatum: '2026-11-02', positionen: [{ beschreibung: 'Guss', menge: '1', mwst: '19' }], steuerbetrag: '',
});
const fehler = d => [...ctx.pruefen(d)];

gleich(fehler(basis()), [BR_CO_25], 'ohne Fälligkeit und Zahlungsbedingung: genau dieser Fehler');
gleich(fehler(Object.assign(basis(), { faelligkeitsdatum: '2026-12-02' })), [], 'mit Fälligkeitsdatum');
gleich(fehler(Object.assign(basis(), { notiz: 'Zahlungsbedingung: 30 Tage netto' })), [], 'Zahlungsbedingung im Hinweis');
gleich(fehler(Object.assign(basis(), { notiz: 'Preisstellung: ab Werk\nZahlungsbedingung: Bis zum 19.12.2026 netto' })), [], 'Zahlungsbedingung in der zweiten Zeile');
gleich(fehler(Object.assign(basis(), { notiz: 'Zahlbar innerhalb von 30 Tagen.' })), [BR_CO_25], 'Hinweis ohne Zeile „Zahlungsbedingung:“ zählt nicht');
gleich(fehler(Object.assign(basis(), { zahlungsbedingung: '14 Tage netto' })), [], 'Zahlungsbedingung als eigenes Feld');
gleich(fehler(Object.assign(basis(), { gezahlt: 119 })), [], 'schon vollständig gezahlt: nichts zu zahlen, keine Pflicht');
gleich(fehler(Object.assign(basis(), { gezahlt: 50 })), [BR_CO_25], 'teilweise gezahlt: Rest zu zahlen');
gleich([ctx.fehlt({ zahlungsart: '59', mandatsreferenz: 'M-1' }), ctx.fehlt({ zahlungsart: '59' }), ctx.fehlt({ zahlungsart: '58', mandatsreferenz: 'M-1' })],
  [false, true, true], 'Lastschrift mit Mandat genügt, sonst nicht');

console.log(`pflichtfelder: ${n} Prüfungen grün`);
