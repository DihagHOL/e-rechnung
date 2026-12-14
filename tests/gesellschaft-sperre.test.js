// node tests/gesellschaft-sperre.test.js
// Konverter (js/app.js): Die Gesellschaft ist gesperrt, sobald das Werk feststeht (aus dem Beleg,
// über die Vorlage oder als einziges Werk). Wählen muss man nur ohne erkanntes Werk und mit mehreren Werken.
// Admins dürfen ein erkanntes Werk ändern.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const app = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8');
const von = app.indexOf('/** Hat die Auswahl überhaupt Werke');
const bis = app.indexOf('/* ── Pflichtfeld-Toggles');
assert.ok(von > 0 && bis > von, 'Abschnitt in js/app.js gefunden');
const code = app.slice(von, bis);

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };

/** Auswahlliste wie im Browser: value folgt selectedIndex, unbekannter Wert ergibt -1. */
function auswahl(werte) {
  return {
    options: werte.map(value => ({ value })), selectedIndex: werte.length ? 0 : -1, disabled: false, title: '',
    get value() { return this.selectedIndex >= 0 ? this.options[this.selectedIndex].value : ''; },
    set value(w) { this.selectedIndex = this.options.findIndex(o => o.value === w); },
  };
}

function lauf({ werke, beleg = '', manuell = false, vorlage = '', vorher, admin = false }) {
  const sel = auswahl(werke);
  if (vorher !== undefined) sel.value = vorher;
  const grund = { textContent: '' };
  const elemente = { gesellschaft: sel, 'gesellschaft-grund': grund, 'vl-werk': vorlage ? { value: vorlage } : null };
  const ctx = vm.createContext({
    document: { getElementById: id => elemente[id] || null },
    _belegWerk: () => beleg, _istManuell: () => manuell, isCurrentUserAdmin: () => admin,
  });
  vm.runInContext(code + '\n_gesellschaftFestlegen();', ctx);
  return [sel.value, sel.disabled, grund.textContent];
}

gleich(lauf({ werke: ['WGC', 'SHB', 'EWA'], beleg: 'EWA' }), ['EWA', true, '🔒 aus dem Beleg erkannt'], 'erkanntes Werk: gesetzt und gesperrt');
gleich(lauf({ werke: ['EWA'] }), ['EWA', true, '🔒 dir zugewiesen'], 'nur ein Werk: gesperrt');
gleich(lauf({ werke: ['WGC', 'SHB'], vorher: 'SHB' }), ['SHB', false, 'bitte wählen'], 'nicht erkannt, mehrere Werke: frei wählbar');
gleich(lauf({ werke: ['WGC', 'SHB'], beleg: 'EIS' }), ['', true, '🔒 Beleg von EIS, dir nicht zugewiesen'], 'fremdes Werk: leer und gesperrt, kein Export');
gleich(lauf({ werke: ['HOL', 'WGC'], manuell: true, vorlage: 'WGC' }), ['WGC', true, '🔒 aus der Vorlage'], 'manuelle Rechnung: folgt der Vorlage');
gleich(lauf({ werke: ['WGC', 'SHB'], beleg: '', vorher: 'nicht da' }), ['WGC', false, 'bitte wählen'], 'nach fremdem Beleg: wieder erstes Werk, frei');
gleich(lauf({ werke: [''] }), ['', false, ''], 'kein Werk zugewiesen: nichts ändern');
gleich(lauf({ werke: ['WGC', 'SHB', 'EWA'], beleg: 'EWA', admin: true }), ['EWA', false, 'aus dem Beleg erkannt, als Admin änderbar'],
  'Admin: erkanntes Werk gesetzt, aber änderbar');
gleich(lauf({ werke: ['HOL', 'WGC'], manuell: true, vorlage: 'HOL', admin: true }), ['HOL', true, '🔒 aus der Vorlage'],
  'Admin, manuelle Rechnung: Werk weiter oben bei der Vorlage');

console.log(`gesellschaft-sperre: ${n} Prüfungen grün`);
