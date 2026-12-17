// node tests/anlagen-seiten.test.js
// Anlagen im ZUGFeRD-PDF: sichtbar als Seiten hinter der Rechnung und als Datei angehängt (17.12.2026)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const API = path.join(__dirname, '..', 'api');
const PDFLib = require(require.resolve('pdf-lib', { paths: [path.join(API, 'src')] }));
let n = 0;
const gleich = (ist, soll, m) => { assert.deepStrictEqual(JSON.parse(JSON.stringify(ist)), soll, m + ': ' + JSON.stringify(ist)); n++; };
const lies = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8').split(String.fromCharCode(13)).join('');
const app = lies('js/app.js');
const stueck = name => { const i = app.indexOf(name); assert(i >= 0, name); return app.slice(i, app.indexOf('\n}\n', i) + 3); };

const { embedXMLIntoPDF } = new Function('PDFLib', 'TextEncoder', 'atob', 'console', 'HELVETICA_ERSATZ',
  lies('js/zugferd.js') + '\n;return { embedXMLIntoPDF };')(PDFLib, TextEncoder, atob, { warn() {} }, undefined);
// 1 × 1 Pixel, weiß
const JPEG = new Uint8Array(Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z', 'base64'));
const pdf = async (breiten, extra) => {
  const doc = await PDFLib.PDFDocument.create();
  for (const b of breiten) doc.addPage([b, 400]);
  if (extra) extra(doc);
  return new Uint8Array(await doc.save());
};
const breiten = async bytes => (await PDFLib.PDFDocument.load(bytes)).getPages().map(s => Math.round(s.getWidth()));
const dateinamen = async bytes => {
  const doc = await PDFLib.PDFDocument.load(bytes);
  const N = PDFLib.PDFName.of;
  const liste = doc.catalog.lookup(N('Names')).lookup(N('EmbeddedFiles')).lookup(N('Names'));
  return liste.asArray().filter((_, i) => i % 2 === 0).map(x => x.decodeText());
};

(async () => {
  // 1) Einbetten: Reihenfolge der Seiten, Datei bleibt angehängt
  const rechnung = await pdf([595]);
  const lieferschein = await pdf([300, 310]);
  const seite = { bytes: JPEG, breite: 842, hoehe: 595, x: 36, y: 36, w: 100, h: 100 };
  const fertig = await embedXMLIntoPDF(rechnung, '<xml/>', 'zugferd',
    [{ bytes: lieferschein, filename: 'Lieferschein.pdf', mimeType: 'application/pdf' }],
    [{ pdf: lieferschein }, { bilder: [seite] }]);
  gleich(await breiten(fertig), [595, 300, 310, 842], 'Rechnung zuerst, dann die Anlagen in ihrer Reihenfolge');
  gleich((await dateinamen(fertig)).sort(), ['Lieferschein.pdf', 'factur-x.xml'], 'XML und Anlage als Datei');
  gleich(await breiten(await embedXMLIntoPDF(rechnung, '<xml/>', 'zugferd', [])), [595], 'ohne Anlagen keine Seite mehr');
  const formular = await pdf([300], doc => doc.getForm().createTextField('menge').addToPage(doc.getPage(0)));
  await assert.rejects(embedXMLIntoPDF(rechnung, '<xml/>', 'zugferd', [], [{ pdf: formular }]), /Formularfeldern/); n++;

  // 2) Weg im Konverter: erst unverändert, bei Fehler nur die Anlage als Bild, zuletzt aus den Daten
  const z = { urteile: [], aufrufe: [], meldungen: [], geprueft: [], original: 'ORIGINAL', gross: false };
  const ctx = { console: { warn() {} }, JSON, Promise, Error, parseFloat, String, Object, Math, WeakMap,
    document: { getElementById: () => null }, uploadedPdfBytes: 'ORIGINAL', showToast: t => z.meldungen.push(t),
    buildInvoicePdf: async () => 'DATEN',
    embedXMLIntoPDF: async (basis, xml, profil, dateien, seiten) => {
      const art = seiten.map(s => (s.pdf ? 'pdf' : 'bild')).join(',');
      z.aufrufe.push(`${basis}:${art}`);
      return { basis, art, dateien: dateien.map(d => d.filename), length: z.gross && dateien.length ? 16e6 : 1000 };
    },
    _pdfaPruefen: async p => { z.geprueft.push(p.dateien.length); return { konform: z.urteile.length ? z.urteile.shift() : 'ok' }; },
    _pdfAlsSeiten: async () => { z.gezeichnet = (z.gezeichnet || 0) + 1; if (z.kaputt) throw new Error('Testfehler'); return [{ bytes: new Uint8Array(z.bildgroesse || 500) }]; },
    _bildAlsSeiten: async () => [{ bytes: new Uint8Array(500) }],
  };
  vm.createContext(ctx);
  vm.runInContext("const ANLAGE_GROSS = 1024 * 1024; const _anlageBilder = new WeakMap();\n" + stueck('async function _anlagenSeiten(')
    + stueck('async function _buildZugferdPdf(') + stueck('function _pdfDaten(') + stueck('function _fassung(')
    + '\nthis.bauen = _buildZugferdPdf; this.seiten = _anlagenSeiten; this.fassung = _fassung;', ctx);
  const anlage = (name, mime, groesse) => ({ name, mime, bytes: new Uint8Array(groesse), base64: name });
  const pdfAnlage = () => anlage('LS.pdf', 'application/pdf', 1000);
  const lauf = async (anlagen, urteile = []) => {
    z.urteile = urteile.slice(); z.aufrufe = []; z.meldungen = []; z.geprueft = [];
    return ctx.bauen({ positionen: [], anlagen }, {}, 'XML');
  };

  let r = await lauf([pdfAnlage(), anlage('Foto.jpg', 'image/jpeg', 900)]);
  gleich([r.basis, r.art, r.dateien], ['ORIGINAL', 'pdf,bild', ['LS.pdf', 'Foto.jpg']], 'PDF unverändert, Foto als Bild, beide als Datei');
  r = await lauf([pdfAnlage()], ['fehler', 'ok']);
  gleich([r.basis, r.art, z.meldungen.length], ['ORIGINAL', 'bild', 0], 'Anlage nicht PDF/A: nur sie als Bild, Rechnung bleibt');
  r = await lauf([pdfAnlage()], ['fehler', 'fehler']);
  gleich([r.basis, r.art, z.aufrufe, z.meldungen.length], ['DATEN', 'bild', ['ORIGINAL:pdf', 'ORIGINAL:bild', 'DATEN:bild'], 1], 'Original selbst nicht PDF/A: aus den Daten, Anlage bleibt sichtbar');
  r = await lauf([pdfAnlage()], ['ungeprueft']);
  gleich([r.basis, r.art, z.aufrufe.length], ['DATEN', 'bild', 2], 'Prüfdienst nicht erreichbar: kein zweiter Versuch');
  r = await lauf([]);
  gleich([r.basis, r.art, z.aufrufe], ['ORIGINAL', '', ['ORIGINAL:']], 'ohne Anlagen wie bisher');

  // Manuelle Rechnung (kein Upload)
  ctx.uploadedPdfBytes = null;
  r = await lauf([pdfAnlage()]);
  gleich([r.basis, r.art], ['DATEN', 'pdf'], 'manuelle Rechnung: Anlage unverändert, wenn PDF/A');
  r = await lauf([pdfAnlage()], ['fehler']);
  gleich([r.basis, r.art, z.aufrufe], ['DATEN', 'bild', ['DATEN:pdf', 'DATEN:bild']], 'manuelle Rechnung: sonst als Bild');
  r = await lauf([]);
  gleich([r.basis, z.geprueft.length], ['DATEN', 0], 'manuelle Rechnung ohne Anlage: keine Prüfung');
  ctx.uploadedPdfBytes = 'ORIGINAL';

  // Über 15 MB nimmt der Prüfdienst nicht an: geprüft wird ohne die angehängte Datei, geliefert wird sie
  z.gross = true;
  r = await lauf([pdfAnlage()]);
  gleich([r.dateien, z.geprueft], [['LS.pdf'], [0]], 'große Datei: Prüfung ohne Anhang, Ergebnis mit Anhang');
  z.gross = false;

  // Große PDF: als Bild, wenn das kleiner ist
  gleich((await ctx.seiten([anlage('a', 'application/pdf', 2e6)], false)).map(s => !!s.pdf), [false], 'große PDF als Bild');
  z.bildgroesse = 3e6;
  gleich((await ctx.seiten([anlage('a', 'application/pdf', 2e6)], false)).map(s => !!s.pdf), [true], 'Bild wäre größer: unverändert');
  z.bildgroesse = 0;

  // Nicht anzeigbar: klare Meldung mit Dateinamen, kein stilles Weglassen. Danach geht es erneut
  const a = pdfAnlage(); z.kaputt = true;
  await assert.rejects(lauf([a], ['fehler']), /Anlage LS\.pdf lässt sich nicht anzeigen \(Testfehler\)/); n++;
  z.kaputt = false;
  gleich((await lauf([a], ['fehler', 'ok'])).art, 'bild', 'zweiter Versuch nach dem Fehler');
  const bisher = z.gezeichnet;
  await lauf([a], ['fehler', 'ok']);
  gleich(z.gezeichnet, bisher, 'dieselbe Anlage wird nur einmal gezeichnet');

  // 3) Anlage mit gleichem Namen, anderem Inhalt: neue Fassung. Ohne Anlagen zählt nur das XML
  const f = (inhalt, format = 'zugferd') => ctx.fassung(format, 'XML', { anlagen: [{ name: 'LS.pdf', base64: inhalt }] });
  gleich([f('A') === f('A'), f('A') === f('B'), f('A', 'xrechnung') === f('B', 'xrechnung')], [true, false, true], 'Fassung');
  gleich(ctx.fassung('zugferd', 'XML', {}), 'zugferd|XML', 'ohne Anlagen');

  // 4) Decoder für gescannte PDFs liegen zur benutzten pdf.js-Version bei
  const version = lies('js/pdfjs-laden.mjs').match(/pdf-([\d.]+)\.min\.mjs/)[1];
  for (const w of ['jbig2.wasm', 'openjpeg.wasm', 'qcms_bg.wasm']) {
    gleich(fs.readFileSync(path.join(__dirname, `../js/vendor/pdfjs-wasm-${version}/${w}`)).subarray(0, 4).toString('latin1'), '\0asm', w);
  }
  gleich(/window\.pdfjsLib = \{ \.\.\.pdfjsLib, getDocument: optionen => pdfjsLib\.getDocument\(\{ wasmUrl, \.\.\.optionen \}\) \}/.test(lies('js/pdfjs-laden.mjs')), true,
    'Decoder gelten für jeden Aufruf (Vorschau, Texterkennung, Monitoring)');
  console.log(`anlagen-seiten: ${n} Prüfungen grün`);
})().catch(e => { console.error(e); process.exit(1); });
