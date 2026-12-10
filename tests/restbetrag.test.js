// node tests/restbetrag.test.js
// api/src/restbetrag.js: Schlussrechnung nach Abschlägen, Spalten zeigen den Rest (fälliger Betrag BT-115).
const assert = require('assert');
const { restbetraege, hinweisRestbetrag } = require('../api/src/restbetrag');

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };

// Erfundene Schlussrechnung: 3 x 76.000 netto, 19 %, drei Abschläge über 204.680 brutto
const schluss = { netTotal: 228000, vatTotal: 43320, grossTotal: 271320, gezahlt: 204680, faelligerBetrag: 66640 };
gleich(restbetraege(schluss), { netto: 56000, mwst: 10640, brutto: 66640 }, 'Rest wie im Sichtbild');
gleich(hinweisRestbetrag(schluss, restbetraege(schluss)),
  'Abschläge abgezogen: gesamt 271.320,00 € brutto, bereits gezahlt 204.680,00 €, fällig 66.640,00 €. Netto, MwSt und Brutto sind die Restbeträge.', 'Hinweis');

gleich(restbetraege({ netTotal: 100, vatTotal: 19, grossTotal: 119, gezahlt: 0, faelligerBetrag: 119 }), null, 'ohne Abschlag: Gesamtbeträge');
gleich(restbetraege({ netTotal: 100, vatTotal: 19, grossTotal: 119, gezahlt: 119, faelligerBetrag: 0 }), null, 'ganz bezahlt: Gesamtbeträge');
gleich(restbetraege({ netTotal: 100, vatTotal: 19, grossTotal: 119, gezahlt: 0.01, faelligerBetrag: 119 }), null, 'fällig nicht kleiner als brutto');
gleich(restbetraege({}), null, 'leer');

// Zwei Steuersätze: Netto + MwSt ergeben genau den fälligen Betrag
const zwei = { netTotal: 200, vatTotal: 26, grossTotal: 226, gezahlt: 100, faelligerBetrag: 126 };
const r = restbetraege(zwei);
gleich([r.brutto, Math.round((r.netto + r.mwst) * 100) / 100, r.mwst], [126, 126, 14.5], 'Summe stimmt, Steuer anteilig');

console.log(`restbetrag: ${n} Prüfungen ok`);
