'use strict';
// Filter „Status“ nach dem Laden: muss auch stehen, wenn alles schneller da ist als der erste Zwischenstand.
// Wer nur ein Werk sieht (SCH), lädt so schnell, dass bis 18.12.2026 nie ein Zwischenstand gezeichnet wurde.
const assert = require('assert');
let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(ist, soll, m + ': ' + JSON.stringify(ist)); n++; };

const elemente = new Map();
function element(id) {
  const e = { id, style: { setProperty() {}, removeProperty() {} }, dataset: {}, value: '', textContent: '', disabled: false, children: [], _html: '',
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    querySelector: () => element(''), querySelectorAll: () => [], addEventListener() {}, appendChild() {}, setAttribute() {}, removeAttribute() {},
    getAttribute: () => null, insertAdjacentHTML(wo, h) { e._html += h; }, getBoundingClientRect: () => ({ width: 1000, height: 500, top: 0, left: 0 }), closest: () => null };
  Object.defineProperty(e, 'innerHTML', { get: () => e._html, set: v => { e._html = String(v); } });
  return e;
}
const holen = id => { if (!elemente.has(id)) elemente.set(id, element(id)); return elemente.get(id); };
// Skripte wie im Browser in einem gemeinsamen Kontext, MON_JS prüft bei Bedarf eine andere Fassung
const vm = require('vm'), fs = require('fs'), path = require('path');
const welt = {
  console: { log() {}, warn() {}, error() {}, info() {} }, setTimeout, clearTimeout, URL, URLSearchParams,
  document: { getElementById: holen, querySelector: () => element(''), querySelectorAll: () => [], createElement: () => element(''), addEventListener() {}, body: element('body'), documentElement: element('html') },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { search: '', hash: '' }, navigator: {},
  requestAnimationFrame: f => f(), addEventListener() {}, innerWidth: 1400, innerHeight: 900, getComputedStyle: () => ({ getPropertyValue: () => '' }),
  SP: { graphBase: 'https://g', scopes: [] }, acquireToken: async () => 't',
};
welt.window = welt;
vm.createContext(welt);
for (const f of ['bearbeitung.js', 'umsatzgrenze.js', 'monitoring.js']) {
  const p = f === 'monitoring.js' && process.env.MON_JS ? process.env.MON_JS : path.join(__dirname, '..', 'js', f);
  vm.runInContext(fs.readFileSync(p, 'utf8'), welt, { filename: f });
}
const datei = (id, felder) => ({ id, webUrl: 'https://s/' + id, createdDateTime: '2026-12-17T08:00:00Z', fields: Object.assign({ FileLeafRef: id + '.pdf', Created: '2026-12-17T08:00:00Z' }, felder) });
const listen = { ERAR_SCH: [datei('1', { Rechnungsnummer: 'A1' }), datei('2', { Rechnungsnummer: 'A2', Bearbeitungsstatus: 'Gesperrt' })], ERAR_WGC: [datei('3', { Rechnungsnummer: 'B1' })], AR_SCH: [datei('4', { Rechnungsnummer: 'C1' })] };
let namen = [];
welt._get = async url => (/\/lists\?/.test(url) ? { value: namen.map(x => ({ id: x, name: x, displayName: x })) } : { id: 'S' });
welt.fetch = async url => {
  const l = /\/lists\/([A-Z_]+)\/items\?/.exec(url);
  const antwort = l ? { value: listen[l[1]] } : {};
  return { ok: !!l, status: l ? 200 : 404, json: async () => antwort, headers: { get: () => null } };
};
const optionen = id => [...holen(id).innerHTML.matchAll(/<option value="([^"]+)"/g)].map(m => m[1]);

(async () => {
  namen = ['ERAR_SCH', 'AR_SCH'];
  await welt.loadMonitoring(['sch'], {});
  gleich(holen('mon-setup').style.display, 'none', 'Laden ohne Fehler ' + holen('mon-setup').innerHTML);
  gleich(holen('mon-f-bstatus').style.display, '', 'SCH allein: Filter „Status“ ist zu sehen');
  gleich(holen('mon-f-genehmigt').style.display, '', 'SCH allein: Filter „Genehmigt“ ist zu sehen');
  gleich(['Offen', 'Gebucht', 'Gesperrt'].every(s => optionen('mon-f-bstatus').includes(s)), true, 'SCH allein: alle Status wählbar');
  gleich(optionen('mon-f-werk'), ['SCH'], 'Werk');

  // Nur Ausgang: kein Status, also auch kein Filter
  namen = ['AR_SCH'];
  await welt.loadMonitoring(['sch'], {});
  gleich(holen('mon-f-bstatus').style.display, 'none', 'nur Ausgang: kein Filter „Status“');
  // Werk ohne Genehmigungs-Flow: anfordern gesperrt, ohne Eintrag bleibt alles wie bisher
  gleich(vm.runInContext("_bh.einst.werke = { CNCSG: { genehmigungsFlow: false }, SCH: {} }; [bhGenehmigungsFlow('cncsg'), bhGenehmigungsFlow('SCH'), bhGenehmigungsFlow('WGC')].join()", welt), 'false,true,true', 'Genehmigungs-Flow je Werk');
  console.log(`monitoring-laden: ${n} Pruefungen gruen`);
  process.exit(0);
})().catch(e => { console.error(e.message || e); process.exit(1); });
