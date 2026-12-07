// node tests/leitweg.test.js
// Leitweg-ID aus dem Rechnungstext (Zeile „Leitweg-ID: …“), nur mit gültiger Prüfziffer.
// Beispiele: 04011000-1234512345-06 (KoSIT), sonst erfunden mit gültiger Prüfziffer.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ctx = { console: { log() {}, warn() {}, error() {} }, window: {}, Math, Date, JSON, RegExp, String, Number, Array, Object, Set, Map, parseFloat, parseInt, isNaN };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/parser.js'), 'utf8')
  + '\nthis.lw = _leitwegAusText; this.pz = _leitwegPruefziffer;', ctx);

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };
const NL = String.fromCharCode(10);
const STRICH = String.fromCharCode(8211);   // Halbgeviertstrich, wie ihn Texterkennung oder Word liefern

gleich([ctx.pz('99112345'), ctx.pz('040110001234512345'), ctx.pz('991'), ctx.pz('05315ABC12')], ['73', '06', '35', '21'], 'Prüfziffer');
gleich(ctx.lw('Leitweg-ID: 991-12345-73'), '991-12345-73', 'einfach');
gleich(ctx.lw('Leitweg-ID : 04011000-1234512345-06'), '04011000-1234512345-06', 'KoSIT-Beispiel');
gleich(ctx.lw('Leitweg ID: 991 - 12345 - 73   Kunden-Nr. : 5099'), '991-12345-73', 'Leerzeichen und Rest der Zeile');
gleich(ctx.lw('LeitwegID 991' + STRICH + '12345' + STRICH + '73'), '991-12345-73', 'ohne Doppelpunkt, Halbgeviertstrich');
gleich(ctx.lw('Leitweg-Nr.: 991-35'), '991-35', 'ohne Feinadressierung');
gleich(ctx.lw('Leitweg-ID: 05315-abc12-21'), '05315-abc12-21', 'Buchstaben in der Feinadressierung');
gleich(ctx.lw('Leitweg-ID: 991-12345-74'), '', 'falsche Prüfziffer (Lesefehler) wird nicht übernommen');
gleich(ctx.lw('Bitte Leitweg-ID: siehe Auftrag' + NL + 'Leitweg-ID: 991-12345-73'), '991-12345-73', 'erste gültige Zeile');
gleich(ctx.lw('Leitweg-ID:' + NL + '991-12345-73'), '', 'Wert auf der nächsten Zeile zählt nicht');
gleich(ctx.lw('Bestellung : 02XY0000000000ABC0001'), '', 'ohne Leitweg-Zeile nichts');

console.log(`leitweg: ${n} Prüfungen ok`);
