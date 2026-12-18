// node tests/bearbeitung-sch.test.js
// Zusatzfelder von SCH im Bearbeiten-Dialog (aus der alten Eingangsrechnungsliste)
const assert = require('assert');
const B = require('../js/bearbeitung.js');

let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };

// Nur SCH hat Zusatzfelder, die anderen Werke fragen die Spalten nicht an
gleich(Object.values(B.bhZusatz('sch')), ['Kreditorennummer', 'GPName', 'ZahlungZum'], 'SCH');
gleich(B.bhZusatz('WGC'), {}, 'WGC ohne Zusatzfelder');
for (const w of ['CNCSG', 'CNCCH']) {
  gleich([B.bhZusatz(w), B.bhStatusWerte(w), B.bhMarkierenAn(w)], [B.bhZusatz('SCH'), B.bhStatusWerte('SCH'), B.bhMarkierenAn('SCH')], w + ' wie SCH');
}
gleich(Object.values(B.BH_FELDER).some(s => ['Kreditorennummer', 'GPName', 'ZahlungZum'].includes(s)), false, 'nicht in der Liste für alle Werke');

// Lesen: Datum als Tag in Ortszeit
const b = B.bhAusFeldern({ Kreditorennummer: '02682', GPName: 'Muster', ZahlungZum: '2026-12-07T23:00:00Z' });
gleich([b.kreditorennr, b.gpName], ['02682', 'Muster'], 'Text');
gleich(b.zahlungZum, B.bhTag('2026-12-07T23:00:00Z'), 'Datum als Tag');
gleich(/^2026-12-0[78]$/.test(b.zahlungZum), true, 'je nach Zeitzone des Rechners');
gleich(B.bhAusFeldern({}).zahlungZum, '', 'leer');

// Schreiben: nur Änderungen, Datum mittags in UTC, geleert = null
const alt = B.bhAusFeldern({ Kreditorennummer: '1', ZahlungZum: '2026-12-08T12:00:00Z' });
gleich(B.bhAenderungen(alt, { kreditorennr: '1', zahlungZum: '2026-12-08' }), {}, 'unverändert');
gleich(B.bhAenderungen(alt, { kreditorennr: ' 2 ', gpName: 'Neu', zahlungZum: '2026-12-15' }),
  { Kreditorennummer: '2', GPName: 'Neu', ZahlungZum: '2026-12-15T12:00:00Z' }, 'geändert');
gleich(B.bhAenderungen(alt, { zahlungZum: '' }), { ZahlungZum: null }, 'Datum geleert');

// Zusammenführen nimmt die Zusatzfelder mit
const ziel = { bh: B.bhAusFeldern({}) };
const xml = { bh: B.bhAusFeldern({ Kreditorennummer: '77' }) };
gleich(B.bhZusammen([xml, ziel], ziel).kreditorennr, '77', 'Lücke aus dem Geschwister');

// Statuswerte: SCH bekommt „Gebucht“ und „Gesperrt“, SHB und WGC bleiben bei der alten Liste
gleich(['Gebucht', 'Gesperrt'].every(s => B.bhStatusWerte('SCH').includes(s)), true, 'SCH');
gleich(B.bhStatusWerte('WGC').includes('Gesperrt'), false, 'WGC unverändert');
gleich(B.bhStatusWerte('SHB').length, B.bhStatusWerte('WGC').length, 'SHB wie WGC');
gleich(B.bhStatus(B.bhAusFeldern({ Bearbeitungsstatus: 'Gesperrt' })).farbe, 'orange', 'Gesperrt orange');
gleich(B.bhStatus(B.bhAusFeldern({ Bearbeitungsstatus: 'Gebucht' })).farbe, 'gruen', 'Gebucht grün');

// Schnellwahl: anhängen ohne Doppelte
gleich(B.bhMailErgaenzen('', 'gruppe@x.de'), 'gruppe@x.de', 'leeres Feld');
gleich(B.bhMailErgaenzen('a@x.de; ', 'gruppe@x.de'), 'a@x.de; gruppe@x.de', 'angehängt');
gleich(B.bhMailErgaenzen('Gruppe@x.de', 'gruppe@x.de'), 'Gruppe@x.de', 'schon drin');

console.log(`bearbeitung-sch: ${n} Prüfungen grün`);
