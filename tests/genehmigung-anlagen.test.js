'use strict';
// Anlagen zur Genehmigung (js/bearbeitung.js, js/monitoring.js): was mitgehen darf, Upload, Auswahl für den Flow, Zuordnung zur Rechnung
const assert = require('assert');
const vm = require('vm'), fs = require('fs'), path = require('path');
let n = 0;
const gleich = (ist, soll, m) => { const i = JSON.parse(JSON.stringify(ist === undefined ? null : ist)); assert.deepStrictEqual(i, soll, m + ': ' + JSON.stringify(i)); n++; };

const meldung = { textContent: '', className: '' };
const welt = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, URL, URLSearchParams,
  document: { getElementById: id => (id === 'bh-meldung' ? meldung : null), querySelector: () => null, querySelectorAll: () => [], addEventListener() {} },
  localStorage: { getItem: () => null, setItem() {} }, location: { search: '', hash: '' }, addEventListener() {},
  SP: { graphBase: 'https://g', scopes: [] }, acquireToken: async () => 't' };
welt.window = welt;
vm.createContext(welt);
for (const f of ['bearbeitung.js', 'umsatzgrenze.js', 'monitoring.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8'), welt, { filename: f });
const in_ = code => vm.runInContext(code, welt);

(async () => {
  // 1) Nur Werke mit Eintrag
  in_("_bh.siteId = 'S'; _bh.einst.werke = { SCH: { anlagenWahl: true }, CNCSG: {}, WGC: { anlagenWahl: 'ja' } }");
  gleich(['SCH', 'sch', 'CNCSG', 'CNCCH', 'WGC'].map(w => welt.bhAnlagenWahl(w)), [true, true, false, false, false], 'nur SCH');

  // 2) Was eine Genehmigung annimmt
  const MB = 1024 * 1024;
  gleich(['a.pdf', 'b.XLSX', 'c.msg', 'd.jpg', 'e.xml'].map(x => welt.bhAnlageGrund(x, 1000)), ['', '', '', '', ''], 'übliche Dateien');
  gleich(/gesperrt/.test(welt.bhAnlageGrund('start.EXE', 10)) && /gesperrt/.test(welt.bhAnlageGrund('rechnung.pdf.js', 10)) && /gesperrt/.test(welt.bhAnlageGrund('a.url', 10)), true, 'gesperrte Endungen');
  gleich([welt.bhAnlageGrund('ohne', 10), welt.bhAnlageGrund('.pdf', 10), welt.bhAnlageGrund('leer.pdf', 0), welt.bhAnlageGrund('x.pdf', null)],
    ['Datei ohne Endung', 'Datei ohne Endung', 'Datei ist leer', 'Größe nicht lesbar'], 'ohne Endung, leer, unbekannt');
  gleich([welt.bhAnlageGrund('a.pdf', 25 * MB), welt.bhAnlageGrund('a.pdf', 25 * MB + 1)], ['', 'größer als 25 MB'], 'Grenze je Datei');
  const p = g => welt.bhAnlagenPruefen(g.map(x => ({ groesse: x * MB })));
  gleich([!!p([24, 24]).fehler, !!p([24, 24, 3]).fehler, !!p([4]).hinweis, !!p([4, 2]).hinweis], [false, true, false, true], 'Grenze zusammen, Hinweis für die Mail');
  gleich(welt.bhAnlagenNamen(['Beleg.pdf', 'beleg.pdf', 'An:ge/bot?.pdf', 'Beleg.pdf']), ['Beleg.pdf', 'beleg (2).pdf', 'An_ge_bot_.pdf', 'Beleg (3).pdf'], 'Namen eindeutig und erlaubt');
  gleich([welt.bhAnlageAusName('Genehmigungsanlage_390_Angebot_2.docx'), welt.bhAnlageAusName('277025_DE1.pdf')], [{ itemId: '390', name: 'Angebot_2.docx' }, null], 'eigene Anlage am Namen');

  // 3) Eigene Anlage hängt an ihrer Rechnung und ist nie eine eigene Zeile, auch wenn sie nach Rechnung klingt
  const lib = { id: 'L', name: 'ERAR_SCH', richtung: 'Eingang', werk: 'SCH' };
  welt.datei = (id, f, l) => welt._monMap({ id, webUrl: 'https://s/' + id, createdDateTime: '2026-12-18T08:00:0' + (id % 10) + 'Z' }, f, l || lib);
  const daten = [welt.datei('390', { FileLeafRef: 'R1.pdf', Title: 'R1', MailVorgang: 'M1' }), welt.datei('391', { FileLeafRef: 'Lieferschein.pdf', MailVorgang: 'M1' }),
    welt.datei('392', { FileLeafRef: 'R2.pdf', Title: 'R2', MailVorgang: 'M2' }),
    welt.datei('395', { FileLeafRef: 'Genehmigungsanlage_390_Rechnung 4711.pdf' }), welt.datei('396', { FileLeafRef: 'Genehmigungsanlage_999_weg.pdf' })];
  const z = welt._monGroup(daten);
  gleich(z.map(r => [r.nummer, r.anlagen || []]), [['R1', ['Lieferschein.pdf', 'Rechnung 4711.pdf']], ['R2', []]], 'an der richtigen Rechnung');
  gleich(welt._monGroup(daten)[0].anlagen.length, 2, 'noch einmal zusammenfassen verdoppelt nichts');
  gleich(welt.bhAnlagenListe(z[0]).map(x => [x.itemId, !!x.fest, !!x.an]), [['390', true, true], ['391', false, false], ['395', false, true]], 'Auswahl: Rechnung fest, Anlage der Mail frei, eigene an');
  const fremd = Object.assign({}, z[0], { dateien: [{ label: 'PDF', listId: 'ANDERE', itemId: '7' }] });
  gleich(welt.bhAnlagenListe(fremd).length, 1, 'nur aus derselben Bibliothek');

  // 4) Speichern: neue Datei einmal hochladen, nur Nummern und Namen an den Flow
  const rufe = [];
  let sperre = false;
  welt.fetch = async (url, o) => {
    const m = (o && o.method) || 'GET'; rufe.push(m + ' ' + url);
    const j = (x, s = 200) => ({ ok: s < 300, status: s, json: async () => x, text: async () => '' });
    if (/\/drive\?/.test(url)) return j({ id: 'D' });
    if (m === 'PUT') return sperre ? j({}, 403) : j({ id: 'neu1', name: 'Genehmigungsanlage_390_Angebot.docx' });
    if (/listItem/.test(url)) return j({ id: '400', webUrl: 'https://s/400', createdDateTime: '2026-12-18T09:00:00Z' });
    return j({}, 404);
  };
  in_("_monLibs = [{ id: 'L', name: 'ERAR_SCH', richtung: 'Eingang', werk: 'SCH' }]; _monDateien = []");
  const a = { r: z[0], anlagen: [{ name: 'R1.pdf', itemId: '390', fest: true, an: true }, { name: 'Lieferschein.pdf', itemId: '391', an: true }, { name: 'KoSIT.pdf', itemId: '393', an: false },
    { name: 'Angebot.docx', groesse: 10, an: true, datei: { type: '' } }, { name: 'boese.exe', groesse: 10, grund: 'x', an: false, datei: {} }] };
  gleich(JSON.parse(await welt._bhAnlagenSpeichern(a)), [{ id: 391, name: 'Lieferschein.pdf' }, { id: 400, name: 'Angebot.docx' }], 'Auswahl für den Flow, ohne die Rechnung');
  const puts = () => rufe.filter(x => x.startsWith('PUT'));
  gleich([puts().length, puts()[0].includes('/root:/Genehmigungsanlage_390_Angebot.docx:/content'), /conflictBehavior=rename/.test(puts()[0])], [1, true, true], 'ein Upload mit Zuordnung im Namen');
  gleich(in_('_monDateien.map(r => [r.itemId, r.genAnlage.itemId, r.werk])'), [['400', '390', 'SCH']], 'steht ohne Neuladen an der Rechnung');
  await welt._bhAnlagenSpeichern(a);
  gleich(puts().length, 1, 'zweiter Versuch lädt nicht noch einmal hoch');
  sperre = true;
  let fehler = '';
  try { await welt._bhAnlagenSpeichern({ r: z[0], anlagen: [{ name: 'x.pdf', groesse: 1, an: true, datei: {} }] }); } catch (e) { fehler = e.message; }
  gleich(/Mitwirken/.test(fehler), true, 'ohne Schreibrecht: verständliche Meldung');
  gleich(await welt._bhAnlagenSpeichern({ r: z[0], anlagen: [{ name: 'R1.pdf', itemId: '390', fest: true, an: true }] }), '[]', 'nichts gewählt: leere Auswahl, nicht die alte');
  console.log(`genehmigung-anlagen: ${n} Pruefungen gruen`);
})().catch(e => { console.error(e.message || e); process.exit(1); });
